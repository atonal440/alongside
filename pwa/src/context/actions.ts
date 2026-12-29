import type { DutyStep } from '@shared/dutyTemplate';
import { awaitsSteps, stepsOf as dutySteps } from '@shared/domain/dutySet';
import type { Dispatch } from 'react';
import { tagIdsOf, tagTitleKey, withTags } from '@shared/tags';
import { EMPTY_PLANNING_FIELDS, TASK_TAGS_MAX } from '@shared/wire/rows';
import type { Duty, Reminder, Tag, Task, TaskLink } from '../types';
import type { TagChange, TagTitle } from '../domain/planning';
import { occurrenceAfter, type Schedule } from '../domain/routines';
import type { AppAction } from './reducer';
import type { ApiConfig } from '../api/client';
import type { BoundedString, DutyId, IsoDateTime, MinuteInstant, NonEmptyString, Priority, ProjectId, FilterId, ReminderId, TagId, TaskId, TaskStatus, Timezone } from '@shared/parse';
import { loadView } from '../sync/view';
import type { OverlayView } from '../sync/overlay';
import { queueIntents } from '../sync/commit';
import { intentsFromPatch, type Intent, type ReminderIntent } from '../sync/intent';
import { genId } from '../utils/genId';
import { stepsOf } from '../utils/steps';
import { placeAt } from '../domain/order';
import { nextPosition, sortedFilters } from '../domain/filters';
import { subprojectsOf } from '../domain/projects';
import {
  applyUpdate,
  applyComplete,
  applyDefer,
  applyClearDefer,
  applyFocus,
  applyUnfocus,
  applyReopen,
  subtasksOf,
  type DeferInput,
  type LocalMutationError,
  type TaskEdit,
  type TaskUpdatePatch,
  type TaskWrite,
} from '../domain/taskMutations';
import { err, ok, type Result } from '@shared/result';
import type { FILTER_TITLE_MAX, PROJECT_TITLE_MAX } from '@shared/wire/rows';
import { readStoredQuery, type TaskQuery } from '@shared/taskQuery';
import type { ReminderTrigger } from '@shared/reminders';

export type ProjectTitle = NonEmptyString<typeof PROJECT_TITLE_MAX>;
export type FilterTitle = NonEmptyString<typeof FILTER_TITLE_MAX>;

// Registered by useSync so that actions can ask for a prompt sync after queueing a command.
let _requestSync: (() => void) | null = null;

export function registerSyncCallback(fn: (() => void) | null): void {
  _requestSync = fn;
}

export function requestSync(): void {
  _requestSync?.();
}

function nowIso(): IsoDateTime {
  return new Date().toISOString() as IsoDateTime;
}

// Queue intents as reliable commands, replay onto the canonical workspace once, and ask for a sync.
async function commit(intents: Intent[], config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await queueIntents(intents, config.apiBase);
  try {
    const view = await loadView(config.apiBase);
    dispatch({ type: 'SET_DATA', tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties, reminders: view.reminders, tags: view.tags, filters: view.filters, planningZone: view.planningZone });
  } catch (error) {
    // The commands are stored, so this write succeeded; reporting a failure would invite doing it twice.
    if (intents.length === 0) throw error;
    console.warn('Queued, but the view could not be refreshed:', error);
  }
  if (intents.length > 0) requestSync();
}

// Task writes that read the task and then queue commands run one at a time, so quick-add's
// follow-up refinement always sees an edit or delete the user made meanwhile. Reminder writes join them,
// so two quick ones on a reminder can't predict the same base revision.
let mutationChain: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(work);
  mutationChain = run.catch(() => undefined);
  return run;
}

function mutate(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  /** `before` is what must be queued ahead of the task's own change, such as a tag it puts on. */
  apply: (task: Task, view: OverlayView) => Result<TaskWrite & { before?: Intent[] }, LocalMutationError> | null,
): Promise<boolean> {
  return serialized(async () => {
    const view = await loadView(config.apiBase);
    const task = view.tasks.find(t => t.id === id);
    if (!task) return false;
    const mutation = apply(task, view);
    if (mutation === null) return false;
    if (!mutation.ok) {
      dispatch({ type: 'SET_TOAST', message: mutation.error.message });
      return false;
    }
    const { body, before = [] } = mutation.value;
    await commit([...before, ...intentsFromPatch(task, body as TaskUpdatePatch & { status?: TaskStatus })], config, dispatch);
    return true;
  });
}

