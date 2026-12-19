import * as v from 'valibot';
import type { Brand } from './brand';
import { parseSchema, type ValidationError } from './parse/primitives';
import { MinuteInstantSchema, parseLocalDate, type MinuteInstant } from './parse/temporal';
import type { Timezone } from './parse/time';
import { err, ok, type Result } from './result';
import type { Reminder, Task } from './schema';
import { effectiveDates } from './readiness';
import {
  RelativeOffsetSchema, TaskDateRoleSchema, parseTemporalPointText, resolveDateBoundary, resolveOffset,
  type RelativeOffset, type TaskDateRole, type TemporalPoint,
} from './temporal';

/**
 * When a reminder fires. `at` is a fixed instant. `task_date` is an offset from one of its
 * task's date roles; it moves when the date moves and waits while the date is unset.
 * Elapsed offsets count from the role's boundary (the start of an all-day availability, the
 * end of an all-day target or deadline, or the instant itself); calendar-day offsets land on
 * a local time in the date's own zone.
 */
export const ReminderTriggerSchema = v.variant('kind', [
  v.strictObject({ kind: v.literal('at'), at: MinuteInstantSchema }),
  v.strictObject({ kind: v.literal('task_date'), role: TaskDateRoleSchema, offset: RelativeOffsetSchema }),
]);
export type ReminderTrigger = v.InferOutput<typeof ReminderTriggerSchema>;
export const parseReminderTrigger = (input: unknown) => parseSchema(ReminderTriggerSchema, input);

function offsetJson(offset: RelativeOffset) {
  return offset.kind === 'elapsed_minutes'
    ? { kind: offset.kind, minutes: offset.minutes }
    : { kind: offset.kind, days: offset.days, localTime: offset.localTime };
}
export type ReminderTriggerText = Brand<string, 'ReminderTriggerText'>;

/** The single stored spelling of a trigger: fixed key order, so equal triggers are equal text. */
export function reminderTriggerText(trigger: ReminderTrigger): ReminderTriggerText {
  return JSON.stringify(trigger.kind === 'at'
    ? { kind: trigger.kind, at: trigger.at }
    : { kind: trigger.kind, role: trigger.role, offset: offsetJson(trigger.offset) }) as ReminderTriggerText;
}
export function parseReminderTriggerText(text: string): Result<ReminderTrigger, ValidationError[]> {
  try { return parseReminderTrigger(JSON.parse(text)); } catch {
    return err([{ path: [], code: 'invalid_json', message: 'Expected reminder trigger JSON.' }]);
  }
}
/** A stored trigger column: canonical ReminderTrigger JSON text. */
export const ReminderTriggerTextSchema = v.pipe(
  v.string(),
  v.check(text => {
    const parsed = parseReminderTriggerText(text);
    return parsed.ok && reminderTriggerText(parsed.value) === text;
  }, 'Expected canonical reminder trigger JSON.'),
  v.transform(value => value as ReminderTriggerText),
);

export const REMINDER_STATUSES = ['active', 'paused', 'acknowledged', 'cancelled'] as const;
export const REMINDER_PAST_DUE = ['send_now', 'inbox_only', 'skip'] as const;
export const REMINDER_DEFAULT_EXPIRY_MINUTES = 1440;
export const REMINDER_MAX_EXPIRY_MINUTES = 10_080;

/** Why a live reminder has no time to fire right now. Each clears by itself when the cause does. */
export type ReminderWaitReason =
  /** The task has no value for the trigger's date role. */
  | 'missing_anchor'
  /** The task is done; reopening it re-arms the reminder. */
  | 'task_closed'
  /** The task is gone. The reminder stays until it is cancelled. */
  | 'task_missing'
  /** An all-day target needs the workspace planning zone, which is not set. */
  | 'no_planning_zone'
  /** The offset lands outside the supported range or on a local date that does not exist. */
  | 'unresolvable';

export type ReminderResolution =
  | {
    state: 'scheduled';
    /** When the trigger fires, before any snooze. */
    fireAt: MinuteInstant;
    /** When it is due: the snooze time while a snooze of this firing holds, otherwise fireAt. */
    dueAt: MinuteInstant;
    /** After this, an undelivered firing is missed rather than sent. */
    expiresAt: MinuteInstant;
    /** The task whose own date set the anchor (itself or an ancestor), or null for a fixed time. */
    sourceTaskId: string | null;
    snoozed: boolean;
  }
  | { state: 'paused' | 'acknowledged' | 'cancelled' }
  | { state: 'waiting'; reason: ReminderWaitReason };

