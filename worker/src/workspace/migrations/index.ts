import * as v from 'valibot';
import { IdRowSchema, queryFirst, queryRows } from '../db';
import type { SqlDriver } from '../sqlDriver';
import { DUTIES_TABLE, PROJECTS_TABLE, REMINDERS_TABLE_DEF, TASKS_TABLE } from '../tables';

/** All tables created by workspace SQLite migrations inside WorkspaceDO. */
export const WORKSPACE_TABLES = [
  'projects',
  'duties',
  'tasks',
  'task_links',
  'reminders',
  'reminder_firings',
  'tags',
  'saved_filters',
  'user_preferences',
  'action_log',
  'planning_settings',
  'planning_working_hours',
  'command_receipts',
  'command_audit',
  'change_feed',
  'workspace_versions',
  'entity_versions',
  'sync_metadata',
  'sync_aux_versions',
  'sync_feed',
  'oauth_clients',
  'oauth_codes',
  'oauth_tokens',
  'quick_add_quota',
  'legacy_invalid_rows',
] as const;

export type WorkspaceTableName = (typeof WORKSPACE_TABLES)[number];


// Frozen: migrations 001-008 must emit identical trigger SQL forever, so these strings
// deliberately do not derive from the live table definitions in ../tables.
const TASK_ROW_JSON =
  "json_object('id',id,'title',title,'notes',notes,'status',status,'due_date',due_date,'due_all_day',CASE due_all_day WHEN 1 THEN json('true') WHEN 0 THEN json('false') ELSE due_all_day END,'recurrence',recurrence,'created_at',created_at,'updated_at',updated_at,'defer_until',defer_until,'defer_kind',defer_kind,'task_type',task_type,'project_id',project_id,'kickoff_note',kickoff_note,'session_log',session_log,'focused_until',focused_until,'duty_id',duty_id,'occurrence_at',occurrence_at,'available_from',available_from,'deadline',deadline,'parent_id',parent_id,'position',position)";
const PROJECT_ROW_JSON =
  "json_object('id',id,'title',title,'notes',notes,'kickoff_note',kickoff_note,'status',status,'created_at',created_at,'updated_at',updated_at)";
const LINK_ROW_JSON =
  "json_object('from_task_id',from_task_id,'to_task_id',to_task_id,'link_type',link_type)";
const DUTY_ROW_JSON =
  "json_object('id',id,'title',title,'notes',notes,'kickoff_note',kickoff_note,'task_type',task_type,'project_id',project_id,'rrule',rrule,'dtstart',dtstart,'timezone',timezone,'status',status,'catch_up',catch_up,'last_spawned_at',last_spawned_at,'next_occurrence_at',next_occurrence_at,'created_at',created_at,'updated_at',updated_at)";
const REMINDER_ROW_JSON =
  "json_object('id',id,'title',title,'notes',notes,'task_id',task_id,'trigger_json',trigger_json,'status',status,'past_due',past_due,'expires_after_minutes',expires_after_minutes,'snoozed_until',snoozed_until,'snoozed_fire_at',snoozed_fire_at,'created_at',created_at,'updated_at',updated_at)";
const PREF_ROW_JSON = "json_object('key',key,'value',value)";
const LOG_ROW_JSON =
  "json_object('id',id,'tool_name',tool_name,'task_id',task_id,'duty_id',duty_id,'title',title,'detail',detail,'created_at',created_at)";
const AUDIT_ROW_JSON =
  "json_object('command_id',command_id,'actor',actor,'reason',reason,'changes_json',changes_json,'created_at',created_at)";
const PLANNING_ROW_JSON =
  "json_object('id',id,'timezone',timezone,'buffer_minutes',buffer_minutes,'revision',revision,'created_at',created_at,'updated_at',updated_at,'working_hours',json((SELECT COALESCE(json_group_array(json_object('weekday',weekday,'start_time',start_time,'end_time',end_time)),'[]') FROM (SELECT weekday,start_time,end_time FROM planning_working_hours WHERE settings_id=1 ORDER BY weekday,start_time))))";

/** Entities with a revision in entity_versions as of 001-008. Migration 002 added 'reminder'; 009 widens both lists. */
const VERSIONED_ENTITIES = "'task','project','link','duty','reminder'";
const SYNC_ENTITIES = "'task','project','link','duty','reminder','preference','planning_settings','action_log','command_audit'";

function entityVersionsTable(name: string, entities = VERSIONED_ENTITIES): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    entity TEXT NOT NULL CHECK (entity IN (${entities})),
    entity_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    deleted_at TEXT,
    PRIMARY KEY (entity, entity_key)
  )`;
}

function syncFeedTable(name: string, entities = SYNC_ENTITIES): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    seq INTEGER PRIMARY KEY AUTOINCREMENT CHECK (typeof(seq) = 'integer' AND seq BETWEEN 1 AND 9007199254740991),
    epoch INTEGER NOT NULL CHECK (typeof(epoch) = 'integer' AND epoch BETWEEN 0 AND 9007199254740991),
    entity TEXT NOT NULL CHECK (entity IN (${entities})),
    entity_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    operation TEXT NOT NULL CHECK (operation IN ('upsert','delete')),
    row_json TEXT NOT NULL CHECK (json_valid(row_json)),
    deleted_at TEXT,
    recorded_at TEXT NOT NULL
  )`;
}

/**
 * Reminders (docs/worker/reminders.md). task_id has no foreign key: a reminder outlives a
 * deleted task and waits as task_missing. trigger_json is canonical ReminderTrigger JSON.
 */
const REMINDERS_TABLE = `CREATE TABLE IF NOT EXISTS reminders (
    id                    TEXT PRIMARY KEY CHECK (id GLOB 'r_*'),
    title                 TEXT,
    notes                 TEXT,
    task_id               TEXT,
    trigger_json          TEXT NOT NULL CHECK (json_valid(trigger_json) AND json_type(trigger_json) = 'object'),
    status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','acknowledged','cancelled')),
    past_due              TEXT NOT NULL CHECK (past_due IN ('send_now','inbox_only','skip')),
    expires_after_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (typeof(expires_after_minutes) = 'integer' AND expires_after_minutes BETWEEN 1 AND 10080),
    snoozed_until         TEXT,
    snoozed_fire_at       TEXT,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    CHECK ((snoozed_until IS NULL) = (snoozed_fire_at IS NULL)),
    CHECK (task_id IS NOT NULL OR (title IS NOT NULL AND json_extract(trigger_json,'$.kind') = 'at'))
  )`;

/**
 * The inbox: one row per reminder firing the dispatcher handled (docs/worker/reminders.md).
 * Keyed by the time it became due, so a snooze or a moved date is a new firing and a
 * repeated dispatch is not. Local to the workspace: not synced, not exported.
 */
const REMINDER_FIRINGS_TABLE = `CREATE TABLE IF NOT EXISTS reminder_firings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    reminder_id TEXT NOT NULL,
    task_id     TEXT,
    title       TEXT NOT NULL,
    fire_at     TEXT NOT NULL,
    due_at      TEXT NOT NULL,
    outcome     TEXT NOT NULL CHECK (outcome IN ('notify','inbox_only','skipped','missed')),
    created_at  TEXT NOT NULL,
    UNIQUE (reminder_id, due_at)
  )`;

/**
 * Web Push (retired). Kept only so 001 and 004 replay unchanged on a fresh database; 007 drops
 * both tables, because push_deliveries references reminder_firings without a cascade and would
 * block retention pruning of old firings.
 */