/** A row's tags after a change, with the commands that make the new ones. A name that has been taken meanwhile is that tag. */
function changeTags(row: { tag_ids: string }, change: TagChange, tags: readonly Tag[]): Result<{ tagIds: Task['tag_ids']; before: Intent[] }, LocalMutationError> {
  const before: Intent[] = [];
  const made = change.create.map(title => {
    const existing = tags.find(tag => tagTitleKey(tag.title) === tagTitleKey(title));
    if (existing) return existing.id;
    const id = genId('g');
    before.push({ kind: 'tag.create', id, title });
    return id;
  });
  // A tag can be deleted on another device while a form that picked it is open.
  const picked = change.add.filter(id => tags.some(tag => tag.id === id));
  const tagIds = withTags(row, [...picked, ...made], change.remove);
  if (tagIdsOf({ tag_ids: tagIds }).length > TASK_TAGS_MAX) return err({ code: 'too_many_tags', message: `At most ${TASK_TAGS_MAX} tags.` });
  return ok({ tagIds, before });
}

function applyEdit(task: Task, { tags: change, ...patch }: TaskEdit, tags: readonly Tag[]): Result<TaskWrite & { before?: Intent[] }, LocalMutationError> {
  if (!change) return applyUpdate(task, patch, nowIso());
  const changed = changeTags(task, change, tags);
  if (!changed.ok) return changed;
  const write = applyUpdate(task, { ...patch, tag_ids: changed.value.tagIds }, nowIso());
  return write.ok ? ok({ ...write.value, before: changed.value.before }) : write;
}

/** The new task's id, so quick-add can refine it once the date parser and model have read the text. */
export async function createTaskAction(
  title: NonEmptyString<200>,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  projectId: ProjectId | null = null,
): Promise<TaskId> {
  const id = genId('t');
  await commit([{ kind: 'task.create', id, title, notes: null, kickoffNote: null, taskType: 'action', ...(projectId ? { projectId } : {}) }], config, dispatch);
  return id;
}

// ---------- Steps ----------

/** Add a step at the end of a task, in the task's project. */
export async function addStepAction(parentId: TaskId, title: NonEmptyString<200>, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  // A step with no position sorts after those that have one, oldest first, so the newest is last either way.
  const step: Intent = { kind: 'task.create', id: genId('t'), title, notes: null, kickoffNote: null, taskType: 'action', parentId, position: null };
  await serialized(() => commit([step], config, dispatch));
}

/** Move a step one place up (-1) or down (1) among its parent's steps. */
export function moveStepAction(id: TaskId, by: 1 | -1, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { tasks } = await loadView(config.apiBase);
    const parentId = tasks.find(t => t.id === id)?.parent_id;
    if (!parentId) return;
    const steps = stepsOf({ id: parentId }, tasks);
    const to = steps.findIndex(step => step.id === id) + by;
    if (to < 0 || to >= steps.length) return;
    await commit(placeAt(steps.filter(step => step.id !== id), id, to).map(write => ({ kind: 'task.parent', parentId, ...write })), config, dispatch);
  });
}

/** Make a step a task of its own, in the same project. */
export function detachStepAction(id: TaskId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const step = (await loadView(config.apiBase)).tasks.find(t => t.id === id);
    if (step?.parent_id) await commit([{ kind: 'task.parent', id, parentId: null, position: null }], config, dispatch);
  });
}

/**
 * Quick-add's follow-up edit. `editFor` sees the task as it is when the edit is applied,
 * so it leaves alone anything the user changed meanwhile. Null means nothing to apply.
 */
export async function refineTaskAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  editFor: (task: Task) => TaskEdit | null,
): Promise<boolean> {
  return mutate(id, config, dispatch, (task, view) => {
    const edit = editFor(task);
    return edit === null ? null : applyEdit(task, edit, view.tags);
  });
}

