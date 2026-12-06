import type { Timezone } from '@shared/parse';
import { resolveReminder, type ReminderResolution } from '@shared/reminders';
import type { Reminder, Task } from '@shared/types';
import { listAllTasksSync } from './queryService';
import { readPlanningSettingsSync } from './readers';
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
};

export interface ReminderDispatchSummary { notify: number; inbox_only: number; skipped: number; missed: number }

type Scheduled = Extract<ReminderResolution, { state: 'scheduled' }>;
interface Pending { reminder: Reminder; resolution: Scheduled; task: Task | null; source: Task | null }

/**
 * Active reminders whose current firing has no inbox row yet, resolved against the current
 * task dates. Tasks are read only when some reminder belongs to one.
 */
function pendingFirings(driver: SqlDriver): Pending[] {
  const reminders = driver.exec<Reminder>(
    `SELECT r.* FROM reminders r WHERE r.status = 'active' ORDER BY r.id`,
  );
  if (reminders.length === 0) return [];
  const tasks: Task[] = reminders.some(reminder => reminder.task_id !== null) ? listAllTasksSync(driver, ['pending', 'done']) : [];
  const zone: Timezone | null = readPlanningSettingsSync(driver)?.timezone ?? null;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const fired = new Set(driver.exec<{ reminder_id: string; due_at: string }>('SELECT reminder_id, due_at FROM reminder_firings')
    .map(row => `${row.reminder_id}\u0000${row.due_at}`));
  const pending: Pending[] = [];
  for (const reminder of reminders) {
    const resolution = resolveReminder(reminder, tasks, zone);
    if (resolution.state !== 'scheduled' || fired.has(`${reminder.id}\u0000${resolution.dueAt}`)) continue;
    const task = reminder.task_id === null ? null : byId.get(reminder.task_id) ?? null;
    const source = resolution.sourceTaskId === null ? null : byId.get(resolution.sourceTaskId) ?? null;
    pending.push({ reminder, resolution, task, source });
  }
  return pending;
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
 * when the write that produced this due time (the reminder's own last change, or a change to
 * the task whose date anchors it) came after the time itself; then the reminder's past_due
 * policy decides. Otherwise it notifies.
 */
export function firingOutcome(pending: Pending, now: number): FiringOutcome {
  const { reminder, resolution, source } = pending;
  const due = Date.parse(resolution.dueAt);
  if (now >= Date.parse(resolution.expiresAt)) return 'missed';
  const armedAt = Math.max(Date.parse(reminder.updated_at), source === null ? 0 : Date.parse(source.updated_at));
  if (armedAt <= due) return 'notify';
  return reminder.past_due === 'send_now' ? 'notify' : reminder.past_due === 'inbox_only' ? 'inbox_only' : 'skipped';
}

/**
 * Record every firing that is due at `now` in the inbox, once. Idempotent: a firing is keyed by
 * its reminder and due time, so a repeated alarm or a cron backstop run adds nothing. Stage 3
 * sends a push for each `notify` row.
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
  const binds: unknown[] = [];
  if (options.outcome !== undefined) { where.push('outcome = ?'); binds.push(options.outcome); }
  if (options.reminderId !== undefined) { where.push('reminder_id = ?'); binds.push(options.reminderId); }
  if (options.before !== undefined) { where.push('(due_at < ? OR (due_at = ? AND id < ?))'); binds.push(options.before.due_at, options.before.due_at, options.before.id); }
  return driver.exec<ReminderFiring>(
    `SELECT * FROM reminder_firings ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY due_at DESC, id DESC LIMIT ?`,
    ...binds, options.limit,
  );
}
