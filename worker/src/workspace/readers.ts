import { parseSchema, type CommandId, type Revision } from '@shared/parse';
import { parsePlanningSettings, type PlanningSettings } from '@shared/wire/planning';
import { StoredReceiptSchema, type ChangesResult } from '@shared/wire/commands';
import { parseStoredResult, type StoredResult } from '@shared/wire/receipts';
import {
  entityStorageKey,
  parseEntitySnapshot,
  parseEntityVersionResponse,
  parseLinkSnapshot,
  type EntityKey,
  type EntityReadKey,
  type EntitySnapshot,
  type EntityVersionResponse,
  type LinkKey,
  type LinkSnapshot,
} from '@shared/wire/versions';
import { CommandError, type PreferenceState } from '../domain/commands';
import type { ChildState } from '../domain/commands';
import { DUTY_COLUMNS, PROJECT_COLUMNS, TASK_COLUMNS } from '../storage/entity';
import type { DeleteContext } from '../storage/deletion';
import type { LinkPlanningContext } from '../storage/link';
import type { SqlDriver } from './sqlDriver';

export function readEntityVersionSync(driver: SqlDriver, key: EntityKey): EntityVersionResponse {
  const row = driver.first<{ structural_revision: number; revision: number | null; deleted_at: string | null }>(
    `SELECT w.structural_revision, e.revision, e.deleted_at
     FROM workspace_versions w LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=? WHERE w.id=1`,
    key.entity,
    entityStorageKey(key),
  );
  if (!row) throw new Error('Workspace version singleton is missing.');
  const parsed = parseEntityVersionResponse({
    contractVersion: 2,
    key,
    structuralRevision: row.structural_revision,
    version: row.revision === null ? null : { revision: row.revision, deletedAt: row.deleted_at },
  });
  if (!parsed.ok) throw new Error('Stored entity versions failed validation.');
  return parsed.value;
}

export function readEntitySnapshotSync(driver: SqlDriver, key: EntityReadKey): EntitySnapshot {
  const table = key.entity === 'task' ? 'tasks' : key.entity === 'duty' ? 'duties' : 'projects';
  const columns = key.entity === 'task' ? TASK_COLUMNS : key.entity === 'duty' ? DUTY_COLUMNS : PROJECT_COLUMNS;
  const json = columns.map(column => `'${column}', ${column}`).join(',');
  const stored = driver.first<{
    structural_revision: number;
    revision: number | null;
    deleted_at: string | null;
    row_json: string | null;
  }>(
    `SELECT w.structural_revision, e.revision, e.deleted_at,
     (SELECT json_object(${json}) FROM ${table} WHERE id=?) AS row_json
     FROM workspace_versions w LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=? WHERE w.id=1`,
    key.id,
    key.entity,
    key.id,
  );
  if (!stored) throw new Error('Workspace version singleton is missing.');
  let row = stored.row_json === null ? null : (JSON.parse(stored.row_json) as Record<string, unknown>);
  if (row !== null && key.entity === 'task') {
    if (row.due_all_day !== null && row.due_all_day !== 0 && row.due_all_day !== 1) {
      throw new Error('Stored all-day marker failed validation.');
    }
    row = { ...row, due_all_day: row.due_all_day === null ? null : row.due_all_day === 1 };
  }
  const parsed = parseEntitySnapshot({
    contractVersion: 2,
    ...key,
    structuralRevision: stored.structural_revision,
    row,
    version: stored.revision === null ? null : { revision: stored.revision, deletedAt: stored.deleted_at },
  });
  if (!parsed.ok) throw new Error('Stored entity snapshot failed validation.');
  return parsed.value;
}

const LINK_JSON = "json_object('from_task_id',from_task_id,'to_task_id',to_task_id,'link_type',link_type)";