/** False when nothing was saved, because the edit was refused or the task is gone; the person is told which. */
export async function updateTaskAction(
  id: TaskId,
  updates: TaskEdit,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<boolean> {
  let found = false;
  const saved = await mutate(id, config, dispatch, (task, view) => {
    found = true;
    // The move has to name every step, and the server is about to make some.
    if (updates.project_id !== undefined && updates.project_id !== task.project_id && awaitsSteps(task, view.duties.find(d => d.id === task.duty_id))) {
      return err({ code: 'invalid', message: STEPS_ON_THEIR_WAY });
    }
    return applyEdit(task, updates, view.tags);
  });
  if (!found) dispatch({ type: 'SET_TOAST', message: 'That task no longer exists.' });
  return saved;
}

const STEPS_ON_THEIR_WAY = 'Its steps are still on their way. Try again once this device has synced.';

/** A task made early can't be finished or deleted before the server has made its steps, which would refuse it. The user has been told. */
function stepsOnTheirWay(task: Task, duties: readonly Duty[], dispatch: Dispatch<AppAction>): boolean {
  if (!awaitsSteps(task, duties.find(duty => duty.id === task.duty_id))) return false;
  dispatch({ type: 'SET_TOAST', message: STEPS_ON_THEIR_WAY });
  return true;
}

export function deleteTaskAction(id: TaskId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { tasks, duties } = await loadView(config.apiBase);
    const task = tasks.find(t => t.id === id);
    if (!task || stepsOnTheirWay(task, duties, dispatch)) return;
    if (subtasksOf(tasks, id).length > 0) {
      dispatch({ type: 'SET_TOAST', message: 'This task has subtasks; delete or detach them first.' });
      return;
    }
    await commit([{ kind: 'task.delete', id }], config, dispatch);
  });
}

export function completeTaskAction(id: TaskId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<string | null> {
  return serialized(async () => {
    const { tasks, duties } = await loadView(config.apiBase);
    const task = tasks.find(t => t.id === id);
    if (!task || stepsOnTheirWay(task, duties, dispatch)) return null;
    if (subtasksOf(tasks, id).some(child => child.status === 'pending')) {
      dispatch({ type: 'SET_TOAST', message: 'Complete the open subtasks first.' });
      return null;
    }
    const mutation = applyComplete(task, nowIso());
    if (!mutation.ok) {
      dispatch({ type: 'SET_TOAST', message: mutation.error.message });
      return null;
    }
    await commit([{ kind: 'task.complete', id, successorId: null }], config, dispatch);
    return null;
  });
}

export async function deferTaskAction(
  id: TaskId,
  defer: DeferInput,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyDefer(task, defer, nowIso()));
}

export async function clearDeferAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyClearDefer(task, nowIso()));
}

export async function focusTaskAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  hours = 3,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyFocus(task, hours, nowIso()));
}

export async function unfocusTaskAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyUnfocus(task, nowIso()));
}

export async function reopenTaskAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyReopen(task, nowIso()));
}

export async function createLinkAction(
  fromId: TaskId,
  toId: TaskId,
  linkType: TaskLink['link_type'],
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  const [from, to] = linkType === 'related' && fromId > toId ? [toId, fromId] : [fromId, toId];
  await commit([{ kind: 'link.add', from, to, linkType }], config, dispatch);
}

export async function deleteLinkAction(
  fromId: TaskId,
  toId: TaskId,
  linkType: TaskLink['link_type'],
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  // A related link may be stored in either endpoint order; remove whichever identity exists.
  const view = await loadView(config.apiBase);
  const stored = view.links.find(l => l.link_type === linkType && ((l.from_task_id === fromId && l.to_task_id === toId) || (linkType === 'related' && l.from_task_id === toId && l.to_task_id === fromId)));
  if (!stored) return;
  await commit([{ kind: 'link.remove', from: stored.from_task_id, to: stored.to_task_id, linkType }], config, dispatch);
}

// ---------- Projects ----------

