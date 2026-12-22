import * as v from 'valibot';
import {
  TaskStatusSchema,
  type CommandId,
  type DutyId,
  type FilterId,
  type ProjectId,
  type ReminderId,
  type Revision,
  type TagId,
  type TaskId,
  type Timezone,
} from '@shared/parse';
import { parsePlanningSettings, type PlanningSettings } from '@shared/wire/planning';
import { StoredReceiptSchema, type ChangesResult } from '@shared/wire/commands';
import { parseStoredResult, type StoredResult } from '@shared/wire/receipts';
import { RowProjectIdSchema, RowTaskIdSchema } from '@shared/wire/rows';
import {
  entityStorageKey,
  parseEntitySnapshot,
  parseEntityVersionResponse,
  parseEntityReadKey,
  parseLinkSnapshot,
  type EntityKey,
  type EntityReadKey,
  type EntitySnapshot,
  type EntityVersionResponse,
  type LinkKey,
  type LinkSnapshot,
} from '@shared/wire/versions';
import { CommandError, type ChildState, type PreferenceState, type SubprojectState } from '../domain/commands';
import type { TagMembers } from '../domain/tagCommands';
import { compareTags } from '@shared/tags';
import type { Tag, Task } from '@shared/types';
import {
  ExistsFlagRowSchema,
  IdRowSchema,
  SqlFlagSchema,
  StructuralRevisionRowSchema,
  queryFirst,
  queryOne,
  queryRows,
} from './db';
import { chunkedIn, type SqlDriver } from './sqlDriver';
import { DUTIES_TABLE, ENTITY_TABLES, TAGS_TABLE, TASKS_TABLE, TASK_LINKS_TABLE } from './tables';

/** A task or routine that belongs to a project. */
export type ProjectMember = Extract<EntitySnapshot, { entity: 'task' | 'duty' }>;

export interface DeleteContext {
  current: EntitySnapshot;
  affectedCount: number;
  members: ProjectMember[];
  links: LinkSnapshot[];
}

export interface LinkPlanningContext {
  current: LinkSnapshot;
  reverse: LinkSnapshot | null;
  fromExists: boolean;
  toExists: boolean;
  wouldCycle: boolean;
}

const SafeIntNonNegSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

const EntityVersionRowSchema = v.strictObject({
  structural_revision: SafeIntNonNegSchema,
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
});

const EntitySnapshotRowSchema = v.strictObject({
  structural_revision: SafeIntNonNegSchema,
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
  row_json: v.nullable(v.string()),
});

const LinkContextRowSchema = v.strictObject({
  structural_revision: SafeIntNonNegSchema,
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
  row_json: v.nullable(v.string()),
  reverse_revision: v.nullable(SafeIntNonNegSchema),
  reverse_deleted_at: v.nullable(v.string()),
  reverse_json: v.nullable(v.string()),
  from_exists: SqlFlagSchema,
  to_exists: SqlFlagSchema,
  would_cycle: SqlFlagSchema,
});

const CascadedLinkRowSchema = v.strictObject({
  from_task_id: v.string(),
  to_task_id: v.string(),
  link_type: v.string(),
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
});

const MemberVersionRowSchema = v.strictObject({
  entity_key: v.string(),
  revision: SafeIntNonNegSchema,
  deleted_at: v.nullable(v.string()),
});

const ChildRowSchema = v.strictObject({
  id: RowTaskIdSchema,
  status: TaskStatusSchema,
  parent_id: RowTaskIdSchema,
});

const SubprojectRowSchema = v.strictObject({ id: RowProjectIdSchema, parent_id: RowProjectIdSchema });

const PreferenceStateRowSchema = v.strictObject({
  value: v.nullable(v.string()),
  revision: v.nullable(SafeIntNonNegSchema),
  deleted_at: v.nullable(v.string()),
});

const PlanningSettingsRawRowSchema = v.strictObject({
  timezone: v.string(),
  buffer_minutes: v.number(),
  revision: v.number(),
  hours: v.string(),
});

