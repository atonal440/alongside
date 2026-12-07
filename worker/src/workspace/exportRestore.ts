import { parseEventInstant } from '@shared/parse';
import type { WorkspaceSnapshot } from '@shared/wire/sync';
import type { WorkspaceExport } from '@shared/wire/workspaceExport';
import {
  parseWorkspaceRestoreResult,
  restoreCounts,
  type RestoreCounts,
  type WorkspaceRestoreInput,
  type WorkspaceRestoreResult,
} from '@shared/wire/workspaceRestore';
import { DomainOperationError } from '../db';
import { canonicalJson, CommandError } from '../domain/commands';
import type { AppError } from '../domain/errors';
import { invalidInput } from '../domain/temporalFoundation';
import { workspaceExport } from '../domain/workspaceExport';
import { planWorkspaceRestore } from '../domain/workspaceRestore';
import {
  WORKSPACE_TABLES,
  WORKSPACE_TABLES_REVERSE,
  WORKSPACE_TRIGGER_NAMES,
  WORKSPACE_TRIGGER_STATEMENTS,
  type WorkspaceTableName,
} from './migrations';
import { applyPlanSync, countPlanStatements, mapPlanFailure } from './planExecutor';
import type { SqlDriver } from './sqlDriver';
import { readSyncCursorSync, readWorkspaceSnapshotSync } from './syncStore';

export const WORKSPACE_TABLE_COLUMNS: Record<WorkspaceTableName, readonly string[]> = {
  projects: ['id', 'title', 'notes', 'kickoff_note', 'status', 'created_at', 'updated_at'],
  duties: [
    'id', 'title', 'notes', 'kickoff_note', 'task_type', 'project_id', 'rrule', 'dtstart', 'timezone',
    'status', 'catch_up', 'last_spawned_at', 'next_occurrence_at', 'created_at', 'updated_at',
  ],
  tasks: [
    'id', 'title', 'notes', 'status', 'due_date', 'due_all_day', 'recurrence', 'created_at', 'updated_at',
    'defer_until', 'defer_kind', 'task_type', 'project_id', 'kickoff_note', 'session_log', 'focused_until',
    'duty_id', 'occurrence_at', 'available_from', 'deadline', 'parent_id', 'position',
  ],
  task_links: ['from_task_id', 'to_task_id', 'link_type'],
  reminders: [
    'id', 'title', 'notes', 'task_id', 'trigger_json', 'status', 'past_due', 'expires_after_minutes',
    'snoozed_until', 'snoozed_fire_at', 'created_at', 'updated_at',
  ],
  reminder_firings: ['id', 'reminder_id', 'task_id', 'title', 'fire_at', 'due_at', 'outcome', 'created_at'],
  push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'label', 'api_base', 'created_at', 'updated_at', 'last_success_at', 'disabled_at', 'disabled_reason'],
  push_deliveries: ['firing_id', 'subscription_id', 'status', 'attempts', 'next_attempt_at', 'expires_at', 'last_status', 'last_error', 'updated_at'],
  user_preferences: ['key', 'value'],
  action_log: ['id', 'tool_name', 'task_id', 'duty_id', 'title', 'detail', 'created_at'],
  planning_settings: ['id', 'timezone', 'buffer_minutes', 'revision', 'created_at', 'updated_at'],
  planning_working_hours: ['settings_id', 'weekday', 'start_time', 'end_time'],
  command_receipts: ['command_id', 'payload_hash', 'result_json', 'created_at'],
  command_audit: ['command_id', 'actor', 'reason', 'changes_json', 'created_at'],
  change_feed: ['seq', 'command_id', 'entity', 'entity_id', 'revision', 'operation', 'payload_json', 'created_at'],
  workspace_versions: ['id', 'structural_revision'],
  entity_versions: ['entity', 'entity_key', 'revision', 'deleted_at'],
  sync_metadata: ['id', 'epoch', 'watermark', 'retention_floor'],
  sync_aux_versions: ['entity', 'entity_key', 'revision', 'deleted_at'],
  sync_feed: ['seq', 'epoch', 'entity', 'entity_key', 'revision', 'operation', 'row_json', 'deleted_at', 'recorded_at'],
};

const SEQUENCE_TABLES = ['action_log', 'change_feed', 'sync_feed'] as const;
export type WorkspaceSequenceTable = (typeof SEQUENCE_TABLES)[number];

export interface RawWorkspaceDump {
  tables: Record<WorkspaceTableName, Record<string, unknown>[]>;
  sequences: Partial<Record<WorkspaceSequenceTable, number>>;
}

export interface MigrationVerification {
  tableCounts: Record<WorkspaceTableName, number>;
  snapshotChecksum: string;
  cursor: { epoch: number; sequence: number; retentionFloor: number };
  sequences: Record<WorkspaceSequenceTable, number>;
}

