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
import { DUTY_COLUMNS, PROJECT_COLUMNS, REMINDER_COLUMNS, TASK_COLUMNS } from './migrations';
import type { SqlDriver } from './sqlDriver';

const DELTA_QUERY = `SELECT sync_metadata.epoch,sync_metadata.watermark,sync_metadata.retention_floor,
  history.seq,history.entity,history.entity_key,history.revision,history.deleted_at,history.row_json
  FROM sync_metadata LEFT JOIN (
    SELECT seq,entity,entity_key,revision,deleted_at,row_json FROM sync_feed
    WHERE epoch=(SELECT epoch FROM sync_metadata WHERE id=1) AND seq > ?
      AND seq <= COALESCE(?,(SELECT watermark FROM sync_metadata WHERE id=1))
    ORDER BY seq LIMIT ?
  ) AS history ON 1 WHERE sync_metadata.id=1 ORDER BY history.seq`;

const TASK_SELECT = TASK_COLUMNS.join(', ');
const PROJECT_SELECT = PROJECT_COLUMNS.join(', ');
const DUTY_SELECT = DUTY_COLUMNS.join(', ');
const REMINDER_SELECT = REMINDER_COLUMNS.join(', ');

export function readSyncCursorSync(driver: SqlDriver): {
  epoch: number;
  sequence: number;
  retentionFloor: number;
} {
  const row = driver.first<{ epoch: number; watermark: number; retention_floor: number }>(
    'SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id=1',
  );
  if (!row) throw new Error('Workspace sync metadata is missing.');
  return { epoch: row.epoch, sequence: row.watermark, retentionFloor: row.retention_floor };
}

/**
 * Snapshot built from indexed per-table scans inside one local SQLite transaction, avoiding
 * correlated O(N^2) subqueries on task_links/action_log and SQL->JSON->JS round-trips.
 */
export function readWorkspaceSnapshotSync(driver: SqlDriver): WorkspaceSnapshot {
  const raw = driver.transactionSync(() => {
    const metadata = driver.first<{ epoch: number; watermark: number; structural_revision: number }>(
      `SELECT m.epoch, m.watermark, (SELECT structural_revision FROM workspace_versions WHERE id=1) AS structural_revision
       FROM sync_metadata m WHERE m.id=1`,
    );
    if (!metadata) throw new Error('Workspace sync metadata is missing.');

    const versions = driver.exec<{ entity: string; entity_key: string; revision: number; deleted_at: string | null }>(
      `SELECT entity, entity_key, revision, deleted_at FROM entity_versions
       UNION ALL
       SELECT entity, entity_key, revision, deleted_at FROM sync_aux_versions
       ORDER BY entity, entity_key`,
    );

    const rowsByKey = new Map<string, Record<string, unknown>>();
    const put = (entity: string, key: string, row: Record<string, unknown>) => rowsByKey.set(`${entity}\0${key}`, row);

    for (const row of driver.exec<Record<string, unknown>>(`SELECT ${TASK_SELECT} FROM tasks`)) {
      const normalized = { ...row, due_all_day: row.due_all_day === null ? null : row.due_all_day === 1 || row.due_all_day === true };
      put('task', String(row.id), normalized);
    }
    for (const row of driver.exec<Record<string, unknown>>(`SELECT ${PROJECT_SELECT} FROM projects`)) {
      put('project', String(row.id), row);
    }
    for (const row of driver.exec<{ from_task_id: string; to_task_id: string; link_type: string }>('SELECT from_task_id, to_task_id, link_type FROM task_links')) {
      put('link', JSON.stringify([row.from_task_id, row.to_task_id, row.link_type]), row);
    }
    for (const row of driver.exec<Record<string, unknown>>(`SELECT ${DUTY_SELECT} FROM duties`)) {
      put('duty', String(row.id), row);
    }
    for (const row of driver.exec<Record<string, unknown>>(`SELECT ${REMINDER_SELECT} FROM reminders`)) {
      put('reminder', String(row.id), row);
    }
    for (const row of driver.exec<Record<string, unknown>>('SELECT key, value FROM user_preferences')) {
      put('preference', String(row.key), row);
    }
    for (const row of driver.exec<Record<string, unknown>>('SELECT id, tool_name, task_id, duty_id, title, detail, created_at FROM action_log')) {
      put('action_log', String(row.id), row);
    }
    for (const row of driver.exec<Record<string, unknown>>('SELECT command_id, actor, reason, changes_json, created_at FROM command_audit')) {
      put('command_audit', String(row.command_id), row);
    }
    const planning = driver.first<Record<string, unknown>>('SELECT id, timezone, buffer_minutes, revision, created_at, updated_at FROM planning_settings WHERE id=1');
    if (planning) {
      const working_hours = driver.exec<{ weekday: number; start_time: string; end_time: string }>(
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
  const results = driver.exec<{
    epoch: number;
    watermark: number;
    retention_floor: number;
    seq: number | null;
    entity: string | null;
    entity_key: string | null;
    revision: number | null;
    deleted_at: string | null;
    row_json: string | null;
  }>(DELTA_QUERY, input.cursor.sequence, input.watermark?.sequence ?? null, limit + 1);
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