export function readLinkContextSync(driver: SqlDriver, key: LinkKey): LinkPlanningContext {
  const reverseKey: LinkKey = { ...key, from: key.to, to: key.from };
  const stored = driver.first<{
    structural_revision: number;
    revision: number | null;
    deleted_at: string | null;
    row_json: string | null;
    reverse_revision: number | null;
    reverse_deleted_at: string | null;
    reverse_json: string | null;
    from_exists: number;
    to_exists: number;
    would_cycle: number;
  }>(
    `WITH target(from_id,to_id,link_type,entity_key,reverse_key) AS (VALUES(?,?,?,?,?))
     SELECT w.structural_revision,e.revision,e.deleted_at,r.revision AS reverse_revision,r.deleted_at AS reverse_deleted_at,
       (SELECT ${LINK_JSON} FROM task_links WHERE from_task_id=t.from_id AND to_task_id=t.to_id AND link_type=t.link_type) AS row_json,
       CASE WHEN t.link_type='related' THEN (SELECT ${LINK_JSON} FROM task_links WHERE from_task_id=t.to_id AND to_task_id=t.from_id AND link_type='related') ELSE NULL END AS reverse_json,
       EXISTS(SELECT 1 FROM tasks WHERE id=t.from_id) AS from_exists,
       EXISTS(SELECT 1 FROM tasks WHERE id=t.to_id) AS to_exists,
       CASE WHEN t.link_type='blocks' THEN EXISTS(
         WITH RECURSIVE downstream(id) AS (
           SELECT to_task_id FROM task_links WHERE from_task_id=t.to_id AND link_type='blocks'
           UNION SELECT l.to_task_id FROM task_links l JOIN downstream d ON l.from_task_id=d.id WHERE l.link_type='blocks'
         ) SELECT 1 FROM downstream WHERE id=t.from_id
       ) ELSE 0 END AS would_cycle
     FROM workspace_versions w CROSS JOIN target t
     LEFT JOIN entity_versions e ON e.entity='link' AND e.entity_key=t.entity_key
     LEFT JOIN entity_versions r ON r.entity='link' AND r.entity_key=t.reverse_key WHERE w.id=1`,
    key.from,
    key.to,
    key.linkType,
    entityStorageKey(key),
    entityStorageKey(reverseKey),
  );
  if (!stored) throw new Error('Workspace singleton is missing.');
  const snapshot = (selected: LinkKey, row: string | null, revision: number | null, deletedAt: string | null): LinkSnapshot => {
    const parsed = parseLinkSnapshot({
      contractVersion: 2,
      key: selected,
      row: row === null ? null : JSON.parse(row),
      structuralRevision: stored.structural_revision,
      version: revision === null ? null : { revision, deletedAt },
    });
    if (!parsed.ok) throw new Error('Stored link snapshot failed validation.');
    return parsed.value;
  };
  const flag = (value: number): boolean => {
    if (value !== 0 && value !== 1) throw new Error('Invalid stored link context flag.');
    return value === 1;
  };
  return {
    current: snapshot(key, stored.row_json, stored.revision, stored.deleted_at),
    reverse: stored.reverse_json === null ? null : snapshot(reverseKey, stored.reverse_json, stored.reverse_revision, stored.reverse_deleted_at),
    fromExists: flag(stored.from_exists),
    toExists: flag(stored.to_exists),
    wouldCycle: flag(stored.would_cycle),
  };
}

const fields = (columns: string[], alias: string) => columns.map(column => `'${column}',${alias}.${column}`).join(',');