const BatchGraphRowSchema = v.strictObject({
  structural_revision: SafeIntNonNegSchema,
  has_cycle: SqlFlagSchema,
});

export function readEntityVersionSync(driver: SqlDriver, key: EntityKey): EntityVersionResponse {
  const row = queryOne(
    driver,
    EntityVersionRowSchema,
    'entity_versions',
    `SELECT w.structural_revision, e.revision, e.deleted_at
     FROM workspace_versions w LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=? WHERE w.id=1`,
    key.entity,
    entityStorageKey(key),
  );
  const parsed = parseEntityVersionResponse({
    contractVersion: 2,
    key,
    structuralRevision: row.structural_revision,
    version: row.revision === null ? null : { revision: row.revision, deletedAt: row.deleted_at },
  });
  if (!parsed.ok) throw new Error('Stored entity versions failed validation.');
  return parsed.value;
}

export type EntityLookupKey =
  | { entity: 'task'; id: TaskId }
  | { entity: 'project'; id: ProjectId }
  | { entity: 'duty'; id: DutyId }
  | { entity: 'reminder'; id: ReminderId }
  | { entity: 'tag'; id: TagId }
  | { entity: 'filter'; id: FilterId };

export function readEntitySnapshotSync(driver: SqlDriver, key: EntityLookupKey): EntitySnapshot {
  const table = ENTITY_TABLES[key.entity];
  const stored = queryOne(
    driver,
    EntitySnapshotRowSchema,
    `${table.name}:snapshot`,
    `SELECT w.structural_revision, e.revision, e.deleted_at,
     (SELECT ${table.rowJsonSql} FROM ${table.name} WHERE id=?) AS row_json
     FROM workspace_versions w LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=? WHERE w.id=1`,
    key.id,
    key.entity,
    key.id,
  );
  const row = stored.row_json === null ? null : (JSON.parse(stored.row_json) as unknown);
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

const LINK_JSON = TASK_LINKS_TABLE.rowJsonSql;

export function readLinkContextSync(driver: SqlDriver, key: LinkKey): LinkPlanningContext {
  const reverseKey: LinkKey = { ...key, from: key.to, to: key.from };
  const stored = queryOne(
    driver,
    LinkContextRowSchema,
    'task_links:context',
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
  return {
    current: snapshot(key, stored.row_json, stored.revision, stored.deleted_at),
    reverse: stored.reverse_json === null ? null : snapshot(reverseKey, stored.reverse_json, stored.reverse_revision, stored.reverse_deleted_at),
    fromExists: stored.from_exists === 1,
    toExists: stored.to_exists === 1,
    wouldCycle: stored.would_cycle === 1,
  };
}

/** Unbounded deletion context: reads every cascaded link or detached member inside one transactionSync. */
export function readDeleteContextSync(driver: SqlDriver, key: EntityReadKey): DeleteContext {
  const current = readEntitySnapshotSync(driver, key);
  if (key.entity === 'task') {
    const rows = queryRows(
      driver,
      CascadedLinkRowSchema,
      'task_links:delete_context',
      `SELECT l.from_task_id, l.to_task_id, l.link_type, e.revision, e.deleted_at
       FROM task_links l
       LEFT JOIN entity_versions e ON e.entity=? AND e.entity_key=json_array(l.from_task_id,l.to_task_id,l.link_type)
       WHERE l.from_task_id=? OR l.to_task_id=?
       ORDER BY l.from_task_id, l.to_task_id, l.link_type`,
      'link',
      key.id,
      key.id,
    );
    const links: LinkSnapshot[] = rows.map(row => {
      const parsed = parseLinkSnapshot({
        contractVersion: 2,
        key: { entity: 'link', from: row.from_task_id, to: row.to_task_id, linkType: row.link_type },
        row: { from_task_id: row.from_task_id, to_task_id: row.to_task_id, link_type: row.link_type },
        structuralRevision: current.structuralRevision,
        version: row.revision === null ? null : { revision: row.revision, deletedAt: row.deleted_at },
      });
      if (!parsed.ok) throw new Error('Invalid cascaded link snapshot.');
      return parsed.value;
    });
    return { current, affectedCount: rows.length, members: [], links };
  }

  const members = readProjectMembersSync(driver, key.id, current.structuralRevision);
  return { current, affectedCount: members.length, members, links: [] };
}

/** A project's own tasks and routines, whatever their status, with their revisions. */
export function readProjectMembersSync(driver: SqlDriver, projectId: string, structuralRevision: Revision): ProjectMember[] {
  const snapshots = (entity: ProjectMember['entity'], rows: readonly { id: string }[]) => {
    const versions = new Map(chunkedIn(
      rows.map(row => row.id),
      (chunk, placeholders) =>
        queryRows(
          driver,
          MemberVersionRowSchema,
          'entity_versions:project_members',
          `SELECT entity_key, revision, deleted_at FROM entity_versions WHERE entity=? AND entity_key IN (${placeholders})`,
          entity,
          ...chunk,
        ),
    ).map(row => [row.entity_key, { revision: row.revision, deletedAt: row.deleted_at }]));
    return rows.map((row): ProjectMember => {
      const parsed = parseEntitySnapshot({ contractVersion: 2, entity, id: row.id, row, structuralRevision, version: versions.get(row.id) ?? null });
      if (!parsed.ok || (parsed.value.entity !== 'task' && parsed.value.entity !== 'duty')) throw new Error('Invalid stored project member.');
      return parsed.value;
    });
  };
  return [
    ...snapshots('task', TASKS_TABLE.selectAll(driver, 'WHERE project_id=? ORDER BY id', projectId)),
    ...snapshots('duty', DUTIES_TABLE.selectAll(driver, 'WHERE project_id=? ORDER BY id', projectId)),
  ];
}

export function readChildrenSync(driver: SqlDriver, ids: readonly string[]): ChildState[] {
  return chunkedIn(ids, (chunk, placeholders) =>
    queryRows(
      driver,
      ChildRowSchema,
      'tasks:children',
      `SELECT id, status, parent_id FROM tasks WHERE parent_id IN (${placeholders})`,
      ...chunk,
    ),
  );
}


/** Every live tag, in the order both apps list them. */
export function readTagsSync(driver: SqlDriver): Tag[] {
  return TAGS_TABLE.selectAll(driver).sort(compareTags);
}

/** The tasks and routines whose `tag_ids` hold this tag, by ID. */
export function readTagMembersSync(driver: SqlDriver, id: TagId): TagMembers {
  const members = (entity: 'task' | 'duty', table: 'tasks' | 'duties') => queryRows(driver, IdRowSchema, `${table}:tagged`,
    `SELECT id FROM ${table} WHERE EXISTS (SELECT 1 FROM json_each(tag_ids) WHERE value=?) ORDER BY id`, id).map(row => {
    const key = parseEntityReadKey({ entity, id: row.id });
    if (!key.ok) throw new Error('Stored tag member failed validation.');
    return readEntitySnapshotSync(driver, key.value);
  });
  return { tasks: members('task', 'tasks'), duties: members('duty', 'duties') };
}

export function readSubprojectsSync(driver: SqlDriver, ids: readonly string[]): SubprojectState[] {
  return chunkedIn(ids, (chunk, placeholders) =>
    queryRows(driver, SubprojectRowSchema, 'projects:children', `SELECT id, parent_id FROM projects WHERE parent_id IN (${placeholders}) ORDER BY id`, ...chunk),
  );
}

export function readPreferenceStateSync(driver: SqlDriver, key: string): PreferenceState {
  const row = queryFirst(
    driver,
    PreferenceStateRowSchema,
    'user_preferences:state',
    `SELECT p.value AS value, a.revision AS revision, a.deleted_at AS deleted_at
     FROM (SELECT ? AS key) k LEFT JOIN user_preferences p ON p.key=k.key
     LEFT JOIN sync_aux_versions a ON a.entity='preference' AND a.entity_key=k.key`,
    key,
  );
  const live = row !== null && row.value !== null && row.revision !== null && row.deleted_at === null;
  return { value: live ? row.value : null, revision: live ? row.revision : null, nextRevision: (row?.revision ?? 0) + 1 };
}

export function readPlanningSettingsSync(driver: SqlDriver): PlanningSettings | null {
  const row = queryFirst(
    driver,
    PlanningSettingsRawRowSchema,
    'planning_settings',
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
  const receipt = queryFirst(
    driver,
    StoredReceiptSchema,
    'command_receipts',
    'SELECT command_id,payload_hash,result_json,created_at FROM command_receipts WHERE command_id = ?',
    id,
  );
  if (!receipt) return null;
  const stored = parseStoredResult(receipt.result_json);
  const result = stored.ok ? stored.value.result : null;
  if (
    !stored.ok ||
    (result !== null &&
      (result.commandId !== receipt.command_id ||
        result.payloadHash !== receipt.payload_hash ||
        result.serverNow !== receipt.created_at))
  ) {
    throw new Error('Stored command result failed validation.');
  }
  return { payloadHash: receipt.payload_hash, stored: stored.value };
}

export function validateBatchGraphSync(
  driver: SqlDriver,
  changes: ChangesResult['changes'],
  expected: Revision,
): void {
  const linkChanges = changes.filter(c => c.entity === 'link');
  const addsBlocks = linkChanges.some(c => 'row' in c.after && c.after.row.link_type === 'blocks');
  if (!addsBlocks) {
    const row = queryOne(driver, StructuralRevisionRowSchema, 'workspace_versions', 'SELECT structural_revision FROM workspace_versions WHERE id=1');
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
    return;
  }
  const minimalLinks = linkChanges.map(c => ({
    entity: 'link',
    id: c.id,
    after: 'deleted' in c.after ? { deleted: true } : { row: c.after.row },
  }));
  const row = queryOne(
    driver,
    BatchGraphRowSchema,
    'workspace_versions:batch_graph',
    `WITH RECURSIVE input AS (SELECT value FROM json_each(?)),
     additions AS (SELECT json_extract(value,'$.after.row.from_task_id') AS from_id,json_extract(value,'$.after.row.to_task_id') AS to_id FROM input WHERE json_extract(value,'$.entity')='link' AND json_extract(value,'$.after.row.link_type')='blocks'),
     edges AS (SELECT from_task_id AS from_id,to_task_id AS to_id FROM task_links WHERE link_type='blocks' AND NOT EXISTS(SELECT 1 FROM input WHERE json_extract(value,'$.entity')='link' AND json_extract(value,'$.after.deleted')=1 AND json_extract(value,'$.id')=json_array(from_task_id,to_task_id,link_type)) UNION SELECT from_id,to_id FROM additions),
     reachable(origin,id) AS (SELECT from_id,to_id FROM additions UNION SELECT r.origin,e.to_id FROM reachable r JOIN edges e ON e.from_id=r.id)
     SELECT structural_revision,EXISTS(SELECT 1 FROM reachable WHERE origin=id) AS has_cycle FROM workspace_versions WHERE id=1`,
    JSON.stringify(minimalLinks),
  );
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
}

/**
 * What a reminder's firing time depends on: its task and that task's ancestors (for inherited
 * availability and deadlines), and the planning zone (for all-day targets).
 */
export function readReminderContextSync(driver: SqlDriver, taskId: TaskId | null): { tasks: Task[]; planningZone: Timezone | null } {
  const tasks: Task[] = [];
  const seen = new Set<TaskId>();
  for (let next = taskId; next !== null && !seen.has(next) && tasks.length <= 33;) {
    seen.add(next);
    const snapshot = readEntitySnapshotSync(driver, { entity: 'task', id: next });
    if (snapshot.entity !== 'task' || snapshot.row === null) break;
    tasks.push(snapshot.row);
    next = snapshot.row.parent_id;
  }
  return { tasks, planningZone: readPlanningSettingsSync(driver)?.timezone ?? null };
}