/** Add a project at the end of its parent's subprojects, or of the top level. */
export async function createProjectAction(title: ProjectTitle, parentId: ProjectId | null, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<ProjectId> {
  const id = genId('p');
  // As for a new step, no position puts it last.
  await serialized(() => commit([{ kind: 'project.create', id, title, parentId, position: null }], config, dispatch));
  return id;
}

export interface ProjectChanges {
  title?: ProjectTitle;
  /** Where to put it: under which project (null for the top level), and before which of the ones there (null for last). */
  place?: { parentId: ProjectId | null; beforeId: ProjectId | null };
}

export function updateProjectAction(id: ProjectId, { title, place }: ProjectChanges, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { projects } = await loadView(config.apiBase);
    const project = projects.find(p => p.id === id);
    if (!project) return;
    const intents: Intent[] = [];
    if (title !== undefined) intents.push({ kind: 'project.title', id, title });
    if (place) {
      const { parentId, beforeId } = place;
      const siblings = subprojectsOf(projects, parentId).filter(p => p.id !== id);
      const index = beforeId === null ? -1 : siblings.findIndex(p => p.id === beforeId);
      const writes = placeAt(siblings, id, index < 0 ? siblings.length : index);
      // Going to another parent must not depend on renumbering the projects there, so it goes first, by itself.
      if (parentId !== project.parent_id && writes.length > 1) intents.push({ kind: 'project.parent', id, parentId, position: null });
      intents.push(...writes.map((write): Intent => ({ kind: 'project.parent', parentId, ...write })));
    }
    await commit(intents, config, dispatch);
  });
}

/** Hide a project with everything under it. Nothing in it changes, so reopening brings it all back. */
export function archiveProjectAction(id: ProjectId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const project = (await loadView(config.apiBase)).projects.find(p => p.id === id);
    if (project?.status === 'active') await commit([{ kind: 'project.status', id, status: 'archived' }], config, dispatch);
  });
}

/** Bring back an archived project with everything in it. A second press finds it open already and does nothing. */
export async function reopenProjectAction(id: ProjectId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await serialized(async () => {
    const project = (await loadView(config.apiBase)).projects.find(p => p.id === id);
    if (project?.status === 'archived') await commit([{ kind: 'project.status', id, status: 'active' }], config, dispatch);
  });
}

/** Delete a project without subprojects. Its tasks and routines stay, with no project. False when it could not be. */
export function deleteProjectAction(id: ProjectId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const { projects, tasks, duties } = await loadView(config.apiBase);
    if (!projects.some(p => p.id === id)) return true;
    if (tasks.some(task => task.project_id === id && stepsOnTheirWay(task, duties, dispatch))) return false;
    if (subprojectsOf(projects, id).length > 0) {
      dispatch({ type: 'SET_TOAST', message: 'This project has subprojects; move or delete them first.' });
      return false;
    }
    await commit([{ kind: 'project.delete', id }], config, dispatch);
    return true;
  });
}

// ---------- Routines (duties) ----------

export interface RoutineTemplate {
  title: NonEmptyString<200>;
  notes: BoundedString<10000> | null;
  taskType: 'action' | 'plan';
  catchUp: 'next' | 'all';
  /** Left out of an edit, the routine keeps what it has. */
  priority?: Priority;
  estimateMinutes?: number | null;
  tags?: TagChange;
  /** Only for a new routine: an edit keeps the one there is. */
  kickoffNote?: Task['kickoff_note'];
  steps?: DutyStep[];
  leadDays?: number;
}

/** The template as a queued command carries it, with the commands that make its new tags. Null when it can't be saved; the user has been told. */
function routineFields({ tags: change, ...template }: RoutineTemplate, row: { tag_ids: string }, tags: readonly Tag[], dispatch: Dispatch<AppAction>):
  { fields: Omit<RoutineTemplate, 'tags'> & { tagIds?: TagId[] }; before: Intent[] } | null {
  if (!change) return { fields: template, before: [] };
  const changed = changeTags(row, change, tags);
  if (!changed.ok) {
    dispatch({ type: 'SET_TOAST', message: changed.error.message });
    return null;
  }
  return { fields: { ...template, tagIds: tagIdsOf({ tag_ids: changed.value.tagIds }) }, before: changed.value.before };
}

