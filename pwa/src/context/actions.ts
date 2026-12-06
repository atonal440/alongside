import type { Dispatch } from 'react';
import type { Duty, Task, TaskLink } from '../types';
import type { Schedule } from '../domain/routines';
import type { AppAction } from './reducer';
import type { ApiConfig } from '../api/client';
import type { IsoDateTime, NonEmptyString } from '@shared/parse';
import { idbQueueOp } from '../idb/pendingOps';
import { opsAhead } from '../sync/ledger';
import { loadView } from '../sync/view';
import { currentWorkspace } from '../sync/pull';
import { predictBase } from '../sync/base';
import { intentsFromPatch, intentWrites, isCreateIntent, type Intent } from '../sync/intent';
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

// Registered by useSync so that actions can ask for a prompt sync after queueing a command.
let _requestSync: (() => void) | null = null;

export function registerSyncCallback(fn: () => void): void {
  _requestSync = fn;
}

export function requestSync(): void {
  _requestSync?.();
}

function nowIso(): IsoDateTime {
  return new Date().toISOString() as IsoDateTime;
}

// Every user write has one shape: turn it into reliable commands (one per identity it writes), queue
// them, show the result of replaying the queue on the canonical state, and ask for a sync. Each
// command is guarded by the revision it was made against (predicted from the canonical workspace
// plus the commands already queued), so a change made elsewhere meanwhile surfaces as a conflict
// instead of being overwritten, and carries its own command ID so a lost response can be replayed.
// The flush owns sending, ordering, retries and retaining refusals; actions never touch the network.
async function commit(intents: Intent[], config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  if (intents.length > 0) {
    const workspace = (await currentWorkspace(config.apiBase)) ?? { entities: new Map() };
    for (const intent of intents) {
      const base = isCreateIntent(intent) ? null : predictBase(workspace, await opsAhead(workspace), intentWrites(intent)[0]!);
      await idbQueueOp({ op: 'command', commandId: genId('c'), intent, base });
    }
  }
  const view = await loadView(config.apiBase);
  dispatch({ type: 'SET_DATA', tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties });
  if (intents.length > 0) requestSync();
}

async function findTask(id: string, config: ApiConfig): Promise<Task | undefined> {
  return (await loadView(config.apiBase)).tasks.find(t => t.id === id);
}

// Task writes that read the task and then queue commands run one at a time: each reads, builds its edit and queues it
// before the next reads, so a follow-up edit (quick-add's refinement) always sees, and never overwrites, an edit or
// delete the user made meanwhile. Any new read-then-write on a task must go through `serialized`, and its work must
// always settle, or later writes wait behind it.
let mutationChain: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(work);
  mutationChain = run.catch(() => undefined);
  return run;
}

// Run a pure mutation against the current task, then queue the commands for what it changed. A
// refused mutation (for example focusing a completed task) is reported and queues nothing.
function mutate(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  apply: (task: Task) => Result<TaskWrite, LocalMutationError> | null,
): Promise<boolean> {
  return serialized(() => mutateNow(id, config, dispatch, apply));
}

async function mutateNow(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  apply: (task: Task) => Result<TaskWrite, LocalMutationError> | null,
): Promise<boolean> {
  const task = await findTask(id, config);
  if (!task) return false;
  const mutation = apply(task);
  if (mutation === null) return false; // nothing to do for this task as it is now
  if (!mutation.ok) {
    dispatch({ type: 'SET_TOAST', message: mutation.error.message });
    return false;
  }
  await commit(intentsFromPatch(task, mutation.value.body as TaskUpdatePatch & { status?: string }), config, dispatch);
  return true;
}

/** The new task's id, so quick-add can refine it once the date parser and model have read the text. */
export async function createTaskAction(
  title: NonEmptyString<200>,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<string> {
  const id = genId('t');
  await commit([{ kind: 'task.create', id, title, notes: null, kickoffNote: null, taskType: 'action' }], config, dispatch);
  return id;
}

/**
 * Quick-add's follow-up edit. `patchFor` sees the task exactly as it is when the edit is applied (the same read the
 * write is built from), so it can leave alone anything the user changed meanwhile. Null means nothing to apply.
 */
export async function refineTaskAction(
  id: string,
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
  id: string,
  updates: TaskUpdatePatch,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyUpdate(task, updates, nowIso()));
}

