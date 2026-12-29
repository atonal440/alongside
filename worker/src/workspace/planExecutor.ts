import { err, ok, type Result } from '@shared/result';
import type { SavedFilter, Tag } from '@shared/types';
import { CommandError } from '../domain/commands';
import type { AppError } from '../domain/errors';
import type { DutyRow, Op, Plan, PreCheck, ProjectRow, ReminderRow, TaskRow } from '../domain/Op';
import {
  RevisionRowSchema,
  StructuralRevisionRowSchema,
  SyncMetadataRowSchema,
  queryExists,
  queryFirst,
} from './db';
import { readEntityVersionSync } from './readers';
import type { SqlDriver } from './sqlDriver';
import {
  ACTION_LOG_TABLE,
  DUTIES_TABLE,
  PROJECTS_TABLE,
  REMINDERS_TABLE_DEF,
  SAVED_FILTERS_TABLE,
  TAGS_TABLE,
  TASKS_TABLE,
  TASK_LINKS_TABLE,
} from './tables';

export type ApplyResult = Result<{ appliedOps: number }, AppError>;

const DUTY_UPDATE_COLUMNS = [
  'title', 'notes', 'kickoff_note', 'task_type', 'project_id', 'status', 'catch_up', 'last_spawned_at',
  'next_occurrence_at', 'updated_at', 'priority', 'estimate_minutes', 'tag_ids',
  // after_done is fixed at creation, like the calendar.
  'steps', 'lead_days', 'overlap', 'remind',
] as const satisfies readonly (keyof Omit<DutyRow, 'id' | 'created_at'>)[];
const REMINDER_UPDATE_COLUMNS = [
  'title', 'notes', 'trigger_json', 'status', 'past_due', 'expires_after_minutes', 'snoozed_until', 'snoozed_fire_at', 'updated_at',
] as const satisfies readonly (keyof Omit<ReminderRow, 'id' | 'created_at'>)[];
const TASK_UPDATE_COLUMNS = [
  'title', 'notes', 'status', 'due_date', 'due_all_day', 'recurrence', 'updated_at', 'defer_until',
  'defer_kind', 'task_type', 'project_id', 'kickoff_note', 'session_log', 'focused_until', 'available_from',
  'deadline', 'parent_id', 'position', 'priority', 'estimate_minutes', 'tag_ids',
] as const satisfies readonly (keyof Omit<TaskRow, 'id' | 'created_at'>)[];
const PROJECT_UPDATE_COLUMNS = ['title', 'status', 'updated_at', 'parent_id', 'position'] as const satisfies readonly (keyof Omit<ProjectRow, 'id' | 'created_at'>)[];
const TAG_UPDATE_COLUMNS = ['title', 'position', 'updated_at'] as const satisfies readonly (keyof Omit<Tag, 'id' | 'created_at'>)[];
const FILTER_UPDATE_COLUMNS = ['title', 'position', 'query_json', 'updated_at'] as const satisfies readonly (keyof Omit<SavedFilter, 'id' | 'created_at'>)[];

/** What a restore replaces, in an order the foreign keys allow. */
const WIPED_TABLES = ['task_links', 'action_log', 'reminders', 'tasks', 'duties', 'projects', 'tags', 'saved_filters', 'user_preferences', 'planning_settings'] as const;

const HIERARCHY_VIOLATION = {
  'task.no_open_children': "EXISTS (SELECT 1 FROM tasks WHERE parent_id=? AND status='pending')",
  'task.unattached': 'EXISTS (SELECT 1 FROM tasks WHERE id=? AND parent_id IS NOT NULL) OR EXISTS (SELECT 1 FROM tasks WHERE parent_id=?)',
} as const;

