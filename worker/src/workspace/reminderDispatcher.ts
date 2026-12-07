import type { Timezone } from '@shared/parse';
import { resolveReminder, type ReminderResolution } from '@shared/reminders';
import type { Reminder, Task } from '@shared/types';
import { listTasksWithAncestorsSync } from './queryService';
import { readPlanningSettingsSync } from './readers';
import { enqueuePushDeliveriesSync } from './pushDelivery';
import type { SqlDriver } from './sqlDriver';

export type FiringOutcome = 'notify' | 'inbox_only' | 'skipped' | 'missed';

export type ReminderFiring = {
  id: number;
  reminder_id: string;
  task_id: string | null;
  title: string;
  fire_at: string;
  due_at: string;
  outcome: FiringOutcome;
  created_at: string;
  /** Web Push to each enrolled browser, for a `notify` firing. */
  push?: { status: string; subscription_id: string; attempts: number }[];
};

export interface ReminderDispatchSummary { notify: number; inbox_only: number; skipped: number; missed: number }

type Scheduled = Extract<ReminderResolution, { state: 'scheduled' }>;
interface Pending { reminder: Reminder; resolution: Scheduled; task: Task | null; source: Task | null }

/**
 * Active reminders whose current firing has no inbox row yet, resolved against the current
 * task dates. Reads only the reminders' own tasks and their ancestors, and checks each firing
 * by its key, so the cost follows the number of active reminders, not the workspace's history.
 */
function pendingFirings(driver: SqlDriver): Pending[] {
  const reminders = driver.exec<Reminder>(
    `SELECT r.* FROM reminders r WHERE r.status = 'active' ORDER BY r.id`,
  );
  if (reminders.length === 0) return [];
  const taskIds = reminders.map(reminder => reminder.task_id).filter((id): id is string => id !== null);
  const tasks: Task[] = taskIds.length > 0 ? listTasksWithAncestorsSync(driver, taskIds) : [];
  const zone: Timezone | null = readPlanningSettingsSync(driver)?.timezone ?? null;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const pending: Pending[] = [];
  for (const reminder of reminders) {
    const resolution = resolveReminder(reminder, tasks, zone);
    if (resolution.state !== 'scheduled') continue;
    const handled = driver.first<{ found: number }>(
      'SELECT 1 AS found FROM reminder_firings WHERE reminder_id = ? AND due_at = ? LIMIT 1', reminder.id, resolution.dueAt,
    );
    if (handled) continue;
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
 * Android app, docs/worker/reminders.md, stage 4), soonest first. That is a firing due within
 * `horizonHours`, and also one already due but not yet expired whose outcome is (or, before the
 * dispatcher reaches it, will be) `notify`, so a late alarm or a reboot past the due time still
 * rings. A firing that was skipped, sent to the inbox only or missed is left out.
 */
export function listUpcomingRemindersSync(driver: SqlDriver, now: Date, horizonHours: number, onlyReminderId?: string): UpcomingReminder[] {
  const reminders = onlyReminderId === undefined
    ? driver.exec<Reminder>(`SELECT r.* FROM reminders r WHERE r.status = 'active' ORDER BY r.id`)
    : driver.exec<Reminder>(`SELECT r.* FROM reminders r WHERE r.status = 'active' AND r.id = ?`, onlyReminderId);
  if (reminders.length === 0) return [];
  const taskIds = reminders.map(reminder => reminder.task_id).filter((id): id is string => id !== null);
  const tasks: Task[] = taskIds.length > 0 ? listTasksWithAncestorsSync(driver, taskIds) : [];
  const byId = new Map(tasks.map(task => [task.id, task]));
  const zone: Timezone | null = readPlanningSettingsSync(driver)?.timezone ?? null;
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
      const recorded = driver.first<{ outcome: FiringOutcome }>(
        'SELECT outcome FROM reminder_firings WHERE reminder_id = ? AND due_at = ? LIMIT 1', reminder.id, resolution.dueAt,
      );
      const source = resolution.sourceTaskId === null ? null : byId.get(resolution.sourceTaskId) ?? null;
      const outcome = recorded?.outcome ?? firingOutcome({ reminder, resolution, task, source }, from);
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

/**
 * What happens to a firing that is due now. Past its expiry it is missed. It was "armed late"
 * when the write that produced this due time (the reminder's own last change, a change to its
 * task such as reopening it, or a change to the task whose date anchors it) came after the time
 * itself; then the reminder's past_due policy decides. Otherwise it notifies.
 */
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
 * its reminder and due time, so a repeated alarm or a cron backstop run adds nothing. A `notify`
 * row is queued for Web Push to every enrolled browser (pushDelivery.ts).
 */
export function dispatchDueRemindersSync(driver: SqlDriver, now: Date = new Date()): ReminderDispatchSummary {
  const summary: ReminderDispatchSummary = { notify: 0, inbox_only: 0, skipped: 0, missed: 0 };
  const at = now.getTime();
  const due = pendingFirings(driver).filter(pending => Date.parse(pending.resolution.dueAt) <= at);
  if (due.length === 0) return summary;
  const created = now.toISOString();
  driver.transactionSync(() => {
    for (const pending of due) {
      const outcome = firingOutcome(pending, at);
      const title = pending.reminder.title ?? pending.task?.title ?? 'Reminder';
      const inserted = driver.first<{ id: number }>(
        `INSERT INTO reminder_firings (reminder_id, task_id, title, fire_at, due_at, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (reminder_id, due_at) DO NOTHING RETURNING id`,
        pending.reminder.id, pending.reminder.task_id, title, pending.resolution.fireAt, pending.resolution.dueAt, outcome, created,
      );
      // Each enrolled browser gets the push; the alarm sends it right after this transaction.
      if (inserted !== null && outcome === 'notify') enqueuePushDeliveriesSync(driver, inserted.id, pending.resolution.expiresAt, created);
      summary[outcome] += 1;
    }
  });
  return summary;
}

/** Inbox rows, newest due first, optionally one outcome or one reminder. */
export function listReminderFiringsSync(driver: SqlDriver, options: { outcome?: FiringOutcome; reminderId?: string; limit: number; before?: { due_at: string; id: number } }): ReminderFiring[] {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (options.outcome !== undefined) { where.push('outcome = ?'); binds.push(options.outcome); }
  if (options.reminderId !== undefined) { where.push('reminder_id = ?'); binds.push(options.reminderId); }
  if (options.before !== undefined) { where.push('(due_at < ? OR (due_at = ? AND id < ?))'); binds.push(options.before.due_at, options.before.due_at, options.before.id); }
  return driver.exec<ReminderFiring>(
    `SELECT * FROM reminder_firings ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY due_at DESC, id DESC LIMIT ?`,
    ...binds, options.limit,
  );
}