/** Unbounded deletion context: reads every cascaded link or detached member inside one transactionSync. */
export function readDeleteContextSync(driver: SqlDriver, key: EntityReadKey): DeleteContext {
  const task = key.entity === 'task';
  const table = task ? 'tasks' : 'projects';
  const affected = task
    ? 'SELECT * FROM task_links WHERE from_task_id=? OR to_task_id=? ORDER BY from_task_id,to_task_id,link_type'
    : 'SELECT * FROM tasks WHERE project_id=? ORDER BY id';
  const effectJson = task
    ? `json_object('from',a.from_task_id,'to',a.to_task_id,'linkType',a.link_type,'revision',e.revision,'deletedAt',e.deleted_at)`
    : `json_object('id',a.id,'revision',e.revision,'deletedAt',e.deleted_at,'row',json_object(${fields(TASK_COLUMNS, 'a')}))`;
  const effectIdentity = task ? 'json_array(a.from_task_id,a.to_task_id,a.link_type)' : 'a.id';
  const params = task ? [key.id, key.id, key.id, key.entity, key.id] : [key.id, key.id, key.entity, key.id];
  const stored = driver.first<{
    structural_revision: number;
    revision: number | null;
    deleted_at: string | null;
    row_json: string | null;
    affected_count: number;
    effects_json: string;
    duty_references: number;
  }>(
    `WITH affected AS (${affected})
     SELECT w.structural_revision,e.revision,e.deleted_at,
       (SELECT json_object(${fields(task ? TASK_COLUMNS : PROJECT_COLUMNS, 'r')}) FROM ${table} r WHERE r.id=?) AS row_json,
       (SELECT COUNT(*) FROM affected) AS affected_count,
       (SELECT json_group_array(${effectJson}) FROM affected a LEFT JOIN entity_versions e ON e.entity='${task ? 'link' : 'task'}' AND e.entity_key=${effectIdentity}) AS effects_json,
       ${task ? '0' : '(SELECT EXISTS(SELECT 1 FROM duties WHERE project_id=e.entity_key))'} AS duty_references
     FROM workspace_versions w LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=? WHERE w.id=1`,
    ...params,
  );
  if (!stored || !Number.isSafeInteger(stored.affected_count) || stored.affected_count < 0) {
    throw new Error('Invalid deletion context.');
  }
  const normalizeTask = (row: Record<string, unknown>) => {
    if (![null, 0, 1].includes(row.due_all_day as number | null)) throw new Error('Invalid stored all-day marker.');
    return { ...row, due_all_day: row.due_all_day === null ? null : row.due_all_day === 1 };
  };
  const snapshot = (
    selected: EntityReadKey,
    row: Record<string, unknown> | null,
    revision: number | null,
    deletedAt: string | null,
  ) => {
    const parsed = parseEntitySnapshot({
      contractVersion: 2,
      ...selected,
      row: row === null ? null : selected.entity === 'task' ? normalizeTask(row) : row,
      structuralRevision: stored.structural_revision,
      version: revision === null ? null : { revision, deletedAt },
    });
    if (!parsed.ok) throw new Error('Invalid stored deletion image.');
    return parsed.value;
  };
  const current = snapshot(
    key,
    stored.row_json === null ? null : (JSON.parse(stored.row_json) as Record<string, unknown>),
    stored.revision,
    stored.deleted_at,
  );
  const effects = JSON.parse(stored.effects_json) as Array<{
    id: EntityReadKey['id'];
    from: LinkSnapshot['key']['from'];
    to: LinkSnapshot['key']['to'];
    linkType: LinkSnapshot['key']['linkType'];
    revision: number;
    deletedAt: string | null;
    row: Record<string, unknown>;
  }>;
  const links: LinkSnapshot[] = [];
  const members: EntitySnapshot[] = [];
  for (const effect of effects) {
    if (task) {
      const parsed = parseLinkSnapshot({
        contractVersion: 2,
        key: { entity: 'link', from: effect.from, to: effect.to, linkType: effect.linkType },
        row: { from_task_id: effect.from, to_task_id: effect.to, link_type: effect.linkType },
        structuralRevision: stored.structural_revision,
        version: { revision: effect.revision, deletedAt: effect.deletedAt },
      });
      if (!parsed.ok) throw new Error('Invalid cascaded link snapshot.');
      links.push(parsed.value);
    } else {
      members.push(
        snapshot(
          { entity: 'task', id: effect.id as Extract<EntityReadKey, { entity: 'task' }>['id'] },
          effect.row,
          effect.revision,
          effect.deletedAt,
        ),
      );
    }
  }
  if (stored.duty_references !== 0 && stored.duty_references !== 1) throw new Error('Invalid duty-reference flag.');
  return { current, affectedCount: stored.affected_count, members, links, hasDutyReferences: stored.duty_references === 1 };
}

export function readChildrenSync(driver: SqlDriver, ids: string[]): ChildState[] {
  const found: ChildState[] = [];
  for (let at = 0; at < ids.length; at += 80) {
    const chunk = ids.slice(at, at + 80);
    const rows = driver.exec<{ id: string; status: string; parent_id: string }>(
      `SELECT id, status, parent_id FROM tasks WHERE parent_id IN (${chunk.map(() => '?').join(',')})`,
      ...chunk,
    );
    found.push(...rows);
  }
  return found;
}

export function readPreferenceStateSync(driver: SqlDriver, key: string): PreferenceState {
  const row = driver.first<{ value: string | null; revision: number | null; deleted_at: string | null }>(
    `SELECT p.value AS value, a.revision AS revision, a.deleted_at AS deleted_at
     FROM (SELECT ? AS key) k LEFT JOIN user_preferences p ON p.key=k.key
     LEFT JOIN sync_aux_versions a ON a.entity='preference' AND a.entity_key=k.key`,
    key,
  );
  const live = row?.value !== null && row?.value !== undefined && row.revision !== null && row.deleted_at === null;
  return { value: live ? row!.value : null, revision: live ? row!.revision : null, nextRevision: (row?.revision ?? 0) + 1 };
}

