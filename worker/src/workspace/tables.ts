import * as v from 'valibot';
import {
  IsoDateTimeSchema,
  MinuteInstantSchema,
  parseSchema,
  ReminderIdSchema,
  type ValidationError,
} from '@shared/parse';
import type { Result } from '@shared/result';
import {
  ActionLogRowSchema,
  DutyRowSchema,
  FilterRowSchema,
  ProjectRowSchema,
  ReminderRowSchema,
  RowTaskIdSchema,
  TagRowSchema,
  TaskLinkRowSchema,
  TaskRowSchema,
} from '@shared/wire/rows';
import { SyncAuditRowSchema } from '@shared/wire/sync';
import { StoredRowValidationError, type SyncSchema } from './db';
import type { WorkspaceTableName } from './migrations';
import type { SqlDriver, SqlRow, SqlValue } from './sqlDriver';

/**
 * Bidirectional column codec between SQLite storage representations (`SqlValue`)
 * and validated row schema values.
 */
export interface ColumnCodec<T = unknown> {
  toSql(value: T): SqlValue;
  fromSql(value: SqlValue): unknown;
  jsonSql?(column: string): string;
}

export const sqlIdentity: ColumnCodec<SqlValue> = {
  toSql: value => value,
  fromSql: value => value,
};

/**
 * SQLite stores booleans as 0 / 1 integers. Invalid values pass through `fromSql`
 * un-coerced so the Valibot row schema refuses them instead of masking corruption.
 */
export const sqlNullableBool: ColumnCodec<boolean | null> = {
  toSql: value => (value === null ? null : value ? 1 : 0),
  fromSql: value => (value === null ? null : value === 0 || value === 1 ? value === 1 : value),
  jsonSql: column => `CASE ${column} WHEN 1 THEN json('true') WHEN 0 THEN json('false') ELSE ${column} END`,
};

export interface TableDef<Name extends string, Row extends Record<string, unknown>> {
  readonly name: Name;
  readonly schema: SyncSchema<Row>;
  readonly columns: readonly (keyof Row & string)[];
  readonly selectSql: string;
  readonly rowJsonSql: string;
  fromSqlRow(raw: SqlRow): Record<string, unknown>;
  safeDecodeSqlRow(raw: SqlRow): Result<Row, ValidationError[]>;
  decodeSqlRow(raw: SqlRow): Row;
  encodeRow(row: Row, cols?: readonly (keyof Row & string)[]): SqlValue[];
  selectAll(driver: SqlDriver, clause?: string, ...params: readonly SqlValue[]): Row[];
  /** Like selectAll, but a row that fails validation is logged and skipped instead of throwing. For list reads and background work. */
  selectAllLenient(driver: SqlDriver, clause?: string, ...params: readonly SqlValue[]): Row[];
  /** Lenient read that also reports how many rows were skipped, for work that must not drop them silently. */
  selectAllReporting(driver: SqlDriver, clause?: string, ...params: readonly SqlValue[]): { rows: Row[]; skipped: number };
  selectFirst(driver: SqlDriver, clause: string, ...params: readonly SqlValue[]): Row | null;
  insert(driver: SqlDriver, row: Row): void;
  replaceById<IdColumn extends keyof Row & string>(
    driver: SqlDriver,
    idColumn: IdColumn,
    row: Row,
    mutableColumns: readonly (keyof Row & string)[],
  ): { rowsWritten: number };
}

export function defineTable<
  Name extends string,
  Row extends Record<string, unknown>,
