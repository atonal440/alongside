import * as v from 'valibot';
import { parseRevision } from '@shared/parse';
import {
  parseSyncCursor,
  parseWorkspaceDelta,
  parseWorkspaceSnapshot,
  type WorkspaceDelta,
  type WorkspaceDeltaInput,
  type WorkspaceSnapshot,
} from '@shared/wire/sync';
import { CommandError } from '../domain/commands';
import { SyncCursorRowSchema, SyncMetadataRowSchema, queryOne, queryRows } from './db';
import type { SqlDriver } from './sqlDriver';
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

const DELTA_QUERY = `SELECT sync_metadata.epoch,sync_metadata.watermark,sync_metadata.retention_floor,
  history.seq,history.entity,history.entity_key,history.revision,history.deleted_at,history.row_json
  FROM sync_metadata LEFT JOIN (
    SELECT seq,entity,entity_key,revision,deleted_at,row_json FROM sync_feed
    WHERE epoch=(SELECT epoch FROM sync_metadata WHERE id=1) AND seq > ?
      AND seq <= COALESCE(?,(SELECT watermark FROM sync_metadata WHERE id=1))
    ORDER BY seq LIMIT ?
  ) AS history ON 1 WHERE sync_metadata.id=1 ORDER BY history.seq`;

const SafeIntNonNegSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

const SnapshotMetadataRowSchema = v.strictObject({
  ...SyncMetadataRowSchema.entries,
  structural_revision: SafeIntNonNegSchema,
});

const SyncVersionRowSchema = v.strictObject({
  entity: v.string(),
  entity_key: v.string(),
  revision: SafeIntNonNegSchema,
  deleted_at: v.nullable(v.string()),
});

const DeltaRowSchema = v.strictObject({
  epoch: SafeIntNonNegSchema,
  watermark: SafeIntNonNegSchema,
  retention_floor: SafeIntNonNegSchema,
  seq: v.nullable(SafeIntNonNegSchema),
  entity: v.nullable(v.string()),
  entity_key: v.nullable(v.string()),
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
  row_json: v.nullable(v.string()),
});

export function readSyncCursorSync(driver: SqlDriver): {
  epoch: number;
  sequence: number;
  retentionFloor: number;
} {
  const row = queryOne(
    driver,
    SyncCursorRowSchema,
    'sync_metadata',
    'SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id=1',
  );
  return { epoch: row.epoch, sequence: row.watermark, retentionFloor: row.retention_floor };
}

/**
 * Snapshot built from indexed per-table scans inside one local SQLite transaction, avoiding
 * correlated O(N^2) subqueries on task_links/action_log and SQL->JSON->JS round-trips.
 */