const minute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}:00Z` as MinuteInstant;

/** The task's own point for a role: target from due_date (all-day dates in the planning zone), the others from their columns. */
function ownPoint(task: Task, role: TaskDateRole, planningZone: Timezone | null): Result<TemporalPoint | null, ReminderWaitReason> {
  if (role !== 'target') {
    const text = role === 'available_from' ? task.available_from : task.deadline;
    if (text === null || text === undefined) return ok(null);
    const point = parseTemporalPointText(text);
    return point.ok ? ok(point.value) : err('unresolvable');
  }
  if (task.due_date === null) return ok(null);
  if (task.due_all_day === false) {
    const at = parseSchema(MinuteInstantSchema, task.due_date);
    if (!at.ok) return err('unresolvable');
    // The zone only matters for calendar-day offsets; UTC is the honest default without one.
    return ok({ kind: 'instant', at: at.value, timezone: planningZone ?? ('UTC' as Timezone) });
  }
  if (planningZone === null) return err('no_planning_zone');
  const date = parseLocalDate(task.due_date.slice(0, 10));
  return date.ok ? ok({ kind: 'date', date: date.value, timezone: planningZone }) : err('unresolvable');
}

/** The point a task_date trigger anchors on: the task's own target, or its effective (inherited) availability or deadline. */
function anchorPoint(task: Task, role: TaskDateRole, tasks: readonly Task[], planningZone: Timezone | null): Result<{ point: TemporalPoint; sourceTaskId: string } | null, ReminderWaitReason> {
  if (role === 'target') {
    const point = ownPoint(task, role, planningZone);
    if (!point.ok) return point;
    return ok(point.value === null ? null : { point: point.value, sourceTaskId: task.id });
  }
  const effective = effectiveDates(task, tasks);
  const boundary = role === 'available_from' ? effective.availableFrom : effective.deadline;
  if (boundary === null) return ok(null);
  const source = boundary.sourceId === task.id ? task : tasks.find(candidate => candidate.id === boundary.sourceId);
  if (source === undefined) return err('unresolvable');
  const point = ownPoint(source, role, planningZone);
  if (!point.ok) return point;
  return ok(point.value === null ? null : { point: point.value, sourceTaskId: source.id });
}

function offsetFrom(point: TemporalPoint, role: TaskDateRole, offset: RelativeOffset): MinuteInstant | null {
  if (offset.kind === 'elapsed_minutes') {
    const boundary = resolveDateBoundary(point, role);
    if (!boundary.ok) return null;
    const at = Date.parse(boundary.value.at) + offset.minutes * 60_000;
    const parsed = parseSchema(MinuteInstantSchema, new Date(at).toISOString());
    return parsed.ok ? parsed.value : null;
  }
  const resolved = resolveOffset(point, offset, undefined, 'earlier');
  if (resolved.ok) return resolved.value;
  // A local time skipped by a clock change moves to the next instant that exists.
  if (resolved.error.code === 'nonexistent_local_time') {
    const later = resolved.error.alternatives.map(alt => alt.at).sort().at(-1);
    return later ?? null;
  }
  return null;
}

/**
 * The firing a reminder is waiting for, from its stored trigger and the current task dates.
 * `tasks` must hold the reminder's task and its ancestors (more is fine). Pure: the same rows
 * give the same answer on the worker, the PWA and in tests.
 */
export function resolveReminder(reminder: Reminder, tasks: readonly Task[], planningZone: Timezone | null): ReminderResolution {
  if (reminder.status !== 'active') return { state: reminder.status };
  const trigger = parseReminderTriggerText(reminder.trigger_json);
  if (!trigger.ok) return { state: 'waiting', reason: 'unresolvable' };
  let fireAt: MinuteInstant | null;
  let sourceTaskId: string | null = null;
  const task = reminder.task_id === null ? null : tasks.find(candidate => candidate.id === reminder.task_id);
  if (reminder.task_id !== null) {
    if (task === undefined || task === null) return { state: 'waiting', reason: 'task_missing' };
    if (task.status === 'done') return { state: 'waiting', reason: 'task_closed' };
  }
  if (trigger.value.kind === 'at') {
    fireAt = trigger.value.at;
  } else {
    if (task === null || task === undefined) return { state: 'waiting', reason: 'task_missing' };
    const anchor = anchorPoint(task, trigger.value.role, tasks, planningZone);
    if (!anchor.ok) return { state: 'waiting', reason: anchor.error };
    if (anchor.value === null) return { state: 'waiting', reason: 'missing_anchor' };
    fireAt = offsetFrom(anchor.value.point, trigger.value.role, trigger.value.offset);
    sourceTaskId = anchor.value.sourceTaskId;
    if (fireAt === null) return { state: 'waiting', reason: 'unresolvable' };
  }
  const snoozed = reminder.snoozed_until !== null && reminder.snoozed_fire_at === fireAt;
  const dueAt = snoozed ? reminder.snoozed_until as MinuteInstant : fireAt;
  const expiresAt = minute(Date.parse(dueAt) + reminder.expires_after_minutes * 60_000);
  return { state: 'scheduled', fireAt, dueAt, expiresAt, sourceTaskId, snoozed };
}
