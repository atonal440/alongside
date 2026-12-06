import type { ActionLog, Duty, Project, Reminder, Task, TaskLink } from '@shared/types';
import { isReady, readinessScore } from '@shared/readiness';
import { parseIsoDateTime, type IsoDateTime } from '@shared/parse';
import type { LegacyDueRow } from '../domain/temporalFoundation';
import { TASK_COLUMNS } from '../storage/entity';
import type { SqlDriver } from './sqlDriver';

const TASK_SELECT = TASK_COLUMNS.join(', ');

const DEFAULT_PREFERENCES: Record<string, string> = {
  sort_by: 'readiness',
  planning_prompt: 'auto',
  kickoff_nudge: 'always',
  session_log: 'ask_at_end',
  interruption_style: 'proactive',
  urgency_visibility: 'hide',
};

export function normalizeTaskRow(raw: Record<string, unknown>): Task {
  if (raw.due_all_day !== null && raw.due_all_day !== 0 && raw.due_all_day !== 1 && typeof raw.due_all_day !== 'boolean') {
    throw new Error('Stored due_all_day marker failed validation.');
  }
  return {
    ...(raw as unknown as Task),
    due_all_day: raw.due_all_day === null ? null : Boolean(raw.due_all_day),
  };
}

function nowIso(): IsoDateTime {
  const parsed = parseIsoDateTime(new Date().toISOString());
  if (!parsed.ok) throw new Error('System clock produced an invalid ISO timestamp.');
  return parsed.value;
}

export function getTaskSync(driver: SqlDriver, id: string): Task | null {
  const row = driver.first(`SELECT ${TASK_SELECT} FROM tasks WHERE id = ? LIMIT 1`, id);
  return row ? normalizeTaskRow(row) : null;
}

export function listTasksSync(driver: SqlDriver, statuses: Task['status'][] = ['pending']): Task[] {
  if (statuses.length === 0) return [];
  const ts = nowIso();
  const placeholders = statuses.map(() => '?').join(',');
  return driver
    .exec(
      `SELECT ${TASK_SELECT} FROM tasks
       WHERE status IN (${placeholders})
         AND (defer_kind = 'none' OR (defer_kind = 'until' AND defer_until <= ?))
       ORDER BY due_date ASC, created_at ASC`,
      ...statuses,
      ts,
    )
    .map(normalizeTaskRow);
}

export function listAllTasksSync(driver: SqlDriver, statuses: Task['status'][] = ['pending', 'done']): Task[] {
  if (statuses.length === 0) return [];
  const placeholders = statuses.map(() => '?').join(',');
  return driver
    .exec(
      `SELECT ${TASK_SELECT} FROM tasks WHERE status IN (${placeholders}) ORDER BY due_date ASC, created_at ASC`,
      ...statuses,
    )
    .map(normalizeTaskRow);
}

/**
 * The given tasks and all their ancestors (pending or done), read by id a level at a time, so
 * the cost follows the tasks asked for rather than the size of the workspace.
 */
export function listTasksWithAncestorsSync(driver: SqlDriver, ids: readonly string[]): Task[] {
  const found = new Map<string, Task>();
  let wanted = [...new Set(ids)];
  while (wanted.length > 0) {
    const placeholders = wanted.map(() => '?').join(',');
    const rows = driver
      .exec(`SELECT ${TASK_SELECT} FROM tasks WHERE id IN (${placeholders}) AND status IN ('pending', 'done')`, ...wanted)
      .map(normalizeTaskRow);
    for (const task of rows) found.set(task.id, task);
    wanted = [...new Set(rows.map(task => task.parent_id).filter((id): id is string => id !== null && !found.has(id)))];
  }
  return [...found.values()];
}