>(spec: {
  name: Name;
  schema: SyncSchema<Row>;
  columns: { [K in keyof Row]: ColumnCodec<Row[K]> };
}): TableDef<Name, Row> {
  const columns = Object.keys(spec.columns) as (keyof Row & string)[];
  const codecs = spec.columns as Record<string, ColumnCodec>;
  const selectSql = columns.join(', ');
  const rowJsonSql = `json_object(${columns
    .map(column => `'${column}',${codecs[column]?.jsonSql ? codecs[column].jsonSql(column) : column}`)
    .join(',')})`;
  const insertPlaceholders = columns.map(() => '?').join(',');
  const insertSql = `INSERT INTO ${spec.name} (${columns.join(',')}) VALUES (${insertPlaceholders})`;

  const getCodec = (column: keyof Row & string): ColumnCodec => {
    const codec = codecs[column];
    if (!codec) throw new Error(`Missing column codec for ${spec.name}.${column}`);
    return codec;
  };

  const fromSqlRow = (raw: SqlRow): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const column of columns) {
      if (Object.prototype.hasOwnProperty.call(raw, column)) {
        const value = raw[column] ?? null;
        out[column] = getCodec(column).fromSql(value);
      }
    }
    return out;
  };

  const safeDecodeSqlRow = (raw: SqlRow): Result<Row, ValidationError[]> =>
    parseSchema(spec.schema, fromSqlRow(raw));

  const decodeSqlRow = (raw: SqlRow): Row => {
    const parsed = safeDecodeSqlRow(raw);
    if (!parsed.ok) throw new StoredRowValidationError(spec.name, parsed.error);
    return parsed.value;
  };

  const encodeRow = (row: Row, cols: readonly (keyof Row & string)[] = columns): SqlValue[] =>
    cols.map(column => getCodec(column).toSql(row[column]));

  return {
    name: spec.name,
    schema: spec.schema,
    columns,
    selectSql,
    rowJsonSql,
    fromSqlRow,
    safeDecodeSqlRow,
    decodeSqlRow,
    encodeRow,
    selectAll(driver, clause = '', ...params) {
      const suffix = clause.trim().length > 0 ? ` ${clause.trim()}` : '';
      return driver.exec(`SELECT ${selectSql} FROM ${spec.name}${suffix}`, ...params).map(decodeSqlRow);
    },
    selectAllReporting(driver, clause = '', ...params) {
      const suffix = clause.trim().length > 0 ? ` ${clause.trim()}` : '';
      const rows: Row[] = [];
      let skipped = 0;
      for (const raw of driver.exec(`SELECT ${selectSql} FROM ${spec.name}${suffix}`, ...params)) {
        const parsed = safeDecodeSqlRow(raw);
        if (parsed.ok) { rows.push(parsed.value); continue; }
        skipped += 1;
        const key = columns.slice(0, 2).map(column => `${column}=${String(raw[column] ?? 'null')}`).join(' ');
        console.error(`${spec.name} row (${key}) skipped, failed validation: ${parsed.error.map(issue => `${issue.path.join('.')} [${issue.code}]`).join('; ')}`);
      }
      return { rows, skipped };
    },
    selectAllLenient(driver, clause = '', ...params) {
      return this.selectAllReporting(driver, clause, ...params).rows;
    },
    selectFirst(driver, clause, ...params) {
      const suffix = clause.trim().length > 0 ? ` ${clause.trim()}` : '';
      const row = driver.first(`SELECT ${selectSql} FROM ${spec.name}${suffix}`, ...params);
      return row === null ? null : decodeSqlRow(row);
    },
    insert(driver, row) {
      driver.run(insertSql, ...encodeRow(row));
    },
    replaceById(driver, idColumn, row, mutableColumns) {
      if (mutableColumns.length === 0) return { rowsWritten: 0 };
      const setClause = mutableColumns.map(column => `${column} = ?`).join(', ');
      const values = mutableColumns.map(column => getCodec(column).toSql(row[column]));
      const encodedId = getCodec(idColumn).toSql(row[idColumn]);
      const res = driver.run(`UPDATE ${spec.name} SET ${setClause} WHERE ${idColumn} = ?`, ...values, encodedId);
      return { rowsWritten: res.rowsWritten };
    },
  };
}

/** The table also has `notes` and `kickoff_note`, from when projects held text. Nothing reads or writes them. */
export const PROJECTS_TABLE = defineTable({
  name: 'projects',
  schema: ProjectRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    status: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
    parent_id: sqlIdentity,
    position: sqlIdentity,
  },
});