const PUSH_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id              TEXT PRIMARY KEY,
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    label           TEXT,
    api_base        TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    last_success_at TEXT,
    disabled_at     TEXT,
    disabled_reason TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS push_deliveries (
    firing_id       INTEGER NOT NULL REFERENCES reminder_firings(id),
    subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id),
    status          TEXT NOT NULL CHECK (status IN ('pending','sent','gone','failed','expired','skipped')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    expires_at      TEXT NOT NULL,
    last_status     INTEGER,
    last_error      TEXT,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (firing_id, subscription_id)
  )`,
  'CREATE INDEX IF NOT EXISTS push_deliveries_pending ON push_deliveries(status, next_attempt_at)',
];

export const WORKSPACE_TABLE_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS projects (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    notes        TEXT,
    kickoff_note TEXT,
    status       TEXT NOT NULL DEFAULT 'active',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS duties (
    id                 TEXT PRIMARY KEY,
    title              TEXT NOT NULL,
    notes              TEXT,
    kickoff_note       TEXT,
    task_type          TEXT NOT NULL DEFAULT 'action',
    project_id         TEXT REFERENCES projects(id),
    rrule              TEXT NOT NULL,
    dtstart            TEXT NOT NULL,
    timezone           TEXT,
    status             TEXT NOT NULL DEFAULT 'active',
    catch_up           TEXT NOT NULL DEFAULT 'next',
    last_spawned_at    TEXT,
    next_occurrence_at TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS duties_next_occurrence_at ON duties(next_occurrence_at)`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    notes         TEXT,
    status        TEXT NOT NULL DEFAULT 'pending',
    due_date      TEXT,
    due_all_day   INTEGER,
    recurrence    TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    defer_until   TEXT,
    defer_kind    TEXT NOT NULL DEFAULT 'none',
    task_type     TEXT NOT NULL DEFAULT 'action',
    project_id    TEXT REFERENCES projects(id),
    kickoff_note  TEXT,
    session_log   TEXT,
    focused_until TEXT,
    duty_id       TEXT REFERENCES duties(id),
    occurrence_at TEXT,
    available_from TEXT CHECK (available_from IS NULL OR (json_valid(available_from) AND json_type(available_from) = 'object')),
    deadline      TEXT CHECK (deadline IS NULL OR (json_valid(deadline) AND json_type(deadline) = 'object')),
    parent_id     TEXT,
    position      REAL CHECK (position IS NULL OR (typeof(position) IN ('integer','real') AND position = position))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tasks_duty_occurrence ON tasks(duty_id, occurrence_at)`,
  `CREATE INDEX IF NOT EXISTS tasks_legacy_recurrence ON tasks(id) WHERE status = 'pending' AND recurrence IS NOT NULL AND duty_id IS NULL`,
  `CREATE TABLE IF NOT EXISTS task_links (
    from_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    to_task_id   TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    link_type    TEXT NOT NULL,
    PRIMARY KEY (from_task_id, to_task_id, link_type)
  )`,
  REMINDERS_TABLE,
  `CREATE INDEX IF NOT EXISTS reminders_task_id ON reminders(task_id)`,
  REMINDER_FIRINGS_TABLE,
  `CREATE INDEX IF NOT EXISTS reminder_firings_due ON reminder_firings(due_at)`,
  ...PUSH_STATEMENTS,
  `CREATE TABLE IF NOT EXISTS user_preferences (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS action_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_name  TEXT NOT NULL,
    task_id    TEXT,
    duty_id    TEXT,
    title      TEXT NOT NULL,
    detail     TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS planning_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    timezone TEXT NOT NULL,
    buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (typeof(buffer_minutes) = 'integer' AND buffer_minutes BETWEEN 0 AND 1440),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0 AND revision <= 9007199254740991),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS planning_working_hours (
    settings_id INTEGER NOT NULL REFERENCES planning_settings(id) ON DELETE CASCADE CHECK (settings_id = 1),
    weekday INTEGER NOT NULL CHECK (typeof(weekday) = 'integer' AND weekday BETWEEN 1 AND 7),
    start_time TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND start_time < '24:00'),
    end_time TEXT NOT NULL CHECK (end_time GLOB '[0-2][0-9]:[0-5][0-9]' AND end_time < '24:00' AND end_time > start_time),
    PRIMARY KEY (settings_id, weekday, start_time)
  )`,
  `CREATE TABLE IF NOT EXISTS command_receipts (
    command_id TEXT PRIMARY KEY NOT NULL,
    payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
    result_json TEXT NOT NULL CHECK (json_valid(result_json)),
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS command_audit (
    command_id TEXT PRIMARY KEY NOT NULL REFERENCES command_receipts(command_id),
    actor TEXT NOT NULL CHECK (actor IN ('user','llm','import','system')),
    reason TEXT,
    changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS change_feed (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    command_id TEXT NOT NULL REFERENCES command_receipts(command_id),
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    operation TEXT NOT NULL CHECK (operation IN ('upsert','delete')),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    created_at TEXT NOT NULL,
    CHECK ((entity = 'planning_settings' AND entity_id = 'workspace') OR (entity = 'task' AND entity_id GLOB 't_*') OR (entity = 'project' AND entity_id GLOB 'p_*') OR (entity = 'duty' AND entity_id GLOB 'd_*') OR (entity = 'link' AND CASE WHEN json_valid(entity_id) THEN json_type(entity_id) = 'array' AND json_array_length(entity_id) = 3 AND json_type(entity_id,'$[0]') = 'text' AND json_extract(entity_id,'$[0]') GLOB 't_*' AND json_type(entity_id,'$[1]') = 'text' AND json_extract(entity_id,'$[1]') GLOB 't_*' AND json_type(entity_id,'$[2]') = 'text' AND json_extract(entity_id,'$[2]') IN ('blocks','related') ELSE 0 END))
  )`,
  `CREATE INDEX IF NOT EXISTS change_feed_entity ON change_feed(entity, entity_id, seq)`,
  `CREATE TABLE IF NOT EXISTS workspace_versions (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    structural_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(structural_revision) = 'integer' AND structural_revision BETWEEN 0 AND 9007199254740991)
  )`,
  `INSERT OR IGNORE INTO workspace_versions (id, structural_revision) VALUES (1, 0)`,
  entityVersionsTable('entity_versions'),
  `CREATE TABLE IF NOT EXISTS sync_metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch INTEGER NOT NULL DEFAULT 0 CHECK (typeof(epoch) = 'integer' AND epoch BETWEEN 0 AND 9007199254740991),
    watermark INTEGER NOT NULL DEFAULT 0 CHECK (typeof(watermark) = 'integer' AND watermark BETWEEN 0 AND 9007199254740991),
    retention_floor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(retention_floor) = 'integer' AND retention_floor BETWEEN 0 AND watermark)
  )`,
  `INSERT INTO sync_metadata(id) SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM sync_metadata)`,
  `CREATE TABLE IF NOT EXISTS sync_aux_versions (
    entity TEXT NOT NULL CHECK (entity IN ('preference','planning_settings','action_log','command_audit')),
    entity_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    deleted_at TEXT,
    PRIMARY KEY(entity,entity_key)
  )`,
  syncFeedTable('sync_feed'),
  `CREATE INDEX IF NOT EXISTS sync_feed_entity ON sync_feed(entity,entity_key,seq)`,
];

function entityVersionTriggers(table: string, entity: 'task' | 'project' | 'duty' | 'reminder' | 'tag' | 'filter'): string[] {
  return [
    `CREATE TRIGGER IF NOT EXISTS ${table}_immutable_identity BEFORE UPDATE ON ${table}
     WHEN OLD.id IS NOT NEW.id
     BEGIN
       SELECT RAISE(ABORT, 'Entity identity is immutable; delete/create explicitly.');
     END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_version_insert AFTER INSERT ON ${table}
     BEGIN
       SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
       WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
         OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='${entity}' AND entity_key=NEW.id AND revision >= 9007199254740991);
       INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
       VALUES('${entity}',NEW.id,1,NULL)
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
       UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
     END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_version_update AFTER UPDATE ON ${table}
     BEGIN
       SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
       WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
         OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='${entity}' AND entity_key=NEW.id AND revision >= 9007199254740991);
       INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
       VALUES('${entity}',NEW.id,1,NULL)
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
       UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
     END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_version_delete AFTER DELETE ON ${table}
     BEGIN
       SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
       WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
         OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='${entity}' AND entity_key=OLD.id AND revision >= 9007199254740991);
       INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
       VALUES('${entity}',OLD.id,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
       UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
     END`,
  ];
}

function syncEntityTriggers(
  ledger: 'entity_versions' | 'sync_aux_versions',
  entity: string,
  table: string,
  keyExpr: string,
  rowJsonExpr: string,
): string[] {
  return (['insert', 'update'] as const).map(op => {
    const suffix = op === 'insert' ? 'insert' : 'update';
    const event = op === 'insert' ? 'INSERT' : 'UPDATE';
    return `CREATE TRIGGER IF NOT EXISTS sync_${entity}_${suffix} AFTER ${event} ON ${ledger}
      WHEN NEW.entity='${entity}'
      BEGIN
        SELECT RAISE(ABORT,'Sync metadata missing or live source row missing.')
        WHERE NOT EXISTS(SELECT 1 FROM sync_metadata WHERE id=1)
          OR (NEW.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM ${table} WHERE ${keyExpr}=NEW.entity_key));
        INSERT INTO sync_feed(epoch,entity,entity_key,revision,operation,row_json,deleted_at,recorded_at)
        VALUES((SELECT epoch FROM sync_metadata WHERE id=1),NEW.entity,NEW.entity_key,NEW.revision,
          CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END,
          CASE WHEN NEW.deleted_at IS NULL THEN (SELECT ${rowJsonExpr} FROM ${table} WHERE ${keyExpr}=NEW.entity_key) ELSE 'null' END,
          NEW.deleted_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END`;
  });
}

function syncAuxSourceTriggers(table: string, entity: string, keyNew: string, keyOld: string): string[] {
  return [
    `CREATE TRIGGER IF NOT EXISTS ${table}_sync_identity BEFORE UPDATE ON ${table}
     WHEN ${keyNew} IS NOT ${keyOld}
     BEGIN SELECT RAISE(ABORT,'Sync source identity is immutable.'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_sync_insert AFTER INSERT ON ${table}
     BEGIN
       SELECT RAISE(ABORT,'Sync revision exhausted.')
       WHERE EXISTS(SELECT 1 FROM sync_aux_versions WHERE entity='${entity}' AND entity_key=${keyNew} AND revision >= 9007199254740991);
       INSERT INTO sync_aux_versions(entity,entity_key,revision,deleted_at) VALUES('${entity}',${keyNew},1,NULL)
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=sync_aux_versions.revision+1,deleted_at=excluded.deleted_at;
     END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_sync_update AFTER UPDATE ON ${table}
     BEGIN
       SELECT RAISE(ABORT,'Sync revision exhausted.')
       WHERE EXISTS(SELECT 1 FROM sync_aux_versions WHERE entity='${entity}' AND entity_key=${keyNew} AND revision >= 9007199254740991);
       INSERT INTO sync_aux_versions(entity,entity_key,revision,deleted_at) VALUES('${entity}',${keyNew},1,NULL)
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=sync_aux_versions.revision+1,deleted_at=excluded.deleted_at;
     END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_sync_delete AFTER DELETE ON ${table}
     BEGIN
       SELECT RAISE(ABORT,'Sync revision exhausted.')
       WHERE EXISTS(SELECT 1 FROM sync_aux_versions WHERE entity='${entity}' AND entity_key=${keyOld} AND revision >= 9007199254740991);
       INSERT INTO sync_aux_versions(entity,entity_key,revision,deleted_at) VALUES('${entity}',${keyOld},1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=sync_aux_versions.revision+1,deleted_at=excluded.deleted_at;
     END`,
  ];
}

interface TriggerRowJson { task: string; project: string; duty: string }

const triggerStatements = (rows: TriggerRowJson): readonly string[] => [
  ...entityVersionTriggers('tasks', 'task'),
  ...entityVersionTriggers('projects', 'project'),
  `CREATE TRIGGER IF NOT EXISTS task_links_immutable_identity BEFORE UPDATE ON task_links
   WHEN OLD.from_task_id IS NOT NEW.from_task_id OR OLD.to_task_id IS NOT NEW.to_task_id OR OLD.link_type IS NOT NEW.link_type
   BEGIN
     SELECT RAISE(ABORT, 'Entity identity is immutable; delete/create explicitly.');
   END`,
  `CREATE TRIGGER IF NOT EXISTS task_links_version_insert AFTER INSERT ON task_links
   BEGIN
     SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
     WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
       OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='link' AND entity_key=json_array(NEW.from_task_id,NEW.to_task_id,NEW.link_type) AND revision >= 9007199254740991);
     INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
     VALUES('link',json_array(NEW.from_task_id,NEW.to_task_id,NEW.link_type),1,NULL)
     ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
     UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS task_links_version_update AFTER UPDATE ON task_links
   BEGIN
     SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
     WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
       OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='link' AND entity_key=json_array(NEW.from_task_id,NEW.to_task_id,NEW.link_type) AND revision >= 9007199254740991);
     INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
     VALUES('link',json_array(NEW.from_task_id,NEW.to_task_id,NEW.link_type),1,NULL)
     ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
     UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS task_links_version_delete AFTER DELETE ON task_links
   BEGIN
     SELECT RAISE(ABORT, 'Revision exhausted or workspace version missing.')
     WHERE NOT EXISTS (SELECT 1 FROM workspace_versions WHERE id=1 AND structural_revision < 9007199254740991)
       OR EXISTS (SELECT 1 FROM entity_versions WHERE entity='link' AND entity_key=json_array(OLD.from_task_id,OLD.to_task_id,OLD.link_type) AND revision >= 9007199254740991);
     INSERT INTO entity_versions(entity,entity_key,revision,deleted_at)
     VALUES('link',json_array(OLD.from_task_id,OLD.to_task_id,OLD.link_type),1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(entity,entity_key) DO UPDATE SET revision=entity_versions.revision+1,deleted_at=excluded.deleted_at;
     UPDATE workspace_versions SET structural_revision=structural_revision+1 WHERE id=1;
   END`,
  ...entityVersionTriggers('duties', 'duty'),
  ...entityVersionTriggers('reminders', 'reminder'),
  `CREATE TRIGGER IF NOT EXISTS sync_feed_capacity BEFORE INSERT ON sync_feed
   BEGIN
     SELECT RAISE(ABORT,'Sync sequence exhausted or metadata missing.')
     WHERE NOT EXISTS(SELECT 1 FROM sync_metadata WHERE id=1 AND watermark < 9007199254740991 AND epoch=NEW.epoch)
       OR EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='sync_feed' AND seq >= 9007199254740991)
       OR (NEW.seq != -1 AND (typeof(NEW.seq) != 'integer' OR NEW.seq <= (SELECT watermark FROM sync_metadata WHERE id=1) OR NEW.seq > 9007199254740991))
       OR NEW.revision < 0 OR NEW.revision > 9007199254740991 OR typeof(NEW.revision) != 'integer'
       OR NOT json_valid(NEW.row_json)
       OR (NEW.operation='upsert' AND (NEW.deleted_at IS NOT NULL OR json_type(NEW.row_json) != 'object'))
       OR (NEW.operation='delete' AND (NEW.deleted_at IS NULL OR NEW.row_json != 'null'));
   END`,
  `CREATE TRIGGER IF NOT EXISTS sync_feed_watermark AFTER INSERT ON sync_feed
   BEGIN
     UPDATE sync_metadata SET watermark=MAX(watermark,NEW.seq) WHERE id=1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS sync_feed_retention AFTER DELETE ON sync_feed
   BEGIN
     UPDATE sync_metadata SET retention_floor=MAX(retention_floor,OLD.seq) WHERE id=1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS sync_feed_immutable BEFORE UPDATE ON sync_feed
   BEGIN SELECT RAISE(ABORT,'Sync history is immutable.'); END`,
  `CREATE TRIGGER IF NOT EXISTS sync_metadata_singleton BEFORE INSERT ON sync_metadata
   WHEN EXISTS(SELECT 1 FROM sync_metadata)
   BEGIN SELECT RAISE(ABORT,'Sync metadata cannot be replaced.'); END`,
  `CREATE TRIGGER IF NOT EXISTS sync_metadata_monotonic BEFORE UPDATE ON sync_metadata
   WHEN NEW.id IS NOT OLD.id OR NEW.epoch < OLD.epoch OR NEW.watermark < OLD.watermark OR NEW.retention_floor < OLD.retention_floor
   BEGIN SELECT RAISE(ABORT,'Sync metadata must be monotonic.'); END`,
  `CREATE TRIGGER IF NOT EXISTS sync_metadata_retained BEFORE DELETE ON sync_metadata
   BEGIN SELECT RAISE(ABORT,'Sync metadata must be retained.'); END`,
  `CREATE TRIGGER IF NOT EXISTS sync_aux_identity BEFORE UPDATE ON sync_aux_versions
   WHEN NEW.entity IS NOT OLD.entity OR NEW.entity_key IS NOT OLD.entity_key OR NEW.revision <= OLD.revision
   BEGIN SELECT RAISE(ABORT,'Sync identity is immutable and revision must advance.'); END`,
  `CREATE TRIGGER IF NOT EXISTS sync_aux_retained BEFORE DELETE ON sync_aux_versions
   BEGIN SELECT RAISE(ABORT,'Sync revisions must be retained.'); END`,
  ...syncEntityTriggers('entity_versions', 'task', 'tasks', 'id', rows.task),
  ...syncEntityTriggers('entity_versions', 'project', 'projects', 'id', rows.project),
  ...syncEntityTriggers('entity_versions', 'link', 'task_links', 'json_array(from_task_id,to_task_id,link_type)', LINK_ROW_JSON),
  ...syncEntityTriggers('entity_versions', 'duty', 'duties', 'id', rows.duty),
  ...syncEntityTriggers('entity_versions', 'reminder', 'reminders', 'id', REMINDER_ROW_JSON),
  ...syncEntityTriggers('sync_aux_versions', 'preference', 'user_preferences', 'key', PREF_ROW_JSON),
  ...syncEntityTriggers('sync_aux_versions', 'action_log', 'action_log', 'CAST(id AS TEXT)', LOG_ROW_JSON),
  ...syncEntityTriggers('sync_aux_versions', 'command_audit', 'command_audit', 'command_id', AUDIT_ROW_JSON),
  ...syncEntityTriggers('sync_aux_versions', 'planning_settings', 'planning_settings', "'workspace'", PLANNING_ROW_JSON),
  ...syncAuxSourceTriggers('user_preferences', 'preference', 'NEW.key', 'OLD.key'),
  ...syncAuxSourceTriggers('action_log', 'action_log', 'CAST(NEW.id AS TEXT)', 'CAST(OLD.id AS TEXT)'),
  ...syncAuxSourceTriggers('command_audit', 'command_audit', 'NEW.command_id', 'OLD.command_id'),
  ...syncAuxSourceTriggers('planning_settings', 'planning_settings', "'workspace'", "'workspace'").map((sql, i) =>
    i === 0
      ? `CREATE TRIGGER IF NOT EXISTS planning_settings_sync_identity BEFORE UPDATE ON planning_settings
         WHEN NEW.id IS NOT OLD.id
         BEGIN SELECT RAISE(ABORT,'Sync source identity is immutable.'); END`
      : sql,
  ),
  ...(['insert', 'update', 'delete'] as const).map(
    op => `CREATE TRIGGER IF NOT EXISTS planning_hours_sync_${op} AFTER ${op.toUpperCase()} ON planning_working_hours
     BEGIN
       SELECT RAISE(ABORT,'Sync revision exhausted.')
       WHERE EXISTS(SELECT 1 FROM sync_aux_versions WHERE entity='planning_settings' AND entity_key='workspace' AND revision >= 9007199254740991);
       INSERT INTO sync_aux_versions(entity,entity_key,revision,deleted_at)
       VALUES('planning_settings','workspace',1,CASE WHEN EXISTS(SELECT 1 FROM planning_settings WHERE id=1) THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ','now') END)
       ON CONFLICT(entity,entity_key) DO UPDATE SET revision=sync_aux_versions.revision+1,deleted_at=excluded.deleted_at;
     END`,
  ),
];

/** The triggers migrations 001-008 create. 009 replaces them with WORKSPACE_TRIGGER_STATEMENTS. */
export const BASELINE_TRIGGER_STATEMENTS = triggerStatements({ task: TASK_ROW_JSON, project: PROJECT_ROW_JSON, duty: DUTY_ROW_JSON });

const triggerNames = (statements: readonly string[]): readonly string[] => statements.map(stmt => {
  const match = /CREATE TRIGGER IF NOT EXISTS (\S+)/.exec(stmt);
  if (!match) throw new Error(`Invalid trigger statement: ${stmt}`);
  return match[1]!;
});

const BASELINE_TRIGGER_NAMES = triggerNames(BASELINE_TRIGGER_STATEMENTS);

export interface WorkspaceMigration {
  id: string;
  statements: readonly string[];
}

/**
 * SQLite cannot widen a CHECK in place, so these two tables are copied into new ones that allow more
 * entities, keeping every row and the feed's AUTOINCREMENT counter (the rename carries its
 * sqlite_sequence row). Triggers must be dropped first and recreated after.
 */
function rebuildSyncTables(suffix: string, versionedEntities: string, syncEntities: string): string[] {
  const versions = `entity_versions_${suffix}`;
  const feed = `sync_feed_${suffix}`;
  return [
    entityVersionsTable(versions, versionedEntities),
    `INSERT INTO ${versions}(entity,entity_key,revision,deleted_at) SELECT entity,entity_key,revision,deleted_at FROM entity_versions`,
    'DROP TABLE entity_versions',
    `ALTER TABLE ${versions} RENAME TO entity_versions`,
    syncFeedTable(feed, syncEntities),
    `INSERT INTO ${feed}(seq,epoch,entity,entity_key,revision,operation,row_json,deleted_at,recorded_at) SELECT seq,epoch,entity,entity_key,revision,operation,row_json,deleted_at,recorded_at FROM sync_feed`,
    `UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='sync_feed'),0)) WHERE name='${feed}'`,
    `INSERT INTO sqlite_sequence(name,seq) SELECT '${feed}',seq FROM sqlite_sequence WHERE name='sync_feed' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='${feed}')`,
    'DROP TABLE sync_feed',
    `ALTER TABLE ${feed} RENAME TO sync_feed`,
    'CREATE INDEX IF NOT EXISTS sync_feed_entity ON sync_feed(entity,entity_key,seq)',
  ];
}

/**
 * 002 adds reminders. SQLite cannot widen a CHECK in place, so entity_versions and sync_feed
 * are rebuilt with 'reminder' allowed, keeping every row and the feed's AUTOINCREMENT counter
 * (the rename carries its sqlite_sequence row). Triggers are dropped first and recreated from
 * the current set. On a database created after this change, 001 already made the new shapes
 * and this rebuild copies them unchanged.
 */
const REMINDERS_MIGRATION: readonly string[] = [
  ...BASELINE_TRIGGER_NAMES.map(name => `DROP TRIGGER IF EXISTS ${name}`),
  ...rebuildSyncTables('002', VERSIONED_ENTITIES, SYNC_ENTITIES),
  REMINDERS_TABLE,
  'CREATE INDEX IF NOT EXISTS reminders_task_id ON reminders(task_id)',
  ...BASELINE_TRIGGER_STATEMENTS,
];

const OAUTH_AND_QUOTA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id     TEXT PRIMARY KEY,
    client_name   TEXT NOT NULL,
    redirect_uris TEXT NOT NULL CHECK (json_valid(redirect_uris)),
    created_at    INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_codes (
    code           TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    expires_at     INTEGER NOT NULL,
    scope          TEXT NOT NULL DEFAULT 'mcp'
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('access','refresh')),
    client_id  TEXT NOT NULL,
    scope      TEXT NOT NULL,
    family_id  TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens(family_id)',
  'CREATE INDEX IF NOT EXISTS oauth_tokens_expires ON oauth_tokens(expires_at)',
  `CREATE TABLE IF NOT EXISTS quick_add_quota (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    day  TEXT NOT NULL,
    used INTEGER NOT NULL
  )`,
];

const DROP_PUSH_STATEMENTS: readonly string[] = [
  'DROP TABLE IF EXISTS push_deliveries',
  'DROP TABLE IF EXISTS push_subscriptions',
];

const RECREATE_TRIGGERS: readonly string[] = [
  ...BASELINE_TRIGGER_NAMES.map(name => `DROP TRIGGER IF EXISTS ${name}`),
  ...BASELINE_TRIGGER_STATEMENTS,
];

const LEGACY_INVALID_ROWS_TABLE = `CREATE TABLE IF NOT EXISTS legacy_invalid_rows (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    migration   TEXT NOT NULL,
    entity      TEXT NOT NULL,
    entity_key  TEXT NOT NULL,
    reason      TEXT NOT NULL,
    row_json    TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  )`;

interface LegacyRule {
  readonly reason: string;
  /** Matches rows (in the pre-008 table) that would violate a 008 constraint. */
  readonly where: string;
  /** Repairs matching rows in place; omit to delete them instead. */
  readonly set?: string;
}

/**
 * Pre-008 tables had no enum, ID-prefix, non-blank or cross-column CHECKs, so legacy rows may break
 * them. Copying such rows would abort the migration and leave the workspace unable to start. For
 * each rule the original row is first saved to legacy_invalid_rows, then repaired in place (or
 * deleted when there is no safe repair). Captures all run before any repair so each row is saved
 * exactly as it was.
 */
function legacyRepairStatements(
  entity: string,
  table: string,
  keyExpr: string,
  columns: readonly string[],
  rules: readonly LegacyRule[],
): { capture: string[]; repair: string[] } {
  const json = `json_object(${columns.map(c => `'${c}', ${c}`).join(', ')})`;
  const capture = rules.map(
    r =>
      `INSERT INTO legacy_invalid_rows(migration,entity,entity_key,reason,row_json,recorded_at) SELECT '008_strict_domain_tables','${entity}',${keyExpr},'${r.reason}',${json},strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM ${table} WHERE ${r.where}`,
  );
  const repair = rules.map(r => (r.set ? `UPDATE ${table} SET ${r.set} WHERE ${r.where}` : `DELETE FROM ${table} WHERE ${r.where}`));
  return { capture, repair };
}

const BLANK = (col: string): string => `COALESCE(length(trim(${col}, ' ' || char(9,10,11,12,13,160))),0) = 0`;
const EPOCH = "'1970-01-01T00:00:00.000Z'";
const NOT_IN = (col: string, values: string): string => `${col} IS NULL OR ${col} NOT IN (${values})`;

const PROJECT_COLUMNS = ['id', 'title', 'notes', 'kickoff_note', 'status', 'created_at', 'updated_at'];
const DUTY_COLUMNS = ['id', 'title', 'notes', 'kickoff_note', 'task_type', 'project_id', 'rrule', 'dtstart', 'timezone', 'status', 'catch_up', 'last_spawned_at', 'next_occurrence_at', 'created_at', 'updated_at'];
const TASK_COLUMNS = ['id', 'title', 'notes', 'status', 'due_date', 'due_all_day', 'recurrence', 'created_at', 'updated_at', 'defer_until', 'defer_kind', 'task_type', 'project_id', 'kickoff_note', 'session_log', 'focused_until', 'duty_id', 'occurrence_at', 'available_from', 'deadline', 'parent_id', 'position'];
const REMINDER_COLUMNS = ['id', 'title', 'notes', 'task_id', 'trigger_json', 'status', 'past_due', 'expires_after_minutes', 'snoozed_until', 'snoozed_fire_at', 'created_at', 'updated_at'];

const timestampRules = (stamp: string): LegacyRule[] => [
  { reason: 'created_at blank', where: `COALESCE(length(created_at),0) = 0`, set: `created_at = COALESCE(NULLIF(updated_at,''), ${EPOCH})` },
  { reason: 'updated_at blank', where: `COALESCE(length(updated_at),0) = 0`, set: `updated_at = created_at` },
].map(r => ({ ...r, reason: `${stamp}: ${r.reason}` }));

const PROJECT_RULES: LegacyRule[] = [
  { reason: 'id missing p_ prefix', where: "id NOT GLOB 'p_*'" },
  { reason: 'title blank', where: BLANK('title'), set: "title = 'Untitled'" },
  { reason: 'status invalid', where: NOT_IN('status', "'active','archived'"), set: "status = 'archived'" },
  ...timestampRules('project'),
];
const DUTY_RULES: LegacyRule[] = [
  ...timestampRules('duty'),
  { reason: 'id missing d_ prefix', where: "id NOT GLOB 'd_*'" },
  { reason: 'rrule blank', where: BLANK('rrule') },
  { reason: 'title blank', where: BLANK('title'), set: "title = 'Untitled'" },
  { reason: 'task_type invalid', where: NOT_IN('task_type', "'action','plan'"), set: "task_type = 'action'" },
  { reason: 'status invalid', where: NOT_IN('status', "'active','paused','ended'"), set: "status = 'paused'" },
  { reason: 'catch_up invalid', where: NOT_IN('catch_up', "'next','all'"), set: "catch_up = 'next'" },
  { reason: 'dtstart blank', where: 'COALESCE(length(dtstart),0) = 0', set: 'dtstart = created_at' },
  { reason: 'ended with next_occurrence_at', where: "status = 'ended' AND next_occurrence_at IS NOT NULL", set: 'next_occurrence_at = NULL' },
];
const TASK_RULES: LegacyRule[] = [
  { reason: 'id missing t_ prefix', where: "id NOT GLOB 't_*'" },
  { reason: 'title blank', where: BLANK('title'), set: "title = 'Untitled'" },
  { reason: 'status invalid', where: NOT_IN('status', "'pending','done'"), set: "status = 'pending'" },
  { reason: 'task_type invalid', where: NOT_IN('task_type', "'action','plan'"), set: "task_type = 'action'" },
  { reason: 'defer_kind invalid', where: NOT_IN('defer_kind', "'none','until','someday'"), set: "defer_kind = 'none'" },
  { reason: 'due_all_day not 0/1', where: 'due_all_day IS NOT NULL AND (typeof(due_all_day) != \'integer\' OR due_all_day NOT IN (0, 1))', set: 'due_all_day = CASE WHEN due_all_day = 0 THEN 0 ELSE 1 END' },
  { reason: 'defer_until without until kind', where: "defer_kind != 'until' AND defer_until IS NOT NULL", set: 'defer_until = NULL' },
  { reason: 'until kind without defer_until', where: "defer_kind = 'until' AND defer_until IS NULL", set: "defer_kind = 'none'" },
  { reason: 'done task still deferred or focused', where: "status = 'done' AND (defer_kind != 'none' OR defer_until IS NOT NULL OR focused_until IS NOT NULL)", set: "defer_kind = 'none', defer_until = NULL, focused_until = NULL" },
  { reason: 'deferred task focused', where: "defer_kind != 'none' AND focused_until IS NOT NULL", set: 'focused_until = NULL' },
  { reason: 'duty_id and occurrence_at disagree', where: '(duty_id IS NULL) != (occurrence_at IS NULL)', set: 'duty_id = NULL, occurrence_at = NULL' },
  { reason: 'parent_id invalid', where: "parent_id IS NOT NULL AND (parent_id NOT GLOB 't_*' OR parent_id = id)", set: 'parent_id = NULL' },
  { reason: 'position not finite', where: 'position IS NOT NULL AND (position <= -9e999 OR position >= 9e999)', set: 'position = NULL' },
  ...timestampRules('task'),
];
const REMINDER_RULES: LegacyRule[] = [
  { reason: 'id missing r_ prefix', where: "id NOT GLOB 'r_*'" },
  { reason: 'task_id missing t_ prefix', where: "task_id IS NOT NULL AND task_id NOT GLOB 't_*'" },
  { reason: 'trigger_json not an object', where: "NOT json_valid(trigger_json) OR json_type(trigger_json) != 'object'" },
  { reason: 'standalone reminder without title or at trigger', where: "task_id IS NULL AND (COALESCE(length(trim(title, ' ' || char(9,10,11,12,13,160))),0) = 0 OR json_extract(trigger_json,'$.kind') IS NOT 'at')" },
  { reason: 'title blank', where: "title IS NOT NULL AND COALESCE(length(trim(title, ' ' || char(9,10,11,12,13,160))),0) = 0", set: 'title = NULL' },
  { reason: 'status invalid', where: NOT_IN('status', "'active','paused','acknowledged','cancelled'"), set: "status = 'cancelled'" },
  { reason: 'past_due invalid', where: NOT_IN('past_due', "'send_now','inbox_only','skip'"), set: "past_due = 'skip'" },
  { reason: 'expires_after_minutes out of range', where: "typeof(expires_after_minutes) != 'integer' OR expires_after_minutes NOT BETWEEN 1 AND 10080", set: "expires_after_minutes = 1440" },
  { reason: 'snooze columns disagree', where: '(snoozed_until IS NULL) != (snoozed_fire_at IS NULL)', set: 'snoozed_until = NULL, snoozed_fire_at = NULL' },
  ...timestampRules('reminder'),
];
const LINK_RULES: LegacyRule[] = [
  { reason: 'link_type invalid', where: NOT_IN('link_type', "'blocks','related'") },
  { reason: 'blocks self-link', where: "link_type = 'blocks' AND from_task_id = to_task_id" },
  { reason: 'endpoint missing', where: "from_task_id NOT IN (SELECT id FROM tasks WHERE id GLOB 't_*') OR to_task_id NOT IN (SELECT id FROM tasks WHERE id GLOB 't_*')" },
];

const projectFixes = legacyRepairStatements('project', 'projects', 'id', PROJECT_COLUMNS, PROJECT_RULES);
const dutyFixes = legacyRepairStatements('duty', 'duties', 'id', DUTY_COLUMNS, DUTY_RULES);
const taskFixes = legacyRepairStatements('task', 'tasks', 'id', TASK_COLUMNS, TASK_RULES);
const reminderFixes = legacyRepairStatements('reminder', 'reminders', 'id', REMINDER_COLUMNS, REMINDER_RULES);
const linkFixes = legacyRepairStatements('task_link', 'task_links', "from_task_id || '>' || to_task_id || ':' || COALESCE(link_type,'')", ['from_task_id', 'to_task_id', 'link_type'], LINK_RULES);

const LEGACY_INVALID_ROW_STATEMENTS: readonly string[] = [
  LEGACY_INVALID_ROWS_TABLE,
  ...projectFixes.capture,
  ...dutyFixes.capture,
  ...taskFixes.capture,
  ...reminderFixes.capture,
  ...linkFixes.capture,
  // Detach references to rows about to be deleted (or already dangling) before deleting them.
  "UPDATE duties SET project_id = NULL WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects WHERE id GLOB 'p_*')",
  "UPDATE tasks SET project_id = NULL WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects WHERE id GLOB 'p_*')",
  "UPDATE tasks SET duty_id = NULL, occurrence_at = NULL WHERE duty_id IS NOT NULL AND duty_id NOT IN (SELECT id FROM duties WHERE id GLOB 'd_*' AND COALESCE(length(trim(rrule, ' ' || char(9,10,11,12,13,160))),0) > 0)",
  ...linkFixes.repair,
  ...projectFixes.repair,
  ...dutyFixes.repair,
  ...taskFixes.repair,
  ...reminderFixes.repair,
  // Deleting a task for a bad id can strand links that were valid when captured.
  "DELETE FROM task_links WHERE from_task_id NOT IN (SELECT id FROM tasks) OR to_task_id NOT IN (SELECT id FROM tasks)",
];

/**
 * 008 rebuilds the 5 core domain tables with STRICT typing and CHECK constraints for enums,
 * ID prefixes, non-blank required text, finite position, and cross-column invariants.
 * Triggers are dropped first so copying/dropping/renaming does not emit sync feed entries or
 * advance entity revisions. Copy runs parent-to-child, drop runs child-to-parent, and rename
 * runs parent-to-child so FOREIGN KEY constraints remain valid with PRAGMA foreign_keys = ON.
 * Related self-links remain permitted for legacy restore round-trips.
 * Legacy rows that would violate the new constraints are saved to legacy_invalid_rows and then
 * repaired or removed first, so the copy can never abort the migration.
 */
const STRICT_DOMAIN_TABLES_MIGRATION: readonly string[] = [
  ...BASELINE_TRIGGER_NAMES.map(name => `DROP TRIGGER IF EXISTS ${name}`),
  ...LEGACY_INVALID_ROW_STATEMENTS,
  `CREATE TABLE projects_008 (
    id           TEXT PRIMARY KEY CHECK (id GLOB 'p_*'),
    title        TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9,10,11,12,13,160))) > 0),
    notes        TEXT,
    kickoff_note TEXT,
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
    created_at   TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at   TEXT NOT NULL CHECK (length(updated_at) > 0)
  ) STRICT`,
  `CREATE TABLE duties_008 (
    id                 TEXT PRIMARY KEY CHECK (id GLOB 'd_*'),
    title              TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9,10,11,12,13,160))) > 0),
    notes              TEXT,
    kickoff_note       TEXT,
    task_type          TEXT NOT NULL DEFAULT 'action' CHECK (task_type IN ('action','plan')),
    project_id         TEXT REFERENCES projects_008(id),
    rrule              TEXT NOT NULL CHECK (length(trim(rrule, ' ' || char(9,10,11,12,13,160))) > 0),
    dtstart            TEXT NOT NULL CHECK (length(dtstart) > 0),
    timezone           TEXT,
    status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','ended')),
    catch_up           TEXT NOT NULL DEFAULT 'next' CHECK (catch_up IN ('next','all')),
    last_spawned_at    TEXT,
    next_occurrence_at TEXT,
    created_at         TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at         TEXT NOT NULL CHECK (length(updated_at) > 0),
    CHECK (status != 'ended' OR next_occurrence_at IS NULL)
  ) STRICT`,
  `CREATE TABLE tasks_008 (
    id             TEXT PRIMARY KEY CHECK (id GLOB 't_*'),
    title          TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9,10,11,12,13,160))) > 0),
    notes          TEXT,
    status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done')),
    due_date       TEXT,
    due_all_day    INTEGER CHECK (due_all_day IS NULL OR due_all_day IN (0, 1)),
    recurrence     TEXT,
    created_at     TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at     TEXT NOT NULL CHECK (length(updated_at) > 0),
    defer_until    TEXT,
    defer_kind     TEXT NOT NULL DEFAULT 'none' CHECK (defer_kind IN ('none','until','someday')),
    task_type      TEXT NOT NULL DEFAULT 'action' CHECK (task_type IN ('action','plan')),
    project_id     TEXT REFERENCES projects_008(id),
    kickoff_note   TEXT,
    session_log    TEXT,
    focused_until  TEXT,
    duty_id        TEXT REFERENCES duties_008(id),
    occurrence_at  TEXT,
    available_from TEXT CHECK (available_from IS NULL OR (json_valid(available_from) AND json_type(available_from) = 'object')),
    deadline       TEXT CHECK (deadline IS NULL OR (json_valid(deadline) AND json_type(deadline) = 'object')),
    parent_id      TEXT CHECK (parent_id IS NULL OR (parent_id GLOB 't_*' AND parent_id != id)),
    position       REAL CHECK (position IS NULL OR (position > -9e999 AND position < 9e999)),
    CHECK ((defer_kind = 'until') = (defer_until IS NOT NULL)),
    CHECK (status != 'done' OR (defer_kind = 'none' AND defer_until IS NULL AND focused_until IS NULL)),
    CHECK (defer_kind = 'none' OR focused_until IS NULL),
    CHECK ((duty_id IS NULL) = (occurrence_at IS NULL))
  ) STRICT`,
  `CREATE TABLE task_links_008 (
    from_task_id TEXT NOT NULL REFERENCES tasks_008(id) ON DELETE CASCADE,
    to_task_id   TEXT NOT NULL REFERENCES tasks_008(id) ON DELETE CASCADE,
    link_type    TEXT NOT NULL CHECK (link_type IN ('blocks','related')),
    PRIMARY KEY (from_task_id, to_task_id, link_type),
    CHECK (link_type != 'blocks' OR from_task_id != to_task_id)
  ) STRICT`,
  `CREATE TABLE reminders_008 (
    id                    TEXT PRIMARY KEY CHECK (id GLOB 'r_*'),
    title                 TEXT CHECK (title IS NULL OR length(trim(title, ' ' || char(9,10,11,12,13,160))) > 0),
    notes                 TEXT,
    task_id               TEXT CHECK (task_id IS NULL OR task_id GLOB 't_*'),
    trigger_json          TEXT NOT NULL CHECK (json_valid(trigger_json) AND json_type(trigger_json) = 'object'),
    status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','acknowledged','cancelled')),
    past_due              TEXT NOT NULL CHECK (past_due IN ('send_now','inbox_only','skip')),
    expires_after_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (expires_after_minutes BETWEEN 1 AND 10080),
    snoozed_until         TEXT,
    snoozed_fire_at       TEXT,
    created_at            TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at            TEXT NOT NULL CHECK (length(updated_at) > 0),
    CHECK ((snoozed_until IS NULL) = (snoozed_fire_at IS NULL)),
    CHECK (task_id IS NOT NULL OR (title IS NOT NULL AND json_extract(trigger_json,'$.kind') = 'at'))
  ) STRICT`,
  'INSERT INTO projects_008(id,title,notes,kickoff_note,status,created_at,updated_at) SELECT id,title,notes,kickoff_note,status,created_at,updated_at FROM projects',
  'INSERT INTO duties_008(id,title,notes,kickoff_note,task_type,project_id,rrule,dtstart,timezone,status,catch_up,last_spawned_at,next_occurrence_at,created_at,updated_at) SELECT id,title,notes,kickoff_note,task_type,project_id,rrule,dtstart,timezone,status,catch_up,last_spawned_at,next_occurrence_at,created_at,updated_at FROM duties',
  'INSERT INTO tasks_008(id,title,notes,status,due_date,due_all_day,recurrence,created_at,updated_at,defer_until,defer_kind,task_type,project_id,kickoff_note,session_log,focused_until,duty_id,occurrence_at,available_from,deadline,parent_id,position) SELECT id,title,notes,status,due_date,due_all_day,recurrence,created_at,updated_at,defer_until,defer_kind,task_type,project_id,kickoff_note,session_log,focused_until,duty_id,occurrence_at,available_from,deadline,parent_id,position FROM tasks',
  'INSERT INTO task_links_008(from_task_id,to_task_id,link_type) SELECT from_task_id,to_task_id,link_type FROM task_links',
  'INSERT INTO reminders_008(id,title,notes,task_id,trigger_json,status,past_due,expires_after_minutes,snoozed_until,snoozed_fire_at,created_at,updated_at) SELECT id,title,notes,task_id,trigger_json,status,past_due,expires_after_minutes,snoozed_until,snoozed_fire_at,created_at,updated_at FROM reminders',
  'DROP TABLE task_links',
  'DROP TABLE tasks',
  'DROP TABLE duties',
  'DROP TABLE projects',
  'DROP TABLE reminders',
  'ALTER TABLE projects_008 RENAME TO projects',
  'ALTER TABLE duties_008 RENAME TO duties',
  'ALTER TABLE tasks_008 RENAME TO tasks',
  'ALTER TABLE task_links_008 RENAME TO task_links',
  'ALTER TABLE reminders_008 RENAME TO reminders',
  'CREATE INDEX IF NOT EXISTS duties_next_occurrence_at ON duties(next_occurrence_at)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS tasks_duty_occurrence ON tasks(duty_id, occurrence_at)',
  "CREATE INDEX IF NOT EXISTS tasks_legacy_recurrence ON tasks(id) WHERE status = 'pending' AND recurrence IS NOT NULL AND duty_id IS NULL",
  'CREATE INDEX IF NOT EXISTS reminders_task_id ON reminders(task_id)',
  ...BASELINE_TRIGGER_STATEMENTS,
];

// Frozen with migration 009, like the row JSON above.
const withColumns = (rowJson: string, columns: readonly string[]): string =>
  `${rowJson.slice(0, -1)}${columns.map(column => `,'${column}',${column}`).join('')})`;
const PLANNING_COLUMNS = ['priority', 'estimate_minutes', 'tag_ids'];
const TAG_ROW_JSON = "json_object('id',id,'title',title,'position',position,'created_at',created_at,'updated_at',updated_at)";
const FILTER_ROW_JSON =
  "json_object('id',id,'title',title,'position',position,'query_json',query_json,'created_at',created_at,'updated_at',updated_at)";

// Frozen: the triggers as migration 009 left them.
const TRIGGER_STATEMENTS_009: readonly string[] = [
  ...triggerStatements({
    task: withColumns(TASK_ROW_JSON, PLANNING_COLUMNS),
    project: withColumns(PROJECT_ROW_JSON, ['parent_id', 'position']),
    duty: withColumns(DUTY_ROW_JSON, PLANNING_COLUMNS),
  }),
  ...entityVersionTriggers('tags', 'tag'),
  ...entityVersionTriggers('saved_filters', 'filter'),
  ...syncEntityTriggers('entity_versions', 'tag', 'tags', 'id', TAG_ROW_JSON),
  ...syncEntityTriggers('entity_versions', 'filter', 'saved_filters', 'id', FILTER_ROW_JSON),
];

// Frozen with migration 011.
const DUTY_TEMPLATE_COLUMNS = ['steps', 'lead_days', 'overlap', 'after_done', 'remind'];
const DUTY_SYNC_TRIGGERS_011 = syncEntityTriggers('entity_versions', 'duty', 'duties', 'id', withColumns(DUTY_ROW_JSON, [...PLANNING_COLUMNS, ...DUTY_TEMPLATE_COLUMNS]));
const DUTY_SYNC_TRIGGER_NAMES = triggerNames(DUTY_SYNC_TRIGGERS_011);

/** The triggers a fully migrated workspace has. */
export const WORKSPACE_TRIGGER_STATEMENTS: readonly string[] = [
  ...TRIGGER_STATEMENTS_009.filter(sql => !DUTY_SYNC_TRIGGER_NAMES.includes(triggerNames([sql])[0]!)),
  ...DUTY_SYNC_TRIGGERS_011,
];
export const WORKSPACE_TRIGGER_NAMES = triggerNames(WORKSPACE_TRIGGER_STATEMENTS);

const POSITION_COLUMN = 'position REAL CHECK (position IS NULL OR (position > -9e999 AND position < 9e999))';
const NON_BLANK_TITLE = "title TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9,10,11,12,13,160))) > 0)";

/**
 * 009 adds subprojects, saved filters, tags, priority and estimates (docs/shared/schema.md). Existing rows
 * are untouched: every new column is null or has a default, so no revision moves and nothing is re-sent.
 * entity_versions and sync_feed are rebuilt as in 002, because their CHECKs must accept the two new entities.
 *
 * projects.parent_id has no foreign key, like tasks.parent_id: a restore inserts rows in document order.
 */
const PROJECTS_TAGS_FILTERS_MIGRATION: readonly string[] = [
  ...BASELINE_TRIGGER_NAMES.map(name => `DROP TRIGGER IF EXISTS ${name}`),
  "ALTER TABLE projects ADD COLUMN parent_id TEXT CHECK (parent_id IS NULL OR (parent_id GLOB 'p_*' AND parent_id != id))",
  `ALTER TABLE projects ADD COLUMN ${POSITION_COLUMN}`,
  'CREATE INDEX IF NOT EXISTS projects_parent_id ON projects(parent_id)',
  ...['tasks', 'duties'].flatMap(table => [
    `ALTER TABLE ${table} ADD COLUMN priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('none','low','normal','high','urgent'))`,
    `ALTER TABLE ${table} ADD COLUMN estimate_minutes INTEGER CHECK (estimate_minutes IS NULL OR estimate_minutes BETWEEN 1 AND 60000)`,
    `ALTER TABLE ${table} ADD COLUMN tag_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tag_ids) AND json_type(tag_ids) = 'array')`,
  ]),
  `CREATE TABLE tags (
    id         TEXT PRIMARY KEY CHECK (id GLOB 'g_*'),
    ${NON_BLANK_TITLE},
    ${POSITION_COLUMN},
    created_at TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at TEXT NOT NULL CHECK (length(updated_at) > 0)
  ) STRICT`,
  `CREATE TABLE saved_filters (
    id         TEXT PRIMARY KEY CHECK (id GLOB 'f_*'),
    ${NON_BLANK_TITLE},
    ${POSITION_COLUMN},
    query_json TEXT NOT NULL CHECK (json_valid(query_json) AND json_type(query_json) = 'object' AND COALESCE(json_type(query_json,'$.version'),'') IN ('integer','real')),
    created_at TEXT NOT NULL CHECK (length(created_at) > 0),
    updated_at TEXT NOT NULL CHECK (length(updated_at) > 0)
  ) STRICT`,
  ...rebuildSyncTables('009', `${VERSIONED_ENTITIES},'tag','filter'`, `${SYNC_ENTITIES},'tag','filter'`),
  ...TRIGGER_STATEMENTS_009,
];

/**
 * 011 gives duties what sets need: steps, notice, what a missed one does, repeating from completion, and reminders
 * (docs/shared/schema.md). Existing rows keep today's behavior: every column has a default or is null, no revision moves
 * and nothing is re-sent. No table is rebuilt; only the two triggers that write a duty's image to the feed are replaced,
 * so that it carries the new columns.
 */
const DUTY_SETS_MIGRATION: readonly string[] = [
  "ALTER TABLE duties ADD COLUMN steps TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(steps) AND json_type(steps) = 'array')",
  'ALTER TABLE duties ADD COLUMN lead_days INTEGER NOT NULL DEFAULT 0 CHECK (lead_days BETWEEN 0 AND 60)',
  "ALTER TABLE duties ADD COLUMN overlap TEXT NOT NULL DEFAULT 'keep' CHECK (overlap IN ('keep','roll'))",
  "ALTER TABLE duties ADD COLUMN after_done TEXT CHECK (after_done IS NULL OR (json_valid(after_done) AND json_type(after_done) = 'object'))",
  "ALTER TABLE duties ADD COLUMN remind TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(remind) AND json_type(remind) = 'array')",
  ...DUTY_SYNC_TRIGGER_NAMES.map(name => `DROP TRIGGER IF EXISTS ${name}`),
  ...DUTY_SYNC_TRIGGERS_011,
];

export const WORKSPACE_MIGRATIONS: readonly WorkspaceMigration[] = [
  {
    id: '001_workspace_baseline',
    statements: [...WORKSPACE_TABLE_STATEMENTS, ...BASELINE_TRIGGER_STATEMENTS],
  },
  { id: '002_reminders', statements: REMINDERS_MIGRATION },
  { id: '003_reminder_firings', statements: [REMINDER_FIRINGS_TABLE, 'CREATE INDEX IF NOT EXISTS reminder_firings_due ON reminder_firings(due_at)'] },
  { id: '004_push', statements: PUSH_STATEMENTS },
  { id: '005_oauth_and_quota', statements: OAUTH_AND_QUOTA_STATEMENTS },
  { id: '006_perf_triggers', statements: RECREATE_TRIGGERS },
  { id: '007_drop_push', statements: DROP_PUSH_STATEMENTS },
  { id: '008_strict_domain_tables', statements: STRICT_DOMAIN_TABLES_MIGRATION },
  { id: '009_projects_tags_filters', statements: PROJECTS_TAGS_FILTERS_MIGRATION },
  // 010 is the Google Calendar migration, in its own pull request. The two are independent, so either may land first.
  { id: '011_duty_sets', statements: DUTY_SETS_MIGRATION },
];

const AppliedMigrationRowSchema = v.strictObject({ id: v.string(), applied_at: v.string() });

/** The database changes that have run on this workspace, oldest first. */
export function appliedWorkspaceMigrations(driver: SqlDriver): { id: string; applied_at: string }[] {
  driver.run(
    `CREATE TABLE IF NOT EXISTS _schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`,
  );
  return queryRows(driver, AppliedMigrationRowSchema, '_schema_migrations', 'SELECT id, applied_at FROM _schema_migrations ORDER BY applied_at, id');
}

export function applyWorkspaceMigrations(driver: SqlDriver): void {
  const applied = new Set(appliedWorkspaceMigrations(driver).map(row => row.id));
  for (const migration of WORKSPACE_MIGRATIONS) {
    if (applied.has(migration.id)) continue;
    driver.transactionSync(() => {
      const again = queryFirst(
        driver,
        IdRowSchema,
        '_schema_migrations',
        'SELECT id FROM _schema_migrations WHERE id = ?',
        migration.id,
      );
      if (again) return;
      for (const statement of migration.statements) {
        driver.run(statement);
      }
      driver.run(
        'INSERT INTO _schema_migrations (id, applied_at) VALUES (?, ?)',
        migration.id,
        new Date().toISOString(),
      );
    });
  }
}