export function deleteTaskAction(id: string, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  return serialized(() => deleteTaskNow(id, config, dispatch));
}

async function deleteTaskNow(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  if (!(await findTask(id, config))) return;
  if (subtasksOf((await loadView(config.apiBase)).tasks, id).length > 0) {
    dispatch({ type: 'SET_TOAST', message: 'This task has subtasks; delete or detach them first.' });
    return;
  }
  await commit([{ kind: 'task.delete', id }], config, dispatch);
}

export function completeTaskAction(id: string, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<string | null> {
  return serialized(() => completeTaskNow(id, config, dispatch));
}

async function completeTaskNow(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<string | null> {
  const task = await findTask(id, config);
  if (!task) return null;
  if (subtasksOf((await loadView(config.apiBase)).tasks, id).some(child => child.status === 'pending')) {
    dispatch({ type: 'SET_TOAST', message: 'Complete the open subtasks first.' });
    return null;
  }
  const mutation = applyComplete(task, nowIso());
  if (!mutation.ok) {
    dispatch({ type: 'SET_TOAST', message: mutation.error.message });
    return null;
  }
  await commit([{ kind: 'task.complete', id, successorId: task.recurrence !== null ? genId('t') : null }], config, dispatch);
  // The server creates the next occurrence; it arrives with the next sync.
  return mutation.value.wasRecurring ? 'Done! The next occurrence will appear after syncing.' : null;
}

export async function deferTaskAction(
  id: string,
  defer: DeferInput,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyDefer(task, defer, nowIso()));
}

export async function clearDeferAction(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyClearDefer(task, nowIso()));
}

export async function focusTaskAction(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  hours = 3,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyFocus(task, hours, nowIso()));
}

export async function unfocusTaskAction(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyUnfocus(task, nowIso()));
}

export async function reopenTaskAction(
  id: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  await mutate(id, config, dispatch, task => applyReopen(task, nowIso()));
}

export async function createLinkAction(
  fromId: string,
  toId: string,
  linkType: TaskLink['link_type'],
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<void> {
  const [from, to] = linkType === 'related' && fromId > toId ? [toId, fromId] : [fromId, toId];
  await commit([{ kind: 'link.add', from, to, linkType }], config, dispatch);
}

export async function deleteLinkAction(
  fromId: string,
  toId: string,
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
  title: string;
  notes: string | null;
  taskType: 'action' | 'plan';
  catchUp: 'next' | 'all';
}

/** Start a routine. The worker makes each task when its occurrence comes due. */
export async function createRoutineAction(
  template: RoutineTemplate & { projectId: string | null },
  schedule: Schedule,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
): Promise<string> {
  const id = genId('d');
  await commit([{ kind: 'duty.create', id, ...template, kickoffNote: null, rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone }], config, dispatch);
  return id;
}

/** Rewrite a routine's template; tasks it already made are not touched. */
export async function updateRoutineAction(id: string, template: RoutineTemplate, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await commit([{ kind: 'duty.content', id, ...template }], config, dispatch);
}

export async function setRoutineStatusAction(id: string, status: 'active' | 'paused' | 'ended', config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<void> {
  await commit([{ kind: 'duty.status', id, status }], config, dispatch);
}

/**
 * A routine's schedule is fixed once it exists, so changing it ends this routine and starts a new one with the same
 * template. Two commands, queued in that order; the new one names the old so a refused end holds it back.
 */
export async function changeRoutineScheduleAction(duty: Duty, schedule: Schedule, config: ApiConfig, dispatch: Dispatch<AppAction>): Promise<string> {
  const id = genId('d');
  await commit([
    { kind: 'duty.status', id: duty.id, status: 'ended' },
    { kind: 'duty.create', id, title: duty.title, notes: duty.notes, kickoffNote: duty.kickoff_note, taskType: duty.task_type, projectId: duty.project_id,
      catchUp: duty.catch_up as RoutineTemplate['catchUp'], rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone, replaces: duty.id },
  ], config, dispatch);
  return id;
}