function readRestoreBaselineSync(driver: SqlDriver): {
  cursor: { epoch: number; sequence: number };
  planningRevision: number;
  counts: RestoreCounts;
} {
  const row = driver.first<Record<string, number>>(
    `SELECT m.epoch, m.watermark, (SELECT COALESCE(MAX(revision),0) FROM planning_settings) AS planning_revision,
     (SELECT COUNT(*) FROM tasks) AS tasks, (SELECT COUNT(*) FROM projects) AS projects, (SELECT COUNT(*) FROM task_links) AS links,
     (SELECT COUNT(*) FROM duties) AS duties, (SELECT COUNT(*) FROM reminders) AS reminders, (SELECT COUNT(*) FROM user_preferences) AS preferences,
     (SELECT COUNT(*) FROM planning_settings) AS planning_settings, (SELECT COUNT(*) FROM action_log) AS action_log
     FROM sync_metadata m WHERE m.id=1`,
  );
  if (!row) throw new Error('Sync metadata is missing.');
  return {
    cursor: { epoch: row.epoch!, sequence: row.watermark! },
    planningRevision: row.planning_revision!,
    counts: {
      tasks: row.tasks!,
      projects: row.projects!,
      links: row.links!,
      duties: row.duties!,
      reminders: row.reminders!,
      preferences: row.preferences!,
      planning_settings: row.planning_settings! as 0 | 1,
      action_log: row.action_log!,
    },
  };
}

function restoreCursorConflict(current: { epoch: number; sequence: number }): CommandError {
  return new CommandError(
    {
      code: 'restore_cursor_conflict',
      path: ['expectedCursor'],
      retryable: false,
      message: `The workspace changed after the supplied cursor; it is now at epoch ${current.epoch}, sequence ${current.sequence}. This request wrote nothing, but if you are retrying an apply, your earlier restore may already have committed.`,
      recoveryHint:
        'Read a current snapshot. An epoch above your expectedCursor.epoch means a restore committed, possibly yours; otherwise export again, review the new state, and rerun preflight with the current cursor before applying.',
    },
    409,
  );
}

export function exportWorkspaceSync(driver: SqlDriver, exportedAt = new Date().toISOString()): WorkspaceExport {
  return workspaceExport(readWorkspaceSnapshotSync(driver), exportedAt);
}

/** Uncapped atomic v2 workspace restore inside one synchronous SQLite transaction. */
export function restoreWorkspaceSync(driver: SqlDriver, input: WorkspaceRestoreInput): WorkspaceRestoreResult {
  return driver.transactionSync(() => {
    const baseline = readRestoreBaselineSync(driver);
    if (
      baseline.cursor.epoch !== input.expectedCursor.epoch ||
      baseline.cursor.sequence !== input.expectedCursor.sequence
    ) {
      throw restoreCursorConflict(baseline.cursor);
    }
    const clock = parseEventInstant(new Date().toISOString());
    if (!clock.ok) throw new Error('Invalid server clock.');
    const plan = planWorkspaceRestore(input, baseline.planningRevision, clock.value);
    if (!plan.ok) {
      if (plan.error.kind === 'validation') throw new CommandError(invalidInput(plan.error.errors), 400);
      throw new DomainOperationError(plan.error);
    }
    const requiredStatements = countPlanStatements(plan.value);
    const base = {
      contractVersion: 2 as const,
      mode: input.mode,
      previousCursor: baseline.cursor,
      replaces: baseline.counts,
      restores: restoreCounts(input.document),
      notRestored: { command_audit: input.document.command_audit.length },
      requiredStatements,
      limit: null,
      nextEpoch: baseline.cursor.epoch + 1,
    };
    let resultingCursor = null;
    if (input.mode === 'apply') {
      const applied = applyPlanSync(driver, plan.value);
      if (!applied.ok) {
        if (applied.error.kind === 'conflict') throw restoreCursorConflict(readRestoreBaselineSync(driver).cursor);
        throw mapPlanFailure(applied.error, {
          fallbackMessage: 'The restore could not be committed. Nothing was changed.',
          recoveryHint: 'Run preflight again with the current cursor, then retry apply.',
        });
      }
      resultingCursor = { epoch: baseline.cursor.epoch + 1, sequence: baseline.cursor.sequence };
    }
    const result = parseWorkspaceRestoreResult({ ...base, applied: input.mode === 'apply', resultingCursor });
    if (!result.ok) throw new Error('Restore result failed validation.');
    return result.value;
  });
}