export function listSubtasksSync(driver: SqlDriver, parentId: string): Task[] {
  const rows = driver.exec(`SELECT ${TASK_SELECT} FROM tasks WHERE parent_id = ?`, parentId).map(normalizeTaskRow);
  return rows.sort(
    (a, b) =>
      (a.position ?? Infinity) - (b.position ?? Infinity) ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
}

export function listFocusedTasksSync(driver: SqlDriver): Task[] {
  const ts = nowIso();
  return driver
    .exec(
      `SELECT ${TASK_SELECT} FROM tasks
       WHERE focused_until > ?
         AND status != 'done'
         AND (defer_kind = 'none' OR (defer_kind = 'until' AND defer_until <= ?))
       ORDER BY focused_until ASC`,
      ts,
      ts,
    )
    .map(normalizeTaskRow);
}

export function listAllLinksSync(driver: SqlDriver): TaskLink[] {
  return driver.exec<TaskLink>('SELECT from_task_id, to_task_id, link_type FROM task_links');
}

export function getTaskLinksSync(driver: SqlDriver, taskId: string): TaskLink[] {
  return driver.exec<TaskLink>(
    'SELECT from_task_id, to_task_id, link_type FROM task_links WHERE from_task_id = ? OR to_task_id = ?',
    taskId,
    taskId,
  );
}

export function listReadyTasksSync(driver: SqlDriver, projectId?: string): Task[] {
  const ts = nowIso();
  const tasks = listAllTasksSync(driver);
  const links = listAllLinksSync(driver);
  const scored = tasks
    .filter(task => (!projectId || task.project_id === projectId) && isReady(task, links, tasks, ts))
    .map(task => ({ task, score: readinessScore(task, ts, links, tasks) }));
  return scored
    .sort((a, b) => b.score - a.score || a.task.created_at.localeCompare(b.task.created_at) || a.task.id.localeCompare(b.task.id))
    .map(entry => entry.task);
}

export function getProjectSync(driver: SqlDriver, id: string): Project | null {
  return driver.first<Project>(
    'SELECT id, title, notes, kickoff_note, status, created_at, updated_at FROM projects WHERE id = ? LIMIT 1',
    id,
  );
}

export function listProjectsSync(driver: SqlDriver, status?: Project['status']): Project[] {
  if (status) {
    return driver.exec<Project>(
      'SELECT id, title, notes, kickoff_note, status, created_at, updated_at FROM projects WHERE status = ? ORDER BY created_at ASC',
      status,
    );
  }
  return driver.exec<Project>(
    'SELECT id, title, notes, kickoff_note, status, created_at, updated_at FROM projects ORDER BY created_at ASC',
  );
}

export function listDutiesSync(driver: SqlDriver): Duty[] {
  return driver.exec<Duty>('SELECT * FROM duties ORDER BY created_at DESC, id DESC');
}

/** Reminders, newest first; with a task id, only that task's. */
export function listRemindersSync(driver: SqlDriver, taskId?: string): Reminder[] {
  return taskId === undefined
    ? driver.exec<Reminder>('SELECT * FROM reminders ORDER BY created_at DESC, id DESC')
    : driver.exec<Reminder>('SELECT * FROM reminders WHERE task_id = ? ORDER BY created_at DESC, id DESC', taskId);
}

export function listDutyInstancesSync(driver: SqlDriver, dutyId: string, limit: number): Task[] {
  return driver
    .exec(`SELECT ${TASK_SELECT} FROM tasks WHERE duty_id = ? ORDER BY occurrence_at DESC LIMIT ?`, dutyId, limit)
    .map(normalizeTaskRow);
}

export function getAllPreferencesSync(driver: SqlDriver): Record<string, string> {
  const rows = driver.exec<{ key: string; value: string }>('SELECT key, value FROM user_preferences');
  const prefs: Record<string, string> = { ...DEFAULT_PREFERENCES };
  for (const row of rows) {
    prefs[row.key] = row.value;
  }
  return prefs;
}

export function getActionLogSync(driver: SqlDriver, limit = 50): ActionLog[] {
  return driver.exec<ActionLog>(
    'SELECT id, tool_name, task_id, duty_id, title, detail, created_at FROM action_log ORDER BY id DESC LIMIT ?',
    limit,
  );
}

export function listCommandAuditSync(
  driver: SqlDriver,
  limit = 50,
): { command_id: string; actor: string; reason: string | null; changes_json: string; created_at: string }[] {
  return driver.exec(
    'SELECT command_id, actor, reason, changes_json, created_at FROM command_audit ORDER BY created_at DESC, command_id DESC LIMIT ?',
    limit,
  );
}

export function listLegacyDueDatesSync(
  driver: SqlDriver,
  after: string | undefined,
  limit: number,
): LegacyDueRow[] {
  const rows = driver.exec<{ id: string; due_date: string | null; due_all_day: number | null }>(
    'SELECT id, due_date, due_all_day FROM tasks WHERE due_date IS NOT NULL AND id > ? ORDER BY id LIMIT ?',
    after ?? '',
    limit,
  );
  return rows.map(row => {
    if (row.due_all_day !== null && row.due_all_day !== 0 && row.due_all_day !== 1) {
      throw new Error('Invalid stored due_all_day marker.');
    }
    return { ...row, due_all_day: row.due_all_day === null ? null : row.due_all_day === 1 };
  });
}
