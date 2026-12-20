import * as v from 'valibot';
import type { TaskId, Timezone } from '@shared/parse';
import { resolveReminder, type ReminderResolution } from '@shared/reminders';
import type { Reminder, Task } from '@shared/types';
import { queryRows } from './db';
import { listTasksWithAncestorsSync } from './queryService';
import { readPlanningSettingsSync } from './readers';
import { chunkedIn, type SqlDriver, type SqlValue } from './sqlDriver';
import {
  FiringOutcomeSchema,
  REMINDERS_TABLE_DEF,
  REMINDER_FIRINGS_TABLE_DEF,
  type FiringOutcome,
  type ReminderFiring,
} from './tables';

export type { FiringOutcome, ReminderFiring };

export interface ReminderDispatchSummary { notify: number; inbox_only: number; skipped: number; missed: number; /** Reminder or task rows that failed validation and were left out. */ corrupt: number }

const SNOOZE_MS = 10 * 60 * 1_000;

const FiringKeyRowSchema = v.strictObject({
  reminder_id: v.string(),
  due_at: v.string(),
  outcome: FiringOutcomeSchema,
});

/** Minute-aligned UTC ISO timestamp ten minutes after the later of `now` and `dueAt`. */
export function snoozeUntil(now: Date, dueAt: string): string {
  const base = Math.max(now.getTime(), Date.parse(dueAt));
  const next = Math.ceil((base + SNOOZE_MS) / 60_000) * 60_000;
  return `${new Date(next).toISOString().slice(0, 16)}:00Z`;
}

type Scheduled = Extract<ReminderResolution, { state: 'scheduled' }>;
interface Pending { reminder: Reminder; resolution: Scheduled; task: Task | null; source: Task | null }

function loadFiringsByKey(driver: SqlDriver, reminderIds: readonly string[]): Map<string, FiringOutcome> {
  const map = new Map<string, FiringOutcome>();
  if (reminderIds.length === 0) return map;
  const rows = chunkedIn(reminderIds, (chunk, placeholders) =>
    queryRows(
      driver,
      FiringKeyRowSchema,
      'reminder_firings:keys',
      `SELECT reminder_id, due_at, outcome FROM reminder_firings WHERE reminder_id IN (${placeholders})`,
      ...chunk,
    ),
  );
  for (const row of rows) {
    map.set(`${row.reminder_id}\0${row.due_at}`, row.outcome);
  }
  return map;
}

/**
 * Active reminders whose current firing has no inbox row yet, resolved against the current
 * task dates. Reads only the reminders' own tasks and their ancestors, and batch-loads their
 * existing firings in a single query.
 */
function pendingFirings(driver: SqlDriver, corrupt: { count: number } = { count: 0 }): Pending[] {
  const read = REMINDERS_TABLE_DEF.selectAllReporting(driver, `WHERE status = 'active' ORDER BY id`);
  corrupt.count += read.skipped;
  const reminders = read.rows;
  if (reminders.length === 0) return [];
  const taskIds = reminders.map(reminder => reminder.task_id).filter((id): id is TaskId => id !== null);
  const tasks: Task[] = taskIds.length > 0 ? listTasksWithAncestorsSync(driver, taskIds, n => { corrupt.count += n; }) : [];
  const zone: Timezone | null = readPlanningSettingsSync(driver)?.timezone ?? null;
  const byId = new Map<string, Task>(tasks.map(task => [task.id, task]));
  const firings = loadFiringsByKey(driver, reminders.map(r => r.id));
  const pending: Pending[] = [];
  for (const reminder of reminders) {
    const resolution = resolveReminder(reminder, tasks, zone);
    if (resolution.state !== 'scheduled') continue;
    if (firings.has(`${reminder.id}\0${resolution.dueAt}`)) continue;
    const task = reminder.task_id === null ? null : byId.get(reminder.task_id) ?? null;
    const source = resolution.sourceTaskId === null ? null : byId.get(resolution.sourceTaskId) ?? null;
    pending.push({ reminder, resolution, task, source });
  }
  return pending;
}

export interface UpcomingReminder {
  reminderId: string;
  taskId: string | null;
  title: string;
  body: string | null;
  fireAt: string;
  dueAt: string;
  expiresAt: string;
}

/**
 * Active reminders whose current firing should ring on a device that keeps its own alarms (the
 * Android app), soonest first. That is a firing due within `horizonHours`, and also one already
 * due but not yet expired whose outcome is `notify`.
 */
