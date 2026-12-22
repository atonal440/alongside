import type { Task } from '@shared/types';
import type { TagChange } from './planning';
import {
  parseIsoDateTime,
  type BoundedString,
  type DeferKind,
  type IsoDateTime,
  type NonEmptyString,
  type Priority,
  type ProjectId,
  type TaskId,
  type TaskType,
} from '@shared/parse';
import { storedDateRoleProblem, type TemporalPointText } from '@shared/temporal';
import { EMPTY_PLANNING_FIELDS, type TagIdsText } from '@shared/wire/rows';
import { taskFromRow } from '@shared/domain/task';
import { ok, err, type Result } from '@shared/result';

export type TaskUpdateBody = Partial<{
  title: string;
  notes: string | null;
  due_date: string | null;
  due_all_day: boolean | null;
  available_from: string | null;
  deadline: string | null;
  task_type: string;
  project_id: string | null;
  kickoff_note: string | null;
  session_log: string | null;
  status: string;
  defer_until: string | null;
  defer_kind: string;
  focused_until: string | null;
}>;

export type LocalMutationError = { code: string; message: string };

export interface TaskWrite {
  task: Task;
  body: TaskUpdateBody;
}

// Discriminated defer input — makes { kind: 'someday', until: ... } unrepresentable.
export type DeferInput =
  | { kind: 'someday' }
  | { kind: 'until'; until: IsoDateTime };

// Content-field update patch. Excludes status (use applyComplete/applyReopen).
// All string fields are branded — raw strings cannot be passed without parsing first.
// Defer fields included so EditView's unified save works through updateTaskAction;
// dedicated applyDefer/applyClearDefer enforce atomicity for the action buttons.
export interface TaskUpdatePatch {
  title?: NonEmptyString<200>;
  notes?: BoundedString<10000> | null;
  due_date?: IsoDateTime | null;
  /** Null exactly when the due date is. */
  due_all_day?: boolean | null;
  /** The hard dates, each null or a stored point. */
  available_from?: TemporalPointText | null;
  deadline?: TemporalPointText | null;
  task_type?: TaskType;
  project_id?: ProjectId | null;
  priority?: Priority;
  estimate_minutes?: number | null;
  tag_ids?: TagIdsText;
  kickoff_note?: BoundedString<2000> | null;
  session_log?: BoundedString<10000> | null;
  defer_kind?: DeferKind;
  defer_until?: IsoDateTime | null;
  focused_until?: IsoDateTime | null;
}

/** An edit to a task: its fields, and which tags to put on or take off. */
export type TaskEdit = Omit<TaskUpdatePatch, 'tag_ids'> & { tags?: TagChange };

// Max focus window, mirrors worker/src/mcp.ts MAX_FOCUS_HOURS.
const MAX_FOCUS_HOURS = 24;

export function newLocalTask(
  title: NonEmptyString<200>,
  nowIso: IsoDateTime,
  id: TaskId,
): Task {
  return {
    id,
    title,
    notes: null,
    status: 'pending',
    due_date: null,
    due_all_day: null,
    recurrence: null,
    created_at: nowIso,
    updated_at: nowIso,
    defer_until: null,
    defer_kind: 'none',
    task_type: 'action',
    project_id: null,
    kickoff_note: null,
    session_log: null,
    focused_until: null,
    duty_id: null,
    occurrence_at: null,
    available_from: null,
    deadline: null,
    parent_id: null,
    position: null,
    ...EMPTY_PLANNING_FIELDS,
  };
}

/** Direct subtasks of a task, among the tasks the user can currently see. */
export function subtasksOf(tasks: readonly Task[], id: string): Task[] {
  return tasks.filter(task => task.parent_id === id);
}

// General-purpose content update. Validates the resulting row with shared taskFromRow
// so done/defer/focus and other cross-field invariants stay single-sourced.
export function applyUpdate(
  task: Task,
  patch: TaskUpdatePatch,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  const updated: Task = { ...task, ...patch, updated_at: nowIso };
  if (storedDateRoleProblem(updated)) return err({ code: 'empty_window', message: 'The deadline has to be after the start date.' });
  const parsed = taskFromRow(updated);
  if (!parsed.ok) {
    const first = parsed.error[0]!;
    return err({ code: first.code, message: first.message });
  }

  const body: TaskUpdateBody = { ...patch };
  return ok({ task: updated, body });
}

