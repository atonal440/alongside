import { err, ok, type Result } from '@shared/result';
import { CommandError } from '../domain/commands';
import type { AppError } from '../domain/errors';
import type { DutyRowPatch, Op, Plan, PreCheck, ProjectRowPatch, ReminderRowPatch, TaskRow, TaskRowPatch } from '../domain/Op';
import { DUTY_COLUMNS, PROJECT_COLUMNS, REMINDER_COLUMNS, TASK_COLUMNS } from './migrations';
import { readEntityVersionSync } from './readers';
import type { SqlDriver } from './sqlDriver';

export type ApplyResult = Result<{ appliedOps: number }, AppError>;

const DUTY_UPDATE_COLUMNS = [
  'title', 'notes', 'kickoff_note', 'task_type', 'project_id', 'status', 'catch_up', 'last_spawned_at',
  'next_occurrence_at', 'updated_at',
] as const satisfies readonly (keyof DutyRowPatch)[];
const REMINDER_UPDATE_COLUMNS = [
  'title', 'notes', 'trigger_json', 'status', 'past_due', 'expires_after_minutes', 'snoozed_until', 'snoozed_fire_at', 'updated_at',
] as const satisfies readonly (keyof ReminderRowPatch)[];
const LOG_RESTORE_COLUMNS = ['id', 'tool_name', 'task_id', 'duty_id', 'title', 'detail', 'created_at'] as const;
const TASK_UPDATE_COLUMNS = [
  'title', 'notes', 'status', 'due_date', 'due_all_day', 'recurrence', 'updated_at', 'defer_until',
  'defer_kind', 'task_type', 'project_id', 'kickoff_note', 'session_log', 'focused_until', 'available_from',
  'deadline', 'parent_id', 'position',
] as const satisfies readonly (keyof TaskRowPatch)[];
const PROJECT_UPDATE_COLUMNS = ['title', 'notes', 'kickoff_note', 'status', 'updated_at'] as const satisfies readonly (keyof ProjectRowPatch)[];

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
  entity: 'task' | 'project' | 'duty' | 'reminder',
  id: string,
): Result<void, AppError> {
  const table = entity === 'task' ? 'tasks' : entity === 'duty' ? 'duties' : entity === 'reminder' ? 'reminders' : 'projects';
  const row = driver.first<{ id: string }>(`SELECT id FROM ${table} WHERE id = ? LIMIT 1`, id);
  return row ? ok(undefined) : err({ kind: 'not_found', entity, id });
}