export function listUpcomingRemindersSync(driver: SqlDriver, now: Date, horizonHours: number, onlyReminderId?: string): UpcomingReminder[] {
  const reminders = onlyReminderId === undefined
    ? REMINDERS_TABLE_DEF.selectAllLenient(driver, `WHERE status = 'active' ORDER BY id`)
    : REMINDERS_TABLE_DEF.selectAllLenient(driver, `WHERE status = 'active' AND id = ?`, onlyReminderId);
  if (reminders.length === 0) return [];
  const taskIds = reminders.map(reminder => reminder.task_id).filter((id): id is TaskId => id !== null);
  const tasks: Task[] = taskIds.length > 0 ? listTasksWithAncestorsSync(driver, taskIds, () => {}) : [];
  const byId = new Map<string, Task>(tasks.map(task => [task.id, task]));
  const zone: Timezone | null = readPlanningSettingsSync(driver)?.timezone ?? null;
  const firings = loadFiringsByKey(driver, reminders.map(r => r.id));
  const from = now.getTime();
  const until = from + horizonHours * 3_600_000;
  const upcoming: UpcomingReminder[] = [];
  for (const reminder of reminders) {
    const resolution = resolveReminder(reminder, tasks, zone);
    if (resolution.state !== 'scheduled') continue;
    const due = Date.parse(resolution.dueAt);
    if (due > until || from >= Date.parse(resolution.expiresAt)) continue;
    const task = reminder.task_id === null ? null : byId.get(reminder.task_id) ?? null;
    if (due <= from) {
      const recorded = firings.get(`${reminder.id}\0${resolution.dueAt}`);
      const source = resolution.sourceTaskId === null ? null : byId.get(resolution.sourceTaskId) ?? null;
      const outcome = recorded ?? firingOutcome({ reminder, resolution, task, source }, from);
      if (outcome !== 'notify') continue;
    }
    const title = reminder.title ?? task?.title ?? 'Reminder';
    const body = reminder.notes ?? (task !== null && task.title !== title ? task.title : null);
    upcoming.push({ reminderId: reminder.id, taskId: reminder.task_id, title, body, fireAt: resolution.fireAt, dueAt: resolution.dueAt, expiresAt: resolution.expiresAt });
  }
  return upcoming.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.reminderId.localeCompare(b.reminderId));
}

/** The earliest moment a firing is due that has not been handled, or null. A past one means now. */
export function nextReminderDueMs(driver: SqlDriver): number | null {
  let next: number | null = null;
  for (const { resolution } of pendingFirings(driver)) {
    const at = Date.parse(resolution.dueAt);
    if (Number.isFinite(at) && (next === null || at < next)) next = at;
  }
  return next;
}

export function firingOutcome(pending: Pending, now: number): FiringOutcome {
  const { reminder, resolution, task, source } = pending;
  const due = Date.parse(resolution.dueAt);
  if (now >= Date.parse(resolution.expiresAt)) return 'missed';
  const armedAt = Math.max(
    Date.parse(reminder.updated_at),
    task === null ? 0 : Date.parse(task.updated_at),
    source === null ? 0 : Date.parse(source.updated_at),
  );
  if (armedAt <= due) return 'notify';
  return reminder.past_due === 'send_now' ? 'notify' : reminder.past_due === 'inbox_only' ? 'inbox_only' : 'skipped';
}

/**
 * Record every firing that is due at `now` in the inbox, once. Idempotent: a firing is keyed by
 * its reminder and due time, so a repeated alarm or cron backstop adds nothing.
 */
export function dispatchDueRemindersSync(driver: SqlDriver, now: Date = new Date()): ReminderDispatchSummary {
  const summary: ReminderDispatchSummary = { notify: 0, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 };
  const at = now.getTime();
  const corrupt = { count: 0 };
  const pendingAll = pendingFirings(driver, corrupt);
  summary.corrupt = corrupt.count;
  const due = pendingAll.filter(pending => Date.parse(pending.resolution.dueAt) <= at);
  if (due.length === 0) return summary;
  const created = now.toISOString();
  driver.transactionSync(() => {
    for (const pending of due) {
      const outcome = firingOutcome(pending, at);
      const title = pending.reminder.title ?? pending.task?.title ?? 'Reminder';
      driver.run(
        `INSERT INTO reminder_firings (reminder_id, task_id, title, fire_at, due_at, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (reminder_id, due_at) DO NOTHING`,
        pending.reminder.id, pending.reminder.task_id, title, pending.resolution.fireAt, pending.resolution.dueAt, outcome, created,
      );
      summary[outcome] += 1;
    }
  });
  return summary;
}

/** Inbox rows, newest due first, optionally one outcome or one reminder. */
export function listReminderFiringsSync(driver: SqlDriver, options: { outcome?: FiringOutcome; reminderId?: string; limit: number; before?: { due_at: string; id: number } }): ReminderFiring[] {
  const where: string[] = [];
  const binds: SqlValue[] = [];
  if (options.outcome !== undefined) { where.push('outcome = ?'); binds.push(options.outcome); }
  if (options.reminderId !== undefined) { where.push('reminder_id = ?'); binds.push(options.reminderId); }
  if (options.before !== undefined) { where.push('(due_at < ? OR (due_at = ? AND id < ?))'); binds.push(options.before.due_at, options.before.due_at, options.before.id); }
  return REMINDER_FIRINGS_TABLE_DEF.selectAll(
    driver,
    `${where.length ? `WHERE ${where.join(' AND ')} ` : ''}ORDER BY due_at DESC, id DESC LIMIT ?`,
    ...binds,
    options.limit,
  );
}
