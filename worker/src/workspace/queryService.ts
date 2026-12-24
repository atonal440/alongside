import * as v from 'valibot';
import type { ActionLog, Duty, Project, Reminder, SavedFilter, Tag, Task, TaskLink } from '@shared/types';
import { createReadinessIndex, isReadyIndexed, readinessScoreIndexed } from '@shared/readiness';
import { parseIsoDateTime, type IsoDateTime, type TaskId } from '@shared/parse';
import type { SyncAuditRow } from '@shared/wire/sync';
import { compareTags } from '@shared/tags';
import { queryRows } from './db';
import { chunkedIn, type SqlDriver } from './sqlDriver';
import {
  ACTION_LOG_TABLE,
  COMMAND_AUDIT_TABLE,
  DUTIES_TABLE,
  PREFERENCES_TABLE,
  PROJECTS_TABLE,
  REMINDERS_TABLE_DEF,
  SAVED_FILTERS_TABLE,
  TAGS_TABLE,
  TASKS_TABLE,
  TASK_LINKS_TABLE,
} from './tables';

const DEFAULT_PREFERENCES: Record<string, string> = {
  sort_by: 'readiness',
  planning_prompt: 'auto',
  kickoff_nudge: 'always',
  session_log: 'ask_at_end',
  interruption_style: 'proactive',
  urgency_visibility: 'hide',
};

function nowIso(): IsoDateTime {
  const parsed = parseIsoDateTime(new Date().toISOString());
  if (!parsed.ok) throw new Error('System clock produced an invalid ISO timestamp.');
  return parsed.value;
}

export function getTaskSync(driver: SqlDriver, id: string): Task | null {
  return TASKS_TABLE.selectFirst(driver, 'WHERE id = ? LIMIT 1', id);
}

// Task and link reads stay strict: readiness, ancestor dates and subtask rollups are derived from
// them, and silently dropping a corrupt blocker or parent would give a wrong answer, not an error.
// Other list reads skip (and log) a corrupt row so one bad row cannot take the whole list down.
export function listTasksSync(driver: SqlDriver, statuses: Task['status'][] = ['pending']): Task[] {
  if (statuses.length === 0) return [];
  const ts = nowIso();
  const placeholders = statuses.map(() => '?').join(',');
  return TASKS_TABLE.selectAll(
    driver,
    `WHERE status IN (${placeholders})
       AND (defer_kind = 'none' OR (defer_kind = 'until' AND defer_until <= ?))
     ORDER BY due_date ASC, created_at ASC`,
    ...statuses,
    ts,
  );
}

export function listAllTasksSync(driver: SqlDriver, statuses: Task['status'][] = ['pending', 'done']): Task[] {
  if (statuses.length === 0) return [];
  const placeholders = statuses.map(() => '?').join(',');
  return TASKS_TABLE.selectAll(
    driver,
    `WHERE status IN (${placeholders}) ORDER BY due_date ASC, created_at ASC`,
    ...statuses,
  );
}

/**
 * The given tasks and all their ancestors (pending or done), read by id a level at a time, so
 * the cost follows the tasks asked for rather than the size of the workspace.
 */
export function listTasksWithAncestorsSync(driver: SqlDriver, ids: readonly string[], onSkipped?: (count: number) => void): Task[] {
  const found = new Map<TaskId, Task>();
  let wanted = [...new Set(ids)];
  while (wanted.length > 0) {
    // With onSkipped (the reminder path) a corrupt task is skipped and counted, so one bad row cannot
    // stop every reminder; without it the read stays strict.
    const rows = chunkedIn(wanted, (chunk, placeholders) => {
      const clause = `WHERE id IN (${placeholders}) AND status IN ('pending', 'done')`;
      if (onSkipped === undefined) return TASKS_TABLE.selectAll(driver, clause, ...chunk);
      const read = TASKS_TABLE.selectAllReporting(driver, clause, ...chunk);
      if (read.skipped > 0) onSkipped(read.skipped);
      return read.rows;
    });
    for (const task of rows) found.set(task.id, task);
    wanted = [...new Set(rows.map(task => task.parent_id).filter((id): id is TaskId => id !== null && !found.has(id)))];
  }
  return [...found.values()];
}