/** Start a routine. The worker makes each task when its occurrence comes due. Null when it could not be started; the user has been told. */
export async function createRoutineAction(
  template: RoutineTemplate & { projectId: ProjectId | null },
  schedule: Schedule,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<DutyId | null> {
  return serialized(async () => {
    const written = routineFields(template, EMPTY_PLANNING_FIELDS, (await loadView(config.apiBase)).tags, dispatch);
    if (!written) return null;
    const id = genId('d');
    await commit([...written.before, { kind: 'duty.create', id, projectId: template.projectId, ...written.fields, kickoffNote: template.kickoffNote ?? null, rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone }], config, dispatch);
    return id;
  });
}

/** Rewrite a routine's template; tasks it already made are not touched. False when it could not be saved; the user has been told. */
export async function updateRoutineAction(id: DutyId, template: RoutineTemplate, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const view = await loadView(config.apiBase);
    const written = routineFields(template, view.duties.find(d => d.id === id) ?? EMPTY_PLANNING_FIELDS, view.tags, dispatch);
    if (!written) return false;
    await commit([...written.before, { kind: 'duty.content', id, ...written.fields }], config, dispatch);
    return true;
  });
}

/** Give a routine other steps, and nothing else. False when it has ended or is gone; the user has been told. */
export function setRoutineStepsAction(id: DutyId, steps: DutyStep[], config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const duty = (await loadView(config.apiBase)).duties.find(d => d.id === id);
    if (!duty || duty.status === 'ended') return movedOn(dispatch);
    await commit([{ kind: 'duty.content', id, title: duty.title, notes: duty.notes, taskType: duty.task_type, catchUp: duty.catch_up, steps }], config, dispatch);
    return true;
  });
}

export async function setRoutineStatusAction(id: DutyId, status: 'active' | 'paused' | 'ended', config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await commit([{ kind: 'duty.status', id, status }], config, dispatch);
}

/** The view the user acted on is out of date, as when another tab or device got there first. */
function movedOn(dispatch: Dispatch<AppAction>): false {
  dispatch({ type: 'SET_TOAST', message: 'That routine has moved on. Check what is next and try again.' });
  return false;
}

/**
 * Make the occurrence at `next` the routine's next one, if `from` still is: a later one skips what comes before it, and a skipped one that is
 * still to come brings it back. False when it could not be done; the user has been told unless there was nothing to do.
 */
export function setRoutineNextAction(id: DutyId, from: MinuteInstant, next: MinuteInstant, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const { duties, tasks } = await loadView(config.apiBase);
    const duty = duties.find(d => d.id === id);
    if (!duty || duty.status === 'ended' || next === from) return false;
    if (duty.next_occurrence_at !== from) return movedOn(dispatch);
    // Going back to before a task that was made early would make that one again.
    if (tasks.some(task => task.duty_id === id && task.occurrence_at !== null && task.occurrence_at >= next)) {
      dispatch({ type: 'SET_TOAST', message: 'That one, or one after it, already has a task.' });
      return false;
    }
    await commit([{ kind: 'duty.next', id, notBefore: next, next }], config, dispatch);
    return true;
  });
}

/** Make the task of the occurrence at `occurrenceAt` now, if it is still the next one. False, and the user is told, when it isn't. */
export function startRoutineEarlyAction(id: DutyId, occurrenceAt: MinuteInstant, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const duty = (await loadView(config.apiBase)).duties.find(d => d.id === id);
    if (duty?.status !== 'active') return false;
    if (duty.next_occurrence_at !== occurrenceAt) return movedOn(dispatch);
    const next = occurrenceAfter(duty, occurrenceAt);
    await commit([{ kind: 'duty.start', id, taskId: genId('t'), occurrenceAt, next, ends: next === null }], config, dispatch);
    return true;
  });
}

/**
 * Let go of the task a routine already made, without touching the routine. `drop` deletes it with its steps, and the routine
 * won't make that one again. `finish` keeps what was done: the steps left open go, and the task is done.
 */