function runBlocksAcyclicCheckSync(driver: SqlDriver, from: string, to: string): Result<void, AppError> {
  if (from === to) {
    return err({ kind: 'conflict', message: 'A task cannot block itself.' });
  }
  const cycle = driver.first<{ id: string }>(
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
  return cycle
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
      const row = driver.first<{ structural_revision: number }>('SELECT structural_revision FROM workspace_versions WHERE id=1');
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
    case 'task.no_open_children':
    case 'task.unattached': {
      const binds = check.kind === 'task.unattached' ? [check.id, check.id] : [check.id];
      const violated = driver.first(`SELECT 1 AS violated WHERE ${HIERARCHY_VIOLATION[check.kind]}`, ...binds);
      return violated === null
        ? ok(undefined)
        : err({
            kind: 'conflict',
            message: check.kind === 'task.unattached' ? 'The task is part of a hierarchy.' : 'The task has open subtasks.',
          });
    }
    case 'link.blocks_acyclic':
      return runBlocksAcyclicCheckSync(driver, check.from, check.to);
    case 'planning.revision': {
      const row = driver.first<{ revision: number }>('SELECT revision FROM planning_settings WHERE id = 1');
      return (row?.revision ?? null) === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Planning settings revision changed.' });
    }
    case 'preference.revision': {
      if (check.expected === null) {
        const existing = driver.first('SELECT 1 FROM user_preferences WHERE key = ?', check.key);
        return existing === null ? ok(undefined) : err({ kind: 'conflict', message: 'Preference revision changed.' });
      }
      const row = driver.first<{ revision: number }>(
        `SELECT a.revision FROM user_preferences p JOIN sync_aux_versions a ON a.entity='preference' AND a.entity_key=p.key AND a.deleted_at IS NULL WHERE p.key=?`,
        check.key,
      );
      return row?.revision === check.expected
        ? ok(undefined)
        : err({ kind: 'conflict', message: 'Preference revision changed.' });
    }
    case 'sync.cursor': {
      const row = driver.first<{ epoch: number; watermark: number }>('SELECT epoch, watermark FROM sync_metadata WHERE id=1');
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

function runInsert<Row extends object>(
  driver: SqlDriver,
  table: string,
  columns: readonly (keyof Row & string)[],
  row: Row,
): void {
  const placeholders = columns.map(() => '?').join(',');
  const values = columns.map(column => row[column]);
  driver.run(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders})`, ...values);
}

function runUpdate<Patch extends object>(
  driver: SqlDriver,
  table: string,
  idColumn: string,
  id: string,
  allowedColumns: readonly (keyof Patch & string)[],
  patch: Patch,
  entity: 'task' | 'project' | 'reminder',
): void {
  const columns = allowedColumns.filter(
    column => Object.prototype.hasOwnProperty.call(patch, column) && patch[column] !== undefined,
  );
  if (columns.length === 0) return;
  const setClause = columns.map(column => `${column} = ?`).join(', ');
  const values = columns.map(column => patch[column]);
  const res = driver.run(`UPDATE ${table} SET ${setClause} WHERE ${idColumn} = ?`, ...values, id);
  if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity, id });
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
      runInsert(driver, 'duties', DUTY_COLUMNS, op.row);
      return;
    case 'duty.update': {
      const columns = DUTY_UPDATE_COLUMNS.filter(
        column => Object.prototype.hasOwnProperty.call(op.patch, column) && op.patch[column] !== undefined,
      );
      if (columns.length === 0) return;
      if (op.ifStatus) {
        const exists = runExistingRowCheckSync(driver, 'duty', op.id);
        if (!exists.ok) throw new AbortPlan(exists.error);
        driver.run(
          `UPDATE duties SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ? AND status = ?`,
          ...columns.map(column => op.patch[column]),
          op.id,
          op.ifStatus,
        );
      } else {
        const res = driver.run(
          `UPDATE duties SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ?`,
          ...columns.map(column => op.patch[column]),
          op.id,
        );
        if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'duty', id: op.id });
      }
      return;
    }
    case 'reminder.insert':
    case 'reminder.restore':
      runInsert(driver, 'reminders', REMINDER_COLUMNS, op.row);
      return;
    case 'reminder.update':
      runUpdate(driver, 'reminders', 'id', op.id, REMINDER_UPDATE_COLUMNS, op.patch, 'reminder');
      return;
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
        const values = TASK_COLUMNS.map(column => op.row[column]);
        driver.run(
          `INSERT INTO tasks (${TASK_COLUMNS.join(',')})
           SELECT ${TASK_COLUMNS.map(() => '?').join(',')}
           WHERE EXISTS (SELECT 1 FROM duties WHERE id=? AND status='active'
             AND (last_spawned_at IS NULL OR last_spawned_at<?))
           ON CONFLICT(duty_id,occurrence_at) DO NOTHING`,
          ...values,
          op.row.duty_id,
          op.row.occurrence_at,
        );
        return;
      }
      runInsert(driver, 'tasks', TASK_COLUMNS, op.row);
      return;
    case 'task.update':
      runUpdate(driver, 'tasks', 'id', op.id, TASK_UPDATE_COLUMNS, op.patch, 'task');
      return;
    case 'task.delete': {
      const res = driver.run('DELETE FROM tasks WHERE id = ?', op.id);
      if (res.rowsWritten === 0) throw new AbortPlan({ kind: 'not_found', entity: 'task', id: op.id });
      return;
    }
    case 'project.insert':
      runInsert(driver, 'projects', PROJECT_COLUMNS, op.row);
      return;
    case 'project.update':
      runUpdate(driver, 'projects', 'id', op.id, PROJECT_UPDATE_COLUMNS, op.patch, 'project');
      return;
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
    case 'graph.assert_acyclic': {
      const acyclic = runBlocksAcyclicCheckSync(driver, op.from, op.to);
      if (!acyclic.ok) throw new AbortPlan(acyclic.error);
      return;
    }
    case 'link.insert':
      driver.run(
        'INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES(?,?,?)',
        op.row.from_task_id,
        op.row.to_task_id,
        op.row.link_type,
      );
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
      for (const table of ['task_links', 'action_log', 'reminders', 'tasks', 'duties', 'projects', 'user_preferences', 'planning_settings']) {
        driver.run(`DELETE FROM ${table}`);
      }
      return;
    case 'duty.restore':
      runInsert(driver, 'duties', DUTY_COLUMNS, op.row);
      return;
    case 'task.restore':
      assertTaskDutyIdentity(op.row);
      runInsert(driver, 'tasks', TASK_COLUMNS, op.row);
      return;
    case 'pref.restore':
      driver.run('INSERT INTO user_preferences (key,value) VALUES (?,?)', op.key, op.value);
      return;
    case 'log.restore':
      runInsert(driver, 'action_log', LOG_RESTORE_COLUMNS, op.entry);
      return;
    default:
      return assertNever(op);
  }
}

function opStatementCount(op: Op): number {
  switch (op.kind) {
    case 'planning.replace':
      return 2 + op.settings.workingHours.length;
    case 'duty.update':
      return DUTY_UPDATE_COLUMNS.some(c => Object.prototype.hasOwnProperty.call(op.patch, c) && op.patch[c] !== undefined)
        ? (op.ifStatus ? 2 : 1)
        : 0;
    case 'task.update':
      return TASK_UPDATE_COLUMNS.some(c => Object.prototype.hasOwnProperty.call(op.patch, c) && op.patch[c] !== undefined) ? 1 : 0;
    case 'project.update':
      return PROJECT_UPDATE_COLUMNS.some(c => Object.prototype.hasOwnProperty.call(op.patch, c) && op.patch[c] !== undefined) ? 1 : 0;
    case 'reminder.update':
      return REMINDER_UPDATE_COLUMNS.some(c => Object.prototype.hasOwnProperty.call(op.patch, c) && op.patch[c] !== undefined) ? 1 : 0;
    case 'project.delete':
      return 3;
    case 'workspace.wipe':
      return 8;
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
