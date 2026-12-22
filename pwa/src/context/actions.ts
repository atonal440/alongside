import type { Dispatch } from 'react';
import type { Duty, Reminder, Task, TaskLink } from '../types';
import type { Schedule } from '../domain/routines';
import type { AppAction } from './reducer';
import type { ApiConfig } from '../api/client';
import type { BoundedString, DutyId, IsoDateTime, NonEmptyString, ProjectId, ReminderId, TaskId, TaskStatus, Timezone } from '@shared/parse';
import { loadView } from '../sync/view';
import { queueIntents } from '../sync/commit';
import { intentsFromPatch, type Intent, type ReminderIntent } from '../sync/intent';
import { genId } from '../utils/genId';
import { stepsOf } from '../utils/steps';
import { placeAt } from '../domain/order';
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
  type TaskUpdatePatch,
  type TaskWrite,
} from '../domain/taskMutations';
import type { Result } from '@shared/result';
import type { PROJECT_TITLE_MAX } from '@shared/wire/rows';
import type { ReminderTrigger } from '@shared/reminders';

export type ProjectTitle = NonEmptyString<typeof PROJECT_TITLE_MAX>;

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
    dispatch({ type: 'SET_DATA', tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties, reminders: view.reminders, filters: view.filters, planningZone: view.planningZone });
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
  apply: (task: Task) => Result<TaskWrite, LocalMutationError> | null,
): Promise<boolean> {
  return serialized(async () => {
    const task = (await loadView(config.apiBase)).tasks.find(t => t.id === id);
    if (!task) return false;
    const mutation = apply(task);
    if (mutation === null) return false;
    if (!mutation.ok) {
      dispatch({ type: 'SET_TOAST', message: mutation.error.message });
      return false;
    }
    await commit(intentsFromPatch(task, mutation.value.body as TaskUpdatePatch & { status?: TaskStatus }), config, dispatch);
    return true;
  });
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
 * Quick-add's follow-up edit. `patchFor` sees the task as it is when the edit is applied,
 * so it leaves alone anything the user changed meanwhile. Null means nothing to apply.
 */
export async function refineTaskAction(
  id: TaskId,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  patchFor: (task: Task) => TaskUpdatePatch | null,
): Promise<boolean> {
  return mutate(id, config, dispatch, task => {
    const patch = patchFor(task);
    return patch === null ? null : applyUpdate(task, patch, nowIso());
  });
}

/** False when nothing was saved, because the edit was refused or the task is gone; the person is told which. */
export async function updateTaskAction(
  id: TaskId,
  updates: TaskUpdatePatch,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<boolean> {
  let found = false;
  const saved = await mutate(id, config, dispatch, task => {
    found = true;
    return applyUpdate(task, updates, nowIso());
  });
  if (!found) dispatch({ type: 'SET_TOAST', message: 'That task no longer exists.' });
  return saved;
}

export function deleteTaskAction(id: TaskId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(async () => {
    const { tasks } = await loadView(config.apiBase);
    if (!tasks.some(t => t.id === id)) return;
    if (subtasksOf(tasks, id).length > 0) {
      dispatch({ type: 'SET_TOAST', message: 'This task has subtasks; delete or detach them first.' });
      return;
    }
    await commit([{ kind: 'task.delete', id }], config, dispatch);
  });
}

export function completeTaskAction(id: TaskId, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<string | null> {
  return serialized(async () => {
    const { tasks } = await loadView(config.apiBase);
    const task = tasks.find(t => t.id === id);
    if (!task) return null;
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
    const { projects } = await loadView(config.apiBase);
    if (!projects.some(p => p.id === id)) return true;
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
}

/** Start a routine. The worker makes each task when its occurrence comes due. */
export async function createRoutineAction(
  template: RoutineTemplate & { projectId: ProjectId | null },
  schedule: Schedule,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<DutyId> {
  const id = genId('d');
  await commit([{ kind: 'duty.create', id, ...template, kickoffNote: null, rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone }], config, dispatch);
  return id;
}

/** Rewrite a routine's template; tasks it already made are not touched. */
export async function updateRoutineAction(id: DutyId, template: RoutineTemplate, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await commit([{ kind: 'duty.content', id, ...template }], config, dispatch);
}

export async function setRoutineStatusAction(id: DutyId, status: 'active' | 'paused' | 'ended', config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await commit([{ kind: 'duty.status', id, status }], config, dispatch);
}

/**
 * A routine's schedule is fixed once it exists, so changing it ends this routine and starts a new one with the same
 * template. Two commands, queued in that order; the new one names the old so a refused end holds it back.
 */
export async function changeRoutineScheduleAction(duty: Duty, schedule: Schedule, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<DutyId> {
  const id = genId('d');
  await commit([
    { kind: 'duty.status', id: duty.id, status: 'ended' },
    { kind: 'duty.create', id, title: duty.title, notes: duty.notes, kickoffNote: duty.kickoff_note, taskType: duty.task_type, projectId: duty.project_id,
      catchUp: duty.catch_up, rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone, replaces: duty.id },
  ], config, dispatch);
  return id;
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