export function readWorkspaceSnapshotSync(driver: SqlDriver): WorkspaceSnapshot {
  const raw = driver.transactionSync(() => {
    const metadata = queryOne(
      driver,
      SnapshotMetadataRowSchema,
      'sync_metadata:snapshot',
      `SELECT m.epoch, m.watermark, (SELECT structural_revision FROM workspace_versions WHERE id=1) AS structural_revision
       FROM sync_metadata m WHERE m.id=1`,
    );

    const versions = queryRows(
      driver,
      SyncVersionRowSchema,
      'entity_versions:snapshot',
      `SELECT entity, entity_key, revision, deleted_at FROM entity_versions
       UNION ALL
       SELECT entity, entity_key, revision, deleted_at FROM sync_aux_versions
       ORDER BY entity, entity_key`,
    );

    const rowsByKey = new Map<string, Record<string, unknown>>();
    const put = (entity: string, key: string, row: Record<string, unknown>) => rowsByKey.set(`${entity}\0${key}`, row);

    for (const row of driver.exec(`SELECT ${TASKS_TABLE.selectSql} FROM tasks`)) {
      put('task', String(row.id), TASKS_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${PROJECTS_TABLE.selectSql} FROM projects`)) {
      put('project', String(row.id), PROJECTS_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${TASK_LINKS_TABLE.selectSql} FROM task_links`)) {
      put('link', JSON.stringify([row.from_task_id, row.to_task_id, row.link_type]), TASK_LINKS_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${DUTIES_TABLE.selectSql} FROM duties`)) {
      put('duty', String(row.id), DUTIES_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${REMINDERS_TABLE_DEF.selectSql} FROM reminders`)) {
      put('reminder', String(row.id), REMINDERS_TABLE_DEF.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${TAGS_TABLE.selectSql} FROM tags`)) {
      put('tag', String(row.id), TAGS_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${SAVED_FILTERS_TABLE.selectSql} FROM saved_filters`)) {
      put('filter', String(row.id), SAVED_FILTERS_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${PREFERENCES_TABLE.selectSql} FROM user_preferences`)) {
      put('preference', String(row.key), PREFERENCES_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${ACTION_LOG_TABLE.selectSql} FROM action_log`)) {
      put('action_log', String(row.id), ACTION_LOG_TABLE.fromSqlRow(row));
    }
    for (const row of driver.exec(`SELECT ${COMMAND_AUDIT_TABLE.selectSql} FROM command_audit`)) {
      put('command_audit', String(row.command_id), COMMAND_AUDIT_TABLE.fromSqlRow(row));
    }
    const planning = driver.first('SELECT id, timezone, buffer_minutes, revision, created_at, updated_at FROM planning_settings WHERE id=1');
    if (planning) {
      const working_hours = driver.exec(
        'SELECT weekday, start_time, end_time FROM planning_working_hours WHERE settings_id=1 ORDER BY weekday, start_time',
      );
      put('planning_settings', 'workspace', { ...planning, working_hours });
    }

    const entities = versions.map(ver => ({
      entity: ver.entity,
      key: ver.entity_key,
      revision: ver.revision,
      deletedAt: ver.deleted_at,
      row: ver.deleted_at !== null ? null : (rowsByKey.get(`${ver.entity}\0${ver.entity_key}`) ?? null),
    }));

    return {
      contractVersion: 2 as const,
      cursor: { epoch: metadata.epoch, sequence: metadata.watermark },
      structuralRevision: metadata.structural_revision,
      entities,
    };
  });

  const parsed = parseWorkspaceSnapshot(raw);
  if (!parsed.ok) throw new Error(`Workspace snapshot failed validation: ${JSON.stringify(parsed.error)}`);
  return parsed.value;
}

export function readWorkspaceDeltaSync(driver: SqlDriver, input: WorkspaceDeltaInput): WorkspaceDelta {
  const limit = input.limit ?? 100;
  const results = queryRows(
    driver,
    DeltaRowSchema,
    'sync_feed:delta',
    DELTA_QUERY,
    input.cursor.sequence,
    input.watermark?.sequence ?? null,
    limit + 1,
  );
  const metadata = results[0];
  if (!metadata) throw new Error('Workspace sync metadata is missing.');
  const current = parseSyncCursor({ epoch: metadata.epoch, sequence: metadata.watermark });
  const floor = parseRevision(metadata.retention_floor);
  if (!current.ok || !floor.ok) throw new Error('Workspace sync metadata failed validation.');
  const reason =
    input.cursor.epoch !== current.value.epoch
      ? 'epoch_changed'
      : input.cursor.sequence < floor.value
        ? 'history_expired'
        : input.cursor.sequence > current.value.sequence
          ? 'cursor_ahead'
          : input.watermark !== undefined && input.watermark.sequence > current.value.sequence
            ? 'watermark_ahead'
            : null;
  if (reason !== null) {
    throw new CommandError(
      {
        code: 'sync_reset_required',
        path: ['cursor'],
        message: 'This sync cursor cannot resume against the current workspace history.',
        retryable: false,
        recoveryHint: 'Discard staged delta pages, fetch a fresh workspace snapshot and rebase retained local intentions before writing.',
        syncReset: { reason, currentCursor: current.value, retentionFloor: floor.value },
      },
      409,
    );
  }
  const watermark = input.watermark ?? current.value;
  const raw = results.filter(row => row.seq !== null);
  const hasMore = raw.length > limit;
  const changes = raw.slice(0, limit).map(row => ({
    sequence: row.seq,
    entity: {
      entity: row.entity,
      key: row.entity_key,
      revision: row.revision,
      deletedAt: row.deleted_at,
      row: row.row_json === null ? null : JSON.parse(row.row_json),
    },
  }));
  const sequence = hasMore ? changes.at(-1)?.sequence : watermark.sequence;
  const parsed = parseWorkspaceDelta({
    contractVersion: 2,
    from: input.cursor,
    watermark,
    cursor: { epoch: current.value.epoch, sequence },
    hasMore,
    changes,
  });
  if (!parsed.ok) throw new Error(`Workspace delta failed validation: ${JSON.stringify(parsed.error)}`);
  return parsed.value;
}