export function skipOccurrenceAction(id: TaskId, how: 'drop' | 'finish', config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const { tasks, duties } = await loadView(config.apiBase);
    const task = tasks.find(t => t.id === id);
    if (task?.status !== 'pending' || stepsOnTheirWay(task, duties, dispatch)) return false;
    await commit(how === 'drop' ? dropIntents(task, tasks) : finishIntents(task, tasks), config, dispatch);
    return true;
  });
}

/** Deletes a task after everything under it, since one with steps can't be deleted. */
const dropIntents = (task: Task, tasks: readonly Task[]): Intent[] =>
  [...subtasksOf(tasks, task.id).flatMap(step => dropIntents(step, tasks)), { kind: 'task.delete', id: task.id }];

/** Completes a task once its open steps are gone. An open step with something done under it is completed instead, to keep that. */
function finishIntents(task: Task, tasks: readonly Task[]): Intent[] {
  const steps = subtasksOf(tasks, task.id).filter(step => hasOpen(step, tasks))
    .flatMap(step => (step.status === 'pending' && !hasDone(step, tasks) ? dropIntents(step, tasks) : finishIntents(step, tasks)));
  return task.status === 'pending' ? [...steps, { kind: 'task.complete', id: task.id, successorId: null }] : steps;
}
const hasOpen = (task: Task, tasks: readonly Task[]): boolean => task.status === 'pending' || subtasksOf(tasks, task.id).some(step => hasOpen(step, tasks));
/** True when the task, or anything under it, is done. */
export const hasDone = (task: Task, tasks: readonly Task[]): boolean => task.status === 'done' || subtasksOf(tasks, task.id).some(step => hasDone(step, tasks));

/**
 * A routine's schedule is fixed once it exists, so changing it ends this routine and starts a new one with the same
 * template as it is now, edits queued just before included. Two commands, queued in that order; the new one names the
 * old so a refused end holds it back.
 */
export async function changeRoutineScheduleAction(opened: Duty, schedule: Schedule, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<DutyId> {
  const id = genId('d');
  const duty = (await loadView(config.apiBase)).duties.find(d => d.id === opened.id) ?? opened;
  await commit([
    { kind: 'duty.status', id: duty.id, status: 'ended' },
    { kind: 'duty.create', id, title: duty.title, notes: duty.notes, kickoffNote: duty.kickoff_note, taskType: duty.task_type, projectId: duty.project_id,
      catchUp: duty.catch_up, rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone, replaces: duty.id,
      priority: duty.priority, estimateMinutes: duty.estimate_minutes, tagIds: tagIdsOf(duty), steps: dutySteps(duty), leadDays: duty.lead_days },
  ], config, dispatch);
  return id;
}

// ---------- Tags ----------

/** Rename a tag, or make one when `id` is null. False when another tag has the name; the user has been told. */
export function saveTagAction(id: TagId | null, title: TagTitle, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const { tags } = await loadView(config.apiBase);
    const taken = tags.find(tag => tag.id !== id && tagTitleKey(tag.title) === tagTitleKey(title));
    if (taken) {
      dispatch({ type: 'SET_TOAST', message: `There is already a tag called “${taken.title}”.` });
      return false;
    }
    await commit([id === null ? { kind: 'tag.create', id: genId('g'), title } : { kind: 'tag.title', id, title }], config, dispatch);
    return true;
  });
}

/** Delete a tag and take it off every task and routine. The rows it changes are worked out when it is queued. */
export function deleteTagAction(id: TagId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { tags } = await loadView(config.apiBase);
    if (tags.some(tag => tag.id === id)) await commit([{ kind: 'tag.delete', id, affected: [] }], config, dispatch);
  });
}

// ---------- Saved filters ----------

