import type { Dispatch } from 'react';
import type { Duty, Reminder, Task, TaskLink } from '../types';
import type { Schedule } from '../domain/routines';
import type { AppAction } from './reducer';
import type { ApiConfig } from '../api/client';
import type { BoundedString, DutyId, IsoDateTime, NonEmptyString, ProjectId, ReminderId, TaskId, TaskStatus, Timezone } from '@shared/parse';
import { idbQueueOps } from '../idb/pendingOps';
import type { PendingOpPayload } from '../api/pendingOps';
import { opsAhead } from '../sync/ledger';
import { loadView } from '../sync/view';
import { currentWorkspace } from '../sync/pull';
import { predictBase } from '../sync/base';
import { intentsFromPatch, intentWrites, isCreateIntent, type Intent, type ReminderIntent } from '../sync/intent';
import { genId } from '../utils/genId';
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
import type { ReminderTrigger } from '@shared/reminders';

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

// Turn intents into reliable commands, queue them in one IDB transaction, replay onto the canonical
// workspace once, and ask for a sync. Each command's base revision is predicted sequentially against
// the canonical workspace plus already-queued ops (including earlier intents in this same batch).
async function commit(intents: Intent[], config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  if (intents.length > 0) {
    const workspace = (await currentWorkspace(config.apiBase)) ?? { entities: new Map() };
    const ahead = [...await opsAhead(workspace)];
    const payloads: PendingOpPayload[] = [];
    const createdAt = nowIso();
    for (const intent of intents) {
      const base = isCreateIntent(intent) ? null : predictBase(workspace, ahead, intentWrites(intent)[0]!);
      const payload: PendingOpPayload = { op: 'command', commandId: genId('c'), intent, base };
      payloads.push(payload);
      ahead.push({ ...payload, created_at: createdAt, attempts: 0 });
    }
    await idbQueueOps(payloads);
  }
  try {
    const view = await loadView(config.apiBase);
    dispatch({ type: 'SET_DATA', tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties, reminders: view.reminders, planningZone: view.planningZone });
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
): Promise<TaskId> {
  const id = genId('t');
  await commit([{ kind: 'task.create', id, title, notes: null, kickoffNote: null, taskType: 'action' }], config, dispatch);
  return id;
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

export async function updateTaskAction(
  id: TaskId,
  updates: TaskUpdatePatch,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyUpdate(task, updates, nowIso()));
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
