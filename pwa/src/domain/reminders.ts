import { parseLocalTime, parseMinuteInstant, parseSignedDays, parseSignedMinutes, type MinuteInstant, type Timezone } from '@shared/parse';
import { effectiveDates } from '@shared/readiness';
import {
  parseReminderTriggerText, reminderTriggerText, resolveReminder, REMINDER_DEFAULT_EXPIRY_MINUTES,
  type ReminderResolution, type ReminderTrigger, type ReminderWaitReason,
} from '@shared/reminders';
import { err, ok, type Result } from '@shared/result';
import { parseTemporalPointText, type TaskDateRole } from '@shared/temporal';
import type { Reminder, Task } from '../types';
import { localDateOf } from '../utils/design';
import { shiftDay, todayKey, type DayKey } from './board';
import { browserZone, occurrenceLabel, zonedInstant } from './routines';

/**
 * The words and form state behind "Remind me". When a reminder fires is never worked out here:
 * `resolveReminder` is shared with the worker, so what the PWA shows is what will ring.
 */

export const DEFAULT_REMINDER_TIME = '09:00';
const EVENING_TIME = '18:00';

// ---------- what a reminder can count from ----------

export interface ReminderAnchor {
  role: TaskDateRole;
  /** Whether the date has a time of day, so "10 minutes before" makes sense. */
  timed: boolean;
}

/** The dates a reminder on this task can follow. A step can follow a deadline or start date it inherits. */
export function anchorsOf(task: Task, tasks: readonly Task[]): ReminderAnchor[] {
  const anchors: ReminderAnchor[] = [];
  if (task.due_date) anchors.push({ role: 'target', timed: task.due_all_day === false });
  const { deadline, availableFrom } = effectiveDates(task, tasks);
  const timed = (sourceId: string, column: 'deadline' | 'available_from') => {
    const text = tasks.find(t => t.id === sourceId)?.[column];
    const point = text ? parseTemporalPointText(text) : null;
    return point?.ok === true && point.value.kind === 'instant';
  };
  if (deadline) anchors.push({ role: 'deadline', timed: timed(deadline.sourceId, 'deadline') });
  if (availableFrom) anchors.push({ role: 'available_from', timed: timed(availableFrom.sourceId, 'available_from') });
  return anchors;
}

const ROLE_NOUN: Record<TaskDateRole, string> = { target: 'due date', deadline: 'deadline', available_from: 'start date' };
const ROLE_MOMENT: Record<TaskDateRole, string> = { target: "When it's due", deadline: 'At the deadline', available_from: 'When it opens' };
export const roleLabel = (role: TaskDateRole): string => `From the ${ROLE_NOUN[role]}`;

// ---------- offsets ----------

/** An offset as a form value: `m:-10` is ten minutes before, `d:-1` is the day before at the form's time. */
export type OffsetKey = `${'m' | 'd'}:${number}`;
const TIMED_OFFSETS: readonly OffsetKey[] = ['m:0', 'm:-10', 'm:-30', 'm:-60'];
const DAY_OFFSETS: readonly OffsetKey[] = ['d:0', 'd:-1', 'd:-2', 'd:-7'];

const splitOffset = (key: OffsetKey): { unit: 'm' | 'd'; amount: number } => ({ unit: key[0] as 'm' | 'd', amount: Number(key.slice(2)) });
export const isDayOffset = (key: OffsetKey): boolean => key.startsWith('d:');

/** The choices for a date, plus `current` when it is one that only another client offers. */
export function offsetsFor(timed: boolean, current: OffsetKey): OffsetKey[] {
  const offered = timed ? [...TIMED_OFFSETS, ...DAY_OFFSETS] : [...DAY_OFFSETS];
  return offered.includes(current) ? offered : [current, ...offered];
}