export function listSubtasksSync(driver: SqlDriver, parentId: string): Task[] {
  const rows = TASKS_TABLE.selectAll(driver, 'WHERE parent_id = ?', parentId);
  return rows.sort(
    (a, b) =>
      (a.position ?? Infinity) - (b.position ?? Infinity) ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
}

export function listAllLinksSync(driver: SqlDriver): TaskLink[] {
  return TASK_LINKS_TABLE.selectAll(driver);
}

export function getTaskLinksSync(driver: SqlDriver, taskId: string): TaskLink[] {
  return TASK_LINKS_TABLE.selectAll(driver, 'WHERE from_task_id = ? OR to_task_id = ?', taskId, taskId);
}

export function listReadyTasksSync(driver: SqlDriver, projectIds?: ReadonlySet<string>): Task[] {
  const ts = nowIso();
  const tasks = listAllTasksSync(driver);
  const links = listAllLinksSync(driver);
  const index = createReadinessIndex(tasks, links, listProjectsSync(driver));
  const scored = tasks
    .filter(task => (!projectIds || (task.project_id !== null && projectIds.has(task.project_id))) && isReadyIndexed(task, index, ts))
    .map(task => ({ task, score: readinessScoreIndexed(task, ts, index) }));
  return scored
    .sort((a, b) => b.score - a.score || a.task.created_at.localeCompare(b.task.created_at) || a.task.id.localeCompare(b.task.id))
    .map(entry => entry.task);
}

export function getProjectSync(driver: SqlDriver, id: string): Project | null {
  return PROJECTS_TABLE.selectFirst(driver, 'WHERE id = ? LIMIT 1', id);
}

export function listProjectsSync(driver: SqlDriver, status?: Project['status']): Project[] {
  if (status) {
    return PROJECTS_TABLE.selectAllLenient(driver, 'WHERE status = ? ORDER BY created_at ASC', status);
  }
  return PROJECTS_TABLE.selectAllLenient(driver, 'ORDER BY created_at ASC');
}

export function listTagsSync(driver: SqlDriver): Tag[] {
  return TAGS_TABLE.selectAllLenient(driver).sort(compareTags);
}

export function listFiltersSync(driver: SqlDriver): SavedFilter[] {
  return SAVED_FILTERS_TABLE.selectAllLenient(driver);
}

export function listDutiesSync(driver: SqlDriver): Duty[] {
  return DUTIES_TABLE.selectAllLenient(driver, 'ORDER BY created_at DESC, id DESC');
}

/** Reminders, newest first; with a task id, only that task's. */
export function listRemindersSync(driver: SqlDriver, taskId?: string): Reminder[] {
  return taskId === undefined
    ? REMINDERS_TABLE_DEF.selectAllLenient(driver, 'ORDER BY created_at DESC, id DESC')
    : REMINDERS_TABLE_DEF.selectAllLenient(driver, 'WHERE task_id = ? ORDER BY created_at DESC, id DESC', taskId);
}

export function listDutyInstancesSync(driver: SqlDriver, dutyId: string, limit: number): Task[] {
  return TASKS_TABLE.selectAllLenient(driver, 'WHERE duty_id = ? ORDER BY occurrence_at DESC LIMIT ?', dutyId, limit);
}

export function getAllPreferencesSync(driver: SqlDriver): Record<string, string> {
  const rows = PREFERENCES_TABLE.selectAllLenient(driver);
  const prefs: Record<string, string> = { ...DEFAULT_PREFERENCES };
  for (const row of rows) {
    prefs[row.key] = row.value;
  }
  return prefs;
}

export function getActionLogSync(driver: SqlDriver, limit = 50): ActionLog[] {
  return ACTION_LOG_TABLE.selectAllLenient(driver, 'ORDER BY id DESC LIMIT ?', limit);
}

export function listCommandAuditSync(driver: SqlDriver, limit = 50): SyncAuditRow[] {
  return COMMAND_AUDIT_TABLE.selectAllLenient(driver, 'ORDER BY created_at DESC, command_id DESC LIMIT ?', limit);
}

/** Commands recorded after an instant, newest first, at most `limit`. */
export function listCommandAuditSinceSync(driver: SqlDriver, since: string, limit: number): SyncAuditRow[] {
  return COMMAND_AUDIT_TABLE.selectAllLenient(driver, 'WHERE created_at > ? ORDER BY created_at DESC, command_id DESC LIMIT ?', since, limit);
}