// Marks task done. A legacy `recurrence` is left as stored; completing never creates a successor.
export function applyComplete(
  task: Task,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  if (task.status === 'done') {
    return err({ code: 'already_done', message: 'Task is already complete.' });
  }
  // Clear focus/defer: done tasks cannot be deferred or focused (mirrors server invariant).
  const updated: Task = {
    ...task,
    status: 'done',
    defer_kind: 'none',
    defer_until: null,
    focused_until: null,
    updated_at: nowIso,
  };
  // complete endpoint takes no body; body field is unused by the action creator.
  const body: TaskUpdateBody = {};
  return ok({ task: updated, body });
}

// Atomic defer: kind='until' sets both fields; 'someday' nulls defer_until.
// Always clears focused_until — deferring and focusing are mutually exclusive.
export function applyDefer(
  task: Task,
  defer: DeferInput,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  if (task.status === 'done') {
    return err({ code: 'not_pending', message: 'Cannot defer a completed task.' });
  }
  const defer_kind = defer.kind;
  const defer_until = defer.kind === 'until' ? defer.until : null;
  const updated: Task = { ...task, defer_kind, defer_until, focused_until: null, updated_at: nowIso };
  const body: TaskUpdateBody = { defer_kind, defer_until, focused_until: null };
  return ok({ task: updated, body });
}

export function applyClearDefer(
  task: Task,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  if (task.status === 'done') {
    return err({ code: 'not_pending', message: 'Cannot clear defer on a completed task.' });
  }
  const updated: Task = { ...task, defer_kind: 'none', defer_until: null, updated_at: nowIso };
  const body: TaskUpdateBody = { defer_kind: 'none', defer_until: null };
  return ok({ task: updated, body });
}

// Focus hours must be finite, positive, and ≤ MAX_FOCUS_HOURS (mirrors worker).
export function applyFocus(
  task: Task,
  hours: number,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  if (task.status === 'done') {
    return err({ code: 'not_pending', message: 'Cannot focus a completed task.' });
  }
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_FOCUS_HOURS) {
    return err({
      code: 'invalid_hours',
      message: `Focus hours must be greater than 0 and no more than ${MAX_FOCUS_HOURS}.`,
    });
  }
  const focusedRaw = new Date(Date.parse(nowIso) + hours * 3_600_000).toISOString();
  const parsedFocus = parseIsoDateTime(focusedRaw);
  if (!parsedFocus.ok) {
    return err({ code: 'invalid_hours', message: 'Focus end time is out of range.' });
  }
  const focused_until = parsedFocus.value;
  // Mirror worker's focusTaskPlan: focusing a deferred task clears the defer.
  const clearDefer = task.defer_kind !== 'none';
  const updated: Task = {
    ...task,
    focused_until,
    ...(clearDefer ? { defer_kind: 'none', defer_until: null } : {}),
    updated_at: nowIso,
  };
  const body: TaskUpdateBody = {
    focused_until,
    ...(clearDefer ? { defer_kind: 'none', defer_until: null } : {}),
  };
  return ok({ task: updated, body });
}

export function applyUnfocus(
  task: Task,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  const updated: Task = { ...task, focused_until: null, updated_at: nowIso };
  const body: TaskUpdateBody = { focused_until: null };
  return ok({ task: updated, body });
}

// Mirrors worker's reopenTaskPlan: accepts done tasks and deferred pending tasks.
// Always produces status='pending', defer_kind='none', defer_until=null, focused_until=null.
export function applyReopen(
  task: Task,
  nowIso: IsoDateTime,
): Result<TaskWrite, LocalMutationError> {
  const isDone = task.status === 'done';
  const isDeferred = task.defer_kind !== 'none';
  if (!isDone && !isDeferred) {
    return err({ code: 'not_reopenable', message: 'Only completed or deferred tasks can be reopened.' });
  }
  const updated: Task = {
    ...task,
    status: 'pending',
    defer_kind: 'none',
    defer_until: null,
    focused_until: null,
    updated_at: nowIso,
  };
  const body: TaskUpdateBody = {
    status: 'pending',
    defer_kind: 'none',
    defer_until: null,
    focused_until: null,
  };
  return ok({ task: updated, body });
}