/** Save a filter after the ones there are. */
export function createFilterAction(title: FilterTitle, query: TaskQuery, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<FilterId> {
  return serialized(async () => {
    const { filters } = await loadView(config.apiBase);
    const id = genId('f');
    await commit([{ kind: 'filter.create', id, title, position: nextPosition(filters), query }], config, dispatch);
    return id;
  });
}

export interface FilterChanges {
  title?: FilterTitle;
  query?: TaskQuery;
  /** Which filter to put it before (null for last). */
  beforeId?: FilterId | null;
}

/** False when the filter is gone; the user has been told. */
export function updateFilterAction(id: FilterId, { beforeId, ...values }: FilterChanges, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<boolean> {
  return serialized(async () => {
    const { filters } = await loadView(config.apiBase);
    if (!filters.some(filter => filter.id === id)) {
      dispatch({ type: 'SET_TOAST', message: 'That filter was deleted on another device.' });
      return false;
    }
    const intents: Intent[] = Object.keys(values).length > 0 ? [{ kind: 'filter.edit', id, ...values }] : [];
    if (beforeId !== undefined) {
      const others = sortedFilters(filters).filter(filter => filter.id !== id);
      const index = beforeId === null ? -1 : others.findIndex(filter => filter.id === beforeId);
      const places = placeAt(others, id, index < 0 ? others.length : index);
      // A place is sent with the query, so a filter that can't be read can't be moved to make room.
      const stuck = places.some(({ id: moved }) => filters.some(filter => filter.id === moved && !readStoredQuery(filter.query_json).ok));
      if (stuck) dispatch({ type: 'SET_TOAST', message: "Not moved: a filter this version of the app can't read is in the way." });
      else intents.push(...places.map((write): Intent => ({ kind: 'filter.edit', ...write })));
    }
    await commit(intents, config, dispatch);
    return true;
  });
}

/** Delete a saved filter. No task changes. */
export function deleteFilterAction(id: FilterId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { filters } = await loadView(config.apiBase);
    if (filters.some(filter => filter.id === id)) await commit([{ kind: 'filter.delete', id }], config, dispatch);
  });
}

// ---------- Reminders ----------

export interface ReminderDraft {
  trigger: ReminderTrigger;
  /** The reminder's own words; null shows the task's title. */
  title: NonEmptyString<200> | null;
}

export async function createReminderAction(taskId: TaskId, draft: ReminderDraft, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<ReminderId> {
  const id = genId('r');
  await serialized(() => commit([{ kind: 'reminder.create', id, taskId, ...draft }], config, dispatch));
  return id;
}

/**
 * Save an edited reminder. `changes` holds only what the user changed, so an edit made elsewhere to the rest survives.
 * A paused one given a new time is resumed, since that asks for it to ring.
 */
export async function updateReminderAction(reminder: Reminder, changes: Partial<ReminderDraft>, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  const intents: Intent[] = [];
  if (changes.title !== undefined) intents.push({ kind: 'reminder.title', id: reminder.id, title: changes.title });
  if (changes.trigger !== undefined) {
    intents.push({ kind: 'reminder.trigger', id: reminder.id, trigger: changes.trigger });
    if (reminder.status === 'paused') intents.push({ kind: 'reminder.status', id: reminder.id, status: 'active' });
  }
  await serialized(() => commit(intents, config, dispatch));
}

/** Queue a change of state unless the reminder is no longer in one of `from`, as after a double tap. */
function changeReminderState(from: Reminder['status'][], intent: ReminderIntent, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const reminder = (await loadView(config.apiBase)).reminders.find(r => r.id === intent.id);
    if (reminder && from.includes(reminder.status)) await commit([intent], config, dispatch);
  });
}

export function resumeReminderAction(id: ReminderId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return changeReminderState(['paused'], { kind: 'reminder.status', id, status: 'active' }, config, dispatch);
}

/** Stop a reminder for good. A removed reminder can't come back; set a new one instead. */
export function removeReminderAction(id: ReminderId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return changeReminderState(['active', 'paused', 'acknowledged'], { kind: 'reminder.status', id, status: 'cancelled' }, config, dispatch);
}

/** Mark a reminder that has rung as dealt with. */
export function dismissReminderAction(id: ReminderId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return changeReminderState(['active'], { kind: 'reminder.acknowledge', id }, config, dispatch);
}

/** Give a workspace without planning settings its time zone, which all-day dates are read in. */
export async function setWorkspaceZoneAction(timezone: Timezone, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await serialized(() => commit([{ kind: 'planning.zone', timezone }], config, dispatch));
}