export const DUTIES_TABLE = defineTable({
  name: 'duties',
  schema: DutyRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    notes: sqlIdentity,
    kickoff_note: sqlIdentity,
    task_type: sqlIdentity,
    project_id: sqlIdentity,
    rrule: sqlIdentity,
    dtstart: sqlIdentity,
    timezone: sqlIdentity,
    status: sqlIdentity,
    catch_up: sqlIdentity,
    last_spawned_at: sqlIdentity,
    next_occurrence_at: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
    priority: sqlIdentity,
    estimate_minutes: sqlIdentity,
    tag_ids: sqlIdentity,
  },
});

export const TASKS_TABLE = defineTable({
  name: 'tasks',
  schema: TaskRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    notes: sqlIdentity,
    status: sqlIdentity,
    due_date: sqlIdentity,
    due_all_day: sqlNullableBool,
    recurrence: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
    defer_until: sqlIdentity,
    defer_kind: sqlIdentity,
    task_type: sqlIdentity,
    project_id: sqlIdentity,
    kickoff_note: sqlIdentity,
    session_log: sqlIdentity,
    focused_until: sqlIdentity,
    duty_id: sqlIdentity,
    occurrence_at: sqlIdentity,
    available_from: sqlIdentity,
    deadline: sqlIdentity,
    parent_id: sqlIdentity,
    position: sqlIdentity,
    priority: sqlIdentity,
    estimate_minutes: sqlIdentity,
    tag_ids: sqlIdentity,
  },
});

export const TASK_LINKS_TABLE = defineTable({
  name: 'task_links',
  schema: TaskLinkRowSchema,
  columns: {
    from_task_id: sqlIdentity,
    to_task_id: sqlIdentity,
    link_type: sqlIdentity,
  },
});

export const REMINDERS_TABLE_DEF = defineTable({
  name: 'reminders',
  schema: ReminderRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    notes: sqlIdentity,
    task_id: sqlIdentity,
    trigger_json: sqlIdentity,
    status: sqlIdentity,
    past_due: sqlIdentity,
    expires_after_minutes: sqlIdentity,
    snoozed_until: sqlIdentity,
    snoozed_fire_at: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
  },
});

export const TAGS_TABLE = defineTable({
  name: 'tags',
  schema: TagRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    position: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
  },
});

export const SAVED_FILTERS_TABLE = defineTable({
  name: 'saved_filters',
  schema: FilterRowSchema,
  columns: {
    id: sqlIdentity,
    title: sqlIdentity,
    position: sqlIdentity,
    query_json: sqlIdentity,
    created_at: sqlIdentity,
    updated_at: sqlIdentity,
  },
});

export const ACTION_LOG_TABLE = defineTable({
  name: 'action_log',
  schema: ActionLogRowSchema,
  columns: {
    id: sqlIdentity,
    tool_name: sqlIdentity,
    task_id: sqlIdentity,
    duty_id: sqlIdentity,
    title: sqlIdentity,
    detail: sqlIdentity,
    created_at: sqlIdentity,
  },
});

export const RawPreferenceRowSchema = v.strictObject({
  key: v.string(),
  value: v.string(),
});

export const PREFERENCES_TABLE = defineTable({
  name: 'user_preferences',
  schema: RawPreferenceRowSchema,
  columns: {
    key: sqlIdentity,
    value: sqlIdentity,
  },
});

export const COMMAND_AUDIT_TABLE = defineTable({
  name: 'command_audit',
  schema: SyncAuditRowSchema,
  columns: {
    command_id: sqlIdentity,
    actor: sqlIdentity,
    reason: sqlIdentity,
    changes_json: sqlIdentity,
    created_at: sqlIdentity,
  },
});

export const FIRING_OUTCOMES = ['notify', 'inbox_only', 'skipped', 'missed'] as const;
export const FiringOutcomeSchema = v.picklist(FIRING_OUTCOMES);
export type FiringOutcome = v.InferOutput<typeof FiringOutcomeSchema>;