export function readPlanningSettingsSync(driver: SqlDriver): PlanningSettings | null {
  const row = driver.first<{ timezone: string; buffer_minutes: number; revision: number; hours: string }>(
    `SELECT timezone, buffer_minutes, revision,
     (SELECT json_group_array(json_object('weekday',weekday,'start',start_time,'end',end_time)) FROM
       (SELECT weekday,start_time,end_time FROM planning_working_hours WHERE settings_id = 1 ORDER BY weekday,start_time)) AS hours
     FROM planning_settings WHERE id = 1`,
  );
  if (!row) return null;
  const parsed = parsePlanningSettings({
    timezone: row.timezone,
    bufferMinutes: row.buffer_minutes,
    revision: row.revision,
    workingHours: JSON.parse(row.hours),
  });
  if (!parsed.ok) throw new Error('Stored planning settings failed validation.');
  return parsed.value;
}

export function readReceiptSync(
  driver: SqlDriver,
  id: CommandId,
): { payloadHash: string; stored: StoredResult } | null {
  const row = driver.first('SELECT command_id,payload_hash,result_json,created_at FROM command_receipts WHERE command_id = ?', id);
  if (!row) return null;
  const receipt = parseSchema(StoredReceiptSchema, row);
  if (!receipt.ok) throw new Error('Stored command receipt failed validation.');
  const stored = parseStoredResult(receipt.value.result_json);
  const result = stored.ok ? stored.value.result : null;
  if (
    !stored.ok ||
    (result !== null &&
      (result.commandId !== receipt.value.command_id ||
        result.payloadHash !== receipt.value.payload_hash ||
        result.serverNow !== receipt.value.created_at))
  ) {
    throw new Error('Stored command result failed validation.');
  }
  return { payloadHash: receipt.value.payload_hash, stored: stored.value };
}

export function validateBatchGraphSync(
  driver: SqlDriver,
  changes: ChangesResult['changes'],
  expected: Revision,
): void {
  const row = driver.first<{ structural_revision: number; has_cycle: number }>(
    `WITH RECURSIVE input AS (SELECT value FROM json_each(?)),
     additions AS (SELECT json_extract(value,'$.after.row.from_task_id') AS from_id,json_extract(value,'$.after.row.to_task_id') AS to_id FROM input WHERE json_extract(value,'$.entity')='link' AND json_extract(value,'$.after.row.link_type')='blocks'),
     edges AS (SELECT from_task_id AS from_id,to_task_id AS to_id FROM task_links WHERE link_type='blocks' AND NOT EXISTS(SELECT 1 FROM input WHERE json_extract(value,'$.entity')='link' AND json_extract(value,'$.after.deleted')=1 AND json_extract(value,'$.id')=json_array(from_task_id,to_task_id,link_type)) UNION SELECT from_id,to_id FROM additions),
     reachable(origin,id) AS (SELECT from_id,to_id FROM additions UNION SELECT r.origin,e.to_id FROM reachable r JOIN edges e ON e.from_id=r.id)
     SELECT structural_revision,EXISTS(SELECT 1 FROM reachable WHERE origin=id) AS has_cycle FROM workspace_versions WHERE id=1`,
    JSON.stringify(changes),
  );
  if (!row) throw new Error('Workspace singleton is missing.');
  if (row.structural_revision !== expected) {
    throw new CommandError({
      code: 'structural_conflict',
      path: ['expectedStructuralRevision'],
      message: 'Workspace changed while validating the final graph.',
      retryable: false,
      expectedStructuralRevision: expected,
      recoveryHint: 'Retain the entire batch and explicitly rebase after inspecting current state.',
    });
  }
  if (row.has_cycle === 1) {
    throw new CommandError({
      code: 'graph_cycle',
      path: ['commands'],
      message: 'The final blocks graph contains a new cycle.',
      retryable: false,
      recoveryHint: 'Retain intent and revise the proposed dependency graph with a new command ID.',
    });
  }
  if (row.has_cycle !== 0) throw new Error('Invalid final graph result.');
}