class AbortPlan extends Error {
  constructor(readonly appError: AppError) {
    super(appError.kind);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled plan variant: ${JSON.stringify(value)}`);
}

function assertTaskDutyIdentity(row: TaskRow): void {
  if ((row.duty_id === null) !== (row.occurrence_at === null)) {
    throw new Error('Duty identity and occurrence must be supplied together.');
  }
}

function runExistingRowCheckSync(
  driver: SqlDriver,
  entity: 'task' | 'project' | 'duty' | 'reminder' | 'tag',
  id: string,
): Result<void, AppError> {
  const table = entity === 'task' ? 'tasks' : entity === 'duty' ? 'duties' : entity === 'reminder' ? 'reminders' : entity === 'tag' ? 'tags' : 'projects';
  const exists = queryExists(driver, `SELECT 1 AS found FROM ${table} WHERE id = ? LIMIT 1`, id);
  return exists ? ok(undefined) : err({ kind: 'not_found', entity, id });
}

function runBlocksAcyclicCheckSync(driver: SqlDriver, from: string, to: string): Result<void, AppError> {
  if (from === to) {
    return err({ kind: 'conflict', message: 'A task cannot block itself.' });
  }
  const hasCycle = queryExists(
    driver,
    `WITH RECURSIVE downstream(id) AS (
       SELECT to_task_id FROM task_links WHERE from_task_id = ? AND link_type = 'blocks'
       UNION
       SELECT task_links.to_task_id FROM task_links
       JOIN downstream ON task_links.from_task_id = downstream.id
       WHERE task_links.link_type = 'blocks'
     )
     SELECT id FROM downstream WHERE id = ? LIMIT 1`,
    to,
    from,
  );
  return hasCycle
    ? err({ kind: 'conflict', message: `Adding a blocks link from ${from} to ${to} would create a cycle.` })
    : ok(undefined);
}

function runPreCheckSync(driver: SqlDriver, check: PreCheck): Result<void, AppError> {
  switch (check.kind) {
    case 'entity.revision': {
      const current = readEntityVersionSync(driver, check.key);
      return (current.version?.revision ?? null) === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Entity revision changed.' });
    }
    case 'workspace.structural_revision': {
      const row = queryFirst(driver, StructuralRevisionRowSchema, 'workspace_versions', 'SELECT structural_revision FROM workspace_versions WHERE id=1');
      return row?.structural_revision === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Workspace structure changed.' });
    }
    case 'task.exists':
      return runExistingRowCheckSync(driver, 'task', check.id);
    case 'project.exists':
      return runExistingRowCheckSync(driver, 'project', check.id);
    case 'duty.exists':
      return runExistingRowCheckSync(driver, 'duty', check.id);
    case 'tag.exists':
      return runExistingRowCheckSync(driver, 'tag', check.id);
    case 'task.no_open_children':
    case 'task.unattached': {
      const binds = check.kind === 'task.unattached' ? [check.id, check.id] : [check.id];
      const violated = queryExists(driver, `SELECT 1 AS violated WHERE ${HIERARCHY_VIOLATION[check.kind]}`, ...binds);
      return !violated
        ? ok(undefined)
        : err({
            kind: 'conflict',
            message: check.kind === 'task.unattached' ? 'The task is part of a hierarchy.' : 'The task has open subtasks.',
          });
    }
    case 'link.blocks_acyclic':
      return runBlocksAcyclicCheckSync(driver, check.from, check.to);
    case 'planning.revision': {
      const row = queryFirst(driver, RevisionRowSchema, 'planning_settings', 'SELECT revision FROM planning_settings WHERE id = 1');
      return (row?.revision ?? null) === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Planning settings revision changed.' });
    }
    case 'preference.revision': {
      if (check.expected === null) {
        const exists = queryExists(driver, 'SELECT 1 AS found FROM user_preferences WHERE key = ?', check.key);
        return !exists ? ok(undefined) : err({ kind: 'conflict', message: 'Preference revision changed.' });
      }
      const row = queryFirst(
        driver,
        RevisionRowSchema,
        'sync_aux_versions:preference',
        `SELECT a.revision FROM user_preferences p JOIN sync_aux_versions a ON a.entity='preference' AND a.entity_key=p.key AND a.deleted_at IS NULL WHERE p.key=?`,
        check.key,
      );
      return row?.revision === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Preference revision changed.' });
    }
    case 'sync.cursor': {
      const row = queryFirst(driver, SyncMetadataRowSchema, 'sync_metadata', 'SELECT epoch, watermark FROM sync_metadata WHERE id=1');
      return row?.epoch === check.epoch && row.watermark === check.sequence
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Workspace changed since the supplied sync cursor.' });
    }
    case 'custom':
      return err({
        kind: 'invariant_violation',
        message: `Custom precheck is not supported by applyPlan: ${check.description}`,
      });
    default:
      return assertNever(check);
  }
}

function executeOpSync(driver: SqlDriver, op: Op): void {
  switch (op.kind) {
    case 'planning.replace':
      driver.run(
        `INSERT INTO planning_settings(id,timezone,buffer_minutes,revision,created_at,updated_at) VALUES(1,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET timezone=excluded.timezone,buffer_minutes=excluded.buffer_minutes,revision=excluded.revision,updated_at=excluded.updated_at`,
        op.settings.timezone,
        op.settings.bufferMinutes,
        op.settings.revision,
        op.now,
        op.now,
      );
      driver.run('DELETE FROM planning_working_hours WHERE settings_id = 1');
      for (const hour of op.settings.workingHours) {
        driver.run(
          'INSERT INTO planning_working_hours(settings_id,weekday,start_time,end_time) VALUES(1,?,?,?)',
          hour.weekday,
          hour.start,
          hour.end,
        );
      }
      return;
    case 'receipt.insert':
      driver.run(
        'INSERT INTO command_receipts(command_id,payload_hash,result_json,created_at) VALUES(?,?,?,?)',
        op.result.commandId,
        op.result.payloadHash,
        JSON.stringify(
          op.stored ? { receiptVersion: 2, tool: op.stored.tool, result: op.result, response: op.stored.response } : op.result,
        ),
        op.result.serverNow,
      );
      return;
    case 'receipt.insert_noop':
      driver.run(
        'INSERT INTO command_receipts(command_id,payload_hash,result_json,created_at) VALUES(?,?,?,?)',
        op.commandId,
        op.payloadHash,
        JSON.stringify({ receiptVersion: 2, tool: op.tool, result: null, response: op.response }),
        op.serverNow,
      );
      return;
    case 'command.audit':
      driver.run(
        'INSERT INTO command_audit(command_id,actor,reason,changes_json,created_at) VALUES(?,?,?,?,?)',
        op.commandId,
        op.actor,
        op.reason,
        JSON.stringify(op.result.changes),
        op.result.serverNow,
      );
      return;
    case 'duty.insert':
      DUTIES_TABLE.insert(driver, op.row);
      return;
    case 'duty.replace': {
      const res = DUTIES_TABLE.replaceById(driver, 'id', op.row, DUTY_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'duty', id: op.row.id });
      return;
    }
    case 'duty.end_if_active': {
      const exists = runExistingRowCheckSync(driver, 'duty', op.id);
      if (!exists.ok) throw new AbortPlan(exists.error);
      driver.run(
        "UPDATE duties SET status = 'ended', next_occurrence_at = NULL, updated_at = ? WHERE id = ? AND status = 'active'",
        op.updatedAt,
        op.id,
      );
      return;
    }
    case 'reminder.insert':
    case 'reminder.restore':
      REMINDERS_TABLE_DEF.insert(driver, op.row);
      return;
    case 'reminder.replace': {
      const res = REMINDERS_TABLE_DEF.replaceById(driver, 'id', op.row, REMINDER_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'reminder', id: op.row.id });
      return;
    }
    case 'duty.update_cursor':
      driver.run(
        `UPDATE duties SET last_spawned_at=?, next_occurrence_at=?, updated_at=?
         WHERE id=? AND status='active' AND (last_spawned_at IS NULL OR last_spawned_at<?)`,
        op.lastSpawnedAt,
        op.nextOccurrenceAt,
        op.updatedAt,
        op.id,
        op.lastSpawnedAt,
      );
      return;
    case 'task.insert':
      assertTaskDutyIdentity(op.row);
      if (op.row.duty_id !== null) {
        const values = TASKS_TABLE.encodeRow(op.row);
        driver.run(
          `INSERT INTO tasks (${TASKS_TABLE.columns.join(',')})
           SELECT ${TASKS_TABLE.columns.map(() => '?').join(',')}
           WHERE EXISTS (SELECT 1 FROM duties WHERE id=? AND status='active'
             AND (last_spawned_at IS NULL OR last_spawned_at<?))
           ON CONFLICT(duty_id,occurrence_at) DO NOTHING`,
          ...values,
          op.row.duty_id,
          op.row.occurrence_at,
        );
        return;
      }
      TASKS_TABLE.insert(driver, op.row);
      return;
    case 'task.insert_step':
      driver.run(
        `INSERT INTO tasks (${TASKS_TABLE.columns.join(',')}) SELECT ${TASKS_TABLE.columns.map(() => '?').join(',')} WHERE EXISTS (SELECT 1 FROM tasks WHERE id=?)`,
        ...TASKS_TABLE.encodeRow(op.row),
        op.row.parent_id,
      );
      return;
    case 'task.replace': {
      assertTaskDutyIdentity(op.row);
      const res = TASKS_TABLE.replaceById(driver, 'id', op.row, TASK_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'task', id: op.row.id });
      return;
    }
    case 'task.complete': {
      const res = driver.run(
        "UPDATE tasks SET status = 'done', defer_kind = 'none', defer_until = NULL, focused_until = NULL, updated_at = ? WHERE id = ?",
        op.completedAt,
        op.id,
      );
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'task', id: op.id });
      return;
    }
    case 'task.delete': {
      const res = driver.run('DELETE FROM tasks WHERE id = ?', op.id);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'task', id: op.id });
      return;
    }
    case 'project.insert':
      PROJECTS_TABLE.insert(driver, op.row);
      return;
    case 'project.replace': {
      const res = PROJECTS_TABLE.replaceById(driver, 'id', op.row, PROJECT_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'project', id: op.row.id });
      return;
    }
    case 'project.delete_empty': {
      const res = driver.run('DELETE FROM projects WHERE id = ?', op.id);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'project', id: op.id });
      return;
    }
    case 'project.delete': {
      const exists = runExistingRowCheckSync(driver, 'project', op.id);
      if (!exists.ok) throw new AbortPlan(exists.error);
      driver.run('UPDATE tasks SET project_id = NULL WHERE project_id = ?', op.id);
      driver.run('DELETE FROM projects WHERE id = ?', op.id);
      return;
    }
    case 'tag.insert':
      TAGS_TABLE.insert(driver, op.row);
      return;
    case 'tag.replace': {
      const res = TAGS_TABLE.replaceById(driver, 'id', op.row, TAG_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'tag', id: op.row.id });
      return;
    }
    case 'tag.delete': {
      const res = driver.run('DELETE FROM tags WHERE id = ?', op.id);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'tag', id: op.id });
      return;
    }
    case 'graph.assert_acyclic': {
      const acyclic = runBlocksAcyclicCheckSync(driver, op.from, op.to);
      if (!acyclic.ok) throw new AbortPlan(acyclic.error);
      return;
    }
    case 'link.insert':
      TASK_LINKS_TABLE.insert(driver, op.row);
      return;
    case 'link.delete':
      driver.run(
        'DELETE FROM task_links WHERE from_task_id = ? AND to_task_id = ? AND link_type = ?',
        op.from,
        op.to,
        op.linkType,
      );
      return;
    case 'pref.upsert':
      driver.run('INSERT OR REPLACE INTO user_preferences (key,value) VALUES (?,?)', op.entry.key, op.entry.value);
      return;
    case 'sync.epoch_advance':
      driver.run('UPDATE sync_metadata SET epoch=epoch+1 WHERE id=1');
      return;
    case 'workspace.wipe':
      // reminder_firings survives: it records what already fired, so restored reminders do not fire again.
      for (const table of WIPED_TABLES) {
        driver.run(`DELETE FROM ${table}`);
      }
      return;
    case 'duty.restore':
      DUTIES_TABLE.insert(driver, op.row);
      return;
    case 'task.restore':
      assertTaskDutyIdentity(op.row);
      TASKS_TABLE.insert(driver, op.row);
      return;
    case 'tag.restore':
      TAGS_TABLE.insert(driver, op.row);
      return;
    case 'filter.replace': {
      const res = SAVED_FILTERS_TABLE.replaceById(driver, 'id', op.row, FILTER_UPDATE_COLUMNS);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'filter', id: op.row.id });
      return;
    }
    case 'filter.delete': {
      const res = driver.run('DELETE FROM saved_filters WHERE id = ?', op.id);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'filter', id: op.id });
      return;
    }
    case 'filter.insert':
    case 'filter.restore':
      SAVED_FILTERS_TABLE.insert(driver, op.row);
      return;
    case 'pref.restore':
      driver.run('INSERT INTO user_preferences (key,value) VALUES (?,?)', op.key, op.value);
      return;
    case 'log.restore':
      ACTION_LOG_TABLE.insert(driver, op.entry);
      return;
    default:
      return assertNever(op);
  }
}

function opStatementCount(op: Op): number {
  switch (op.kind) {
    case 'planning.replace':
      return 2 + op.settings.workingHours.length;
    case 'duty.end_if_active':
      return 2;
    case 'duty.replace':
    case 'task.replace':
    case 'task.complete':
    case 'project.replace':
    case 'reminder.replace':
      return 1;
    case 'project.delete':
      return 3;
    case 'workspace.wipe':
      return WIPED_TABLES.length;
    default:
      return 1;
  }
}

/** Exact statement count for previews and restore reports (uncapped in WorkspaceDO). */
export function countPlanStatements(plan: Plan): number {
  let total = 0;
  for (const assertion of plan.assertions) {
    if (assertion.kind !== 'custom') total += 1;
  }
  for (const op of plan.ops) {
    total += opStatementCount(op);
  }
  return total;
}

export function mapPlanFailure(
  error: AppError,
  options: { fallbackMessage: string; recoveryHint: string },
): CommandError {
  const causeMsg =
    error.kind === 'storage' && error.cause !== undefined
      ? error.cause instanceof Error
        ? error.cause.message
        : String(error.cause)
      : '';
  console.error('workspace applyPlanSync failed', { kind: error.kind, cause: causeMsg || undefined });
  if (
    causeMsg.includes('Revision exhausted') ||
    causeMsg.includes('Sync sequence exhausted') ||
    causeMsg.includes('Sync revision exhausted')
  ) {
    return new CommandError(
      {
        code: 'revision_exhausted',
        path: [],
        message: causeMsg,
        retryable: false,
        recoveryHint: 'Contact the administrator; do not reset any revision.',
      },
      409,
    );
  }
  if (error.kind === 'conflict' || error.kind === 'invalid_transition' || error.kind === 'invariant_violation') {
    return new CommandError(
      {
        code: 'revision_conflict',
        path: [],
        message: error.message,
        retryable: false,
        recoveryHint: 'Read current state and resubmit with a fresh command ID.',
      },
      409,
    );
  }
  return new CommandError(
    {
      code: 'storage_unavailable',
      path: [],
      message: options.fallbackMessage,
      retryable: true,
      recoveryHint: options.recoveryHint,
    },
    503,
  );
}

/** Execute a validated Plan inside one synchronous SQLite transaction. */
export function applyPlanSync(driver: SqlDriver, plan: Plan): ApplyResult {
  try {
    return driver.transactionSync(() => {
      for (const assertion of plan.assertions) {
        const checked = runPreCheckSync(driver, assertion);
        if (!checked.ok) throw new AbortPlan(checked.error);
      }
      if (plan.ops.length === 0) return ok({ appliedOps: 0 });
      for (const op of plan.ops) {
        executeOpSync(driver, op);
      }
      return ok({ appliedOps: plan.ops.length });
    });
  } catch (cause) {
    if (cause instanceof AbortPlan) return err(cause.appError);
    return err({ kind: 'storage', message: 'Failed to apply mutation plan.', cause });
  }
}