export function readTableCountsSync(driver: SqlDriver): Record<WorkspaceTableName, number> {
  const counts = {} as Record<WorkspaceTableName, number>;
  for (const table of WORKSPACE_TABLES) {
    const row = driver.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = row?.n ?? 0;
  }
  return counts;
}

export async function workspaceSnapshotChecksum(snapshot: WorkspaceSnapshot): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(snapshot));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function readSequenceMapSync(driver: SqlDriver): Record<WorkspaceSequenceTable, number> {
  const sequences: Record<WorkspaceSequenceTable, number> = {
    action_log: 0,
    change_feed: 0,
    sync_feed: 0,
  };
  const hasSeq =
    driver.first("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'") !== null;
  if (!hasSeq) return sequences;
  const rows = driver.exec<{ name: WorkspaceSequenceTable; seq: number }>(
    "SELECT name, seq FROM sqlite_sequence WHERE name IN ('action_log', 'change_feed', 'sync_feed')",
  );
  for (const row of rows) {
    if (row.name in sequences) {
      sequences[row.name] = typeof row.seq === 'number' && Number.isSafeInteger(row.seq) ? row.seq : 0;
    }
  }
  return sequences;
}

export async function getMigrationVerificationSync(driver: SqlDriver): Promise<MigrationVerification> {
  const snapshot = readWorkspaceSnapshotSync(driver);
  const tableCounts = readTableCountsSync(driver);
  const cursor = readSyncCursorSync(driver);
  const sequences = readSequenceMapSync(driver);
  const snapshotChecksum = await workspaceSnapshotChecksum(snapshot);
  return { tableCounts, snapshotChecksum, cursor, sequences };
}

/**
 * Option B raw D1 table copy inside a single synchronous transaction:
 * drops version/sync triggers so exact row revisions, tombstones, receipts,
 * audit rows, and cursors copy verbatim, verifies FK integrity via
 * `PRAGMA foreign_key_check`, syncs `sqlite_sequence`, and restores triggers.
 */
export function importRawD1DumpSync(
  driver: SqlDriver,
  dump: RawWorkspaceDump,
): { snapshot: WorkspaceSnapshot; tableCounts: Record<WorkspaceTableName, number>; cursor: WorkspaceSnapshot['cursor'] } {
  return driver.transactionSync(() => {
    for (const name of WORKSPACE_TRIGGER_NAMES) {
      driver.run(`DROP TRIGGER IF EXISTS ${name}`);
    }
    for (const table of WORKSPACE_TABLES_REVERSE) {
      driver.run(`DELETE FROM ${table}`);
    }
    for (const table of WORKSPACE_TABLES) {
      const rows = dump.tables[table] ?? [];
      if (rows.length === 0) continue;
      const columns = WORKSPACE_TABLE_COLUMNS[table];
      const placeholders = columns.map(() => '?').join(',');
      const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders})`;
      for (const row of rows) {
        driver.run(sql, ...columns.map(col => row[col] ?? null));
      }
    }
    driver.run('INSERT OR IGNORE INTO workspace_versions (id, structural_revision) VALUES (1, 0)');
    driver.run('INSERT INTO sync_metadata(id) SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM sync_metadata)');

    const hasSeqTable =
      driver.first("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'") !== null;
    if (hasSeqTable) {
      const watermark = driver.first<{ watermark: number }>('SELECT watermark FROM sync_metadata WHERE id=1')?.watermark ?? 0;
      for (const table of SEQUENCE_TABLES) {
        const pk = table === 'sync_feed' || table === 'change_feed' ? 'seq' : 'id';
        const maxRow = driver.first<{ m: number | null }>(`SELECT MAX(${pk}) AS m FROM ${table}`)?.m ?? 0;
        const rawSeq = dump.sequences?.[table];
        const dumpSeq = typeof rawSeq === 'number' && Number.isSafeInteger(rawSeq) && rawSeq > 0 ? rawSeq : 0;
        const target = Math.max(dumpSeq, maxRow, table === 'sync_feed' ? watermark : 0);
        driver.run('DELETE FROM sqlite_sequence WHERE name = ?', table);
        if (target > 0) {
          driver.run('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', table, target);
        }
      }
    }

    const fkErrors = driver.exec('PRAGMA foreign_key_check');
    if (fkErrors.length > 0) {
      throw new Error(`Foreign key check failed after raw D1 import: ${JSON.stringify(fkErrors.slice(0, 5))}`);
    }

    for (const stmt of WORKSPACE_TRIGGER_STATEMENTS) {
      driver.run(stmt);
    }

    const snapshot = readWorkspaceSnapshotSync(driver);
    const tableCounts = readTableCountsSync(driver);
    return { snapshot, tableCounts, cursor: snapshot.cursor };
  });
}

export type _UnusedAppError = AppError;