export const ReminderFiringRowSchema = v.strictObject({
  id: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  reminder_id: ReminderIdSchema,
  task_id: v.nullable(RowTaskIdSchema),
  title: v.string(),
  fire_at: MinuteInstantSchema,
  due_at: MinuteInstantSchema,
  outcome: FiringOutcomeSchema,
  created_at: IsoDateTimeSchema,
});
export type ReminderFiring = v.InferOutput<typeof ReminderFiringRowSchema>;

export const REMINDER_FIRINGS_TABLE_DEF = defineTable({
  name: 'reminder_firings',
  schema: ReminderFiringRowSchema,
  columns: {
    id: sqlIdentity,
    reminder_id: sqlIdentity,
    task_id: sqlIdentity,
    title: sqlIdentity,
    fire_at: sqlIdentity,
    due_at: sqlIdentity,
    outcome: sqlIdentity,
    created_at: sqlIdentity,
  },
});

export const ENTITY_TABLES = {
  task: TASKS_TABLE,
  project: PROJECTS_TABLE,
  duty: DUTIES_TABLE,
  reminder: REMINDERS_TABLE_DEF,
  tag: TAGS_TABLE,
  filter: SAVED_FILTERS_TABLE,
} as const;

/**
 * Expected column order for every table created by `WORKSPACE_MIGRATIONS`.
 * Entity/sync tables derive directly from their `TableDef`; infra tables are
 * listed explicitly so `PRAGMA table_info` parity tests cover every table.
 */
export const WORKSPACE_TABLE_COLUMN_SPEC: Record<WorkspaceTableName, readonly string[]> = {
  projects: ['id', 'title', 'notes', 'kickoff_note', 'status', 'created_at', 'updated_at', 'parent_id', 'position'],
  duties: DUTIES_TABLE.columns,
  tasks: TASKS_TABLE.columns,
  task_links: TASK_LINKS_TABLE.columns,
  reminders: REMINDERS_TABLE_DEF.columns,
  reminder_firings: REMINDER_FIRINGS_TABLE_DEF.columns,
  tags: TAGS_TABLE.columns,
  saved_filters: SAVED_FILTERS_TABLE.columns,
  user_preferences: PREFERENCES_TABLE.columns,
  action_log: ACTION_LOG_TABLE.columns,
  command_audit: COMMAND_AUDIT_TABLE.columns,
  planning_settings: ['id', 'timezone', 'buffer_minutes', 'revision', 'created_at', 'updated_at'],
  planning_working_hours: ['settings_id', 'weekday', 'start_time', 'end_time'],
  command_receipts: ['command_id', 'payload_hash', 'result_json', 'created_at'],
  change_feed: ['seq', 'command_id', 'entity', 'entity_id', 'revision', 'operation', 'payload_json', 'created_at'],
  workspace_versions: ['id', 'structural_revision'],
  entity_versions: ['entity', 'entity_key', 'revision', 'deleted_at'],
  sync_metadata: ['id', 'epoch', 'watermark', 'retention_floor'],
  sync_aux_versions: ['entity', 'entity_key', 'revision', 'deleted_at'],
  sync_feed: ['seq', 'epoch', 'entity', 'entity_key', 'revision', 'operation', 'row_json', 'deleted_at', 'recorded_at'],
  oauth_clients: ['client_id', 'client_name', 'redirect_uris', 'created_at'],
  oauth_codes: ['code', 'client_id', 'redirect_uri', 'code_challenge', 'expires_at', 'scope'],
  oauth_tokens: ['token_hash', 'kind', 'client_id', 'scope', 'family_id', 'expires_at', 'used_at'],
  quick_add_quota: ['id', 'day', 'used'],
  google_connection: ['id', 'connection_id', 'refresh_token', 'signed_out', 'assistants', 'refreshed_at', 'checked_at', 'problem'],
  google_sign_ins: ['state_hash', 'code_verifier', 'redirect_uri', 'return_to', 'expires_at'],
  calendar_sources: ['id', 'name', 'color', 'is_primary', 'selected', 'events_json'],
  legacy_invalid_rows: ['id', 'migration', 'entity', 'entity_key', 'reason', 'row_json', 'recorded_at'],
};