function duration(minutes: number): string {
  const [size, unit] = minutes % 1440 === 0 ? [1440, 'day'] : minutes % 60 === 0 ? [60, 'hour'] : [1, 'minute'];
  const count = minutes / size;
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** "10 minutes before the due date", "The day before the deadline", "On the due date". */
export function offsetLabel(key: OffsetKey, role: TaskDateRole): string {
  const { unit, amount } = splitOffset(key);
  const side = amount < 0 ? 'before' : 'after';
  const size = Math.abs(amount);
  if (unit === 'm') return amount === 0 ? ROLE_MOMENT[role] : `${duration(size)} ${side} the ${ROLE_NOUN[role]}`;
  if (amount === 0) return `On the ${ROLE_NOUN[role]}`;
  return `${size === 1 ? 'The day' : size === 7 ? 'A week' : `${size} days`} ${side} the ${ROLE_NOUN[role]}`;
}

// ---------- the form ----------

export interface ReminderForm {
  /** A set time, or one of the task's dates. */
  anchor: 'at' | TaskDateRole;
  /** For a set time. */
  day: DayKey;
  /** For a set time or a day offset, as `HH:MM`. */
  time: string;
  /** For one of the task's dates. */
  offset: OffsetKey;
}

const localTime = (iso: string): string => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

export function formFromTrigger(trigger: ReminderTrigger, nowIso: string): ReminderForm {
  if (trigger.kind === 'at') return { anchor: 'at', day: localDateOf(trigger.at), time: localTime(trigger.at), offset: 'd:0' };
  const { offset, role } = trigger;
  const base = { anchor: role, day: shiftDay(todayKey(nowIso), 1) };
  return offset.kind === 'elapsed_minutes'
    ? { ...base, time: DEFAULT_REMINDER_TIME, offset: `m:${offset.minutes}` }
    : { ...base, time: offset.localTime, offset: `d:${offset.days}` };
}

/** What the form asks for, or why it can't be a reminder yet. */
export function triggerFromForm(form: ReminderForm): Result<ReminderTrigger, string> {
  if (form.anchor === 'at') {
    if (!form.day || !form.time) return err('Choose a day and a time.');
    const at = zonedInstant(form.day, form.time, browserZone());
    if (at === null) return err('The clocks change then, so that time does not exist. Pick another.');
    const parsed = Number.isFinite(at.getTime()) ? parseMinuteInstant(at.toISOString()) : null;
    return parsed?.ok ? ok({ kind: 'at', at: parsed.value }) : err('Choose a valid day.');
  }
  const { unit, amount } = splitOffset(form.offset);
  if (unit === 'm') {
    const minutes = parseSignedMinutes(amount);
    return minutes.ok ? ok({ kind: 'task_date', role: form.anchor, offset: { kind: 'elapsed_minutes', minutes: minutes.value } }) : err('That is too far away.');
  }
  const days = parseSignedDays(amount);
  const time = parseLocalTime(form.time);
  if (!time.ok) return err('Choose a time.');
  return days.ok ? ok({ kind: 'task_date', role: form.anchor, offset: { kind: 'calendar_days', days: days.value, localTime: time.value } }) : err('That is too far away.');
}

/** When a trigger would fire for a task, without saving anything. */
export function previewTrigger(trigger: ReminderTrigger, task: Task, tasks: readonly Task[], zone: Timezone | null): ReminderResolution {
  const row: Reminder = {
    id: 'r_preview' as Reminder['id'], title: null, notes: null, task_id: task.id, trigger_json: reminderTriggerText(trigger), status: 'active',
    past_due: 'send_now', expires_after_minutes: REMINDER_DEFAULT_EXPIRY_MINUTES, snoozed_until: null, snoozed_fire_at: null,
    created_at: task.created_at, updated_at: task.updated_at,
  };
  return resolveReminder(row, tasks, zone);
}

/**
 * Where a new reminder starts: shortly before a timed due date, the morning of an all-day one, or
 * tomorrow morning when there is no due date or that moment has passed.
 */
export function defaultForm(task: Task, tasks: readonly Task[], zone: Timezone | null, nowIso: string): ReminderForm {
  const today = todayKey(nowIso);
  const plain: ReminderForm = { anchor: 'at', day: shiftDay(today, 1), time: DEFAULT_REMINDER_TIME, offset: 'd:0' };
  if (!task.due_date) return plain;
  const followsDue: ReminderForm = { ...plain, anchor: 'target', offset: task.due_all_day === false ? 'm:-10' : 'd:0' };
  const trigger = triggerFromForm(followsDue);
  const resolution = trigger.ok ? previewTrigger(trigger.value, task, tasks, zone) : null;
  if (resolution?.state === 'scheduled' && resolution.dueAt > nowIso) return followsDue;
  // Without a workspace time zone an all-day date can't be followed, but its day can still be used.
  const dueDay = localDateOf(task.due_date);
  return dueDay > today ? { ...plain, day: dueDay } : plain;
}

/** One-tap times for a new reminder. */
export function quickTimes(nowIso: string): { label: string; trigger: ReminderTrigger }[] {
  const now = new Date(nowIso);
  const today = todayKey(nowIso);
  const zone = browserZone();
  const hour = new Date(Math.ceil((now.getTime() + 3_600_000) / 60_000) * 60_000);
  const evening = zonedInstant(today, EVENING_TIME, zone);
  const choices: [string, Date | null][] = [
    ['In 1 hour', hour],
    // Pointless once the evening is no further off than "In 1 hour".
    ['This evening', evening !== null && evening > hour ? evening : null],
    ['Tomorrow morning', zonedInstant(shiftDay(today, 1), DEFAULT_REMINDER_TIME, zone)],
  ];
  return choices.flatMap(([label, at]) => {
    const parsed = at === null ? null : parseMinuteInstant(at.toISOString());
    return parsed?.ok ? [{ label, trigger: { kind: 'at' as const, at: parsed.value } }] : [];
  });
}

// ---------- showing reminders ----------

const WAIT_TEXT: Record<ReminderWaitReason, string> = {
  missing_anchor: 'Waiting for that date to be set',
  task_closed: 'Off while the task is done',
  task_missing: 'Its task is gone',
  no_planning_zone: 'Off until the workspace has a time zone',
  unresolvable: "That time can't be worked out",
};

export const momentLabel = (at: MinuteInstant, nowIso: string): string => occurrenceLabel(at, false, new Date(nowIso));

/** One line on when a reminder rings, or why it won't. */
export function resolutionLabel(resolution: ReminderResolution, nowIso: string): string {
  switch (resolution.state) {
    case 'scheduled': {
      const when = momentLabel(resolution.dueAt, nowIso);
      if (resolution.dueAt <= nowIso) return `Was due ${when}`;
      return resolution.snoozed ? `Snoozed until ${when}` : when;
    }
    case 'waiting': return WAIT_TEXT[resolution.reason];
    case 'paused': return 'Paused';
    case 'acknowledged': return 'Dismissed';
    case 'cancelled': return 'Removed';
  }
}

/** What a reminder follows ("10 minutes before the due date"), or null for a set time. */
export function followsLabel(reminder: Reminder): string | null {
  const trigger = parseReminderTriggerText(reminder.trigger_json);
  if (!trigger.ok || trigger.value.kind === 'at') return null;
  const { offset, role } = trigger.value;
  return offset.kind === 'elapsed_minutes' ? offsetLabel(`m:${offset.minutes}`, role) : offsetLabel(`d:${offset.days}`, role);
}

export interface ReminderItem { reminder: Reminder; resolution: ReminderResolution }

/** A task's reminders that are still in play, soonest first, then the ones with no time to ring. */
export function remindersOf(task: Task, reminders: readonly Reminder[], tasks: readonly Task[], zone: Timezone | null): ReminderItem[] {
  const at = ({ resolution }: ReminderItem) => (resolution.state === 'scheduled' ? resolution.dueAt : '9999');
  return reminders
    .filter(r => r.task_id === task.id && (r.status === 'active' || r.status === 'paused'))
    .map(reminder => ({ reminder, resolution: resolveReminder(reminder, tasks, zone) }))
    .sort((a, b) => at(a).localeCompare(at(b)) || a.reminder.created_at.localeCompare(b.reminder.created_at));
}
