import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import {
  BASELINE_TRIGGER_STATEMENTS,
  WORKSPACE_MIGRATIONS,
  WORKSPACE_TABLE_STATEMENTS,
  WORKSPACE_TABLES,
  WORKSPACE_TRIGGER_NAMES,
  applyWorkspaceMigrations,
} from '../../src/workspace/migrations';
import { IdRowSchema, StoredRowValidationError, StructuralRevisionRowSchema, SyncCursorRowSchema, queryFirst, queryRows } from '../../src/workspace/db';
import {
  getTaskSync,
  listAllLinksSync,
  listDutiesSync,
  listProjectsSync,
  listRemindersSync,
} from '../../src/workspace/queryService';
import { dispatchDueRemindersSync, listReminderFiringsSync, nextReminderDueMs } from '../../src/workspace/reminderDispatcher';
import { EMPTY_DUTY_TEMPLATE_FIELDS } from '@shared/dutyTemplate';
import { EMPTY_PLANNING_FIELDS } from '@shared/wire/rows';
import { WORKSPACE_TABLE_COLUMN_SPEC } from '../../src/workspace/tables';
import { readWorkspaceDeltaSync, readWorkspaceSnapshotSync } from '../../src/workspace/syncStore';
import type { Revision } from '@shared/parse';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';

const NameRowSchema = v.strictObject({ name: v.string() });
const TableInfoRowSchema = v.object({ name: v.string() });
const TriggerSqlRowSchema = v.strictObject({ name: v.string(), sql: v.string() });
const FeedTailRowSchema = v.strictObject({ seq: v.number(), entity: v.string(), entity_key: v.string() });
const RevisionValueRowSchema = v.strictObject({ revision: v.number() });

describe('workspace SQLite migrations', () => {
  it('is idempotent and creates all 25 tables, 78 triggers, and singletons', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    applyWorkspaceMigrations(driver);

    const applied = queryRows(driver, IdRowSchema, '_schema_migrations', 'SELECT id FROM _schema_migrations ORDER BY id');
    expect(applied.map(r => r.id)).toEqual([
      '001_workspace_baseline',
      '002_reminders',
      '003_reminder_firings',
      '004_push',
      '005_oauth_and_quota',
      '006_perf_triggers',
      '007_drop_push',
      '008_strict_domain_tables',
      '009_projects_tags_filters',
      '011_duty_sets',
    ]);

    const tables = queryRows(
      driver,
      NameRowSchema,
      'sqlite_master:tables',
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '_schema_migrations' ORDER BY name",
    ).map(r => r.name);
    expect(tables).toEqual([...WORKSPACE_TABLES].sort());

    const triggers = queryRows(
      driver,
      NameRowSchema,
      'sqlite_master:triggers',
      "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name",
    ).map(r => r.name);
    expect(triggers).toEqual([...WORKSPACE_TRIGGER_NAMES].sort());
    expect(triggers).toHaveLength(78);

    expect(queryFirst(driver, StructuralRevisionRowSchema, 'workspace_versions', 'SELECT structural_revision FROM workspace_versions WHERE id=1')).toEqual({
      structural_revision: 0,
    });
    expect(
      queryFirst(
        driver,
        SyncCursorRowSchema,
        'sync_metadata',
        'SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id=1',
      ),
    ).toEqual({
      epoch: 0,
      watermark: 0,
      retention_floor: 0,
    });
  });

  it('upgrades a pre-reminder workspace, keeping versions, the feed and its sequence', () => {
    const driver = new NodeSqlDriver();
    // The baseline as it stood before 002: no reminders table, no 'reminder' in the CHECK lists.
    const old = (sql: string) => sql.replace(",'reminder'", '');
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const sql of WORKSPACE_TABLE_STATEMENTS) if (!/reminders|reminder_firings|push_/.test(sql)) driver.run(old(sql));
    for (const sql of BASELINE_TRIGGER_STATEMENTS) if (!/ON reminders|'reminder'/.test(sql)) driver.run(sql);
    driver.run("INSERT INTO _schema_migrations VALUES ('001_workspace_baseline', '2026-12-01T00:00:00Z')");
    expect(() => driver.run("INSERT INTO entity_versions VALUES ('reminder','r_probe1',1,NULL)")).toThrow(/CHECK/i);
    driver.run("INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_old001', 'Old', 'pending', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')");
    driver.run("UPDATE tasks SET title='Older' WHERE id='t_old001'");
    driver.run("DELETE FROM sync_feed WHERE seq=2");
    const feedBefore = driver.exec('SELECT * FROM sync_feed ORDER BY seq');
    const versionsBefore = driver.exec('SELECT * FROM entity_versions ORDER BY entity, entity_key');

    applyWorkspaceMigrations(driver);

    expect(driver.exec('SELECT * FROM sync_feed ORDER BY seq')).toEqual(feedBefore);
    expect(driver.exec('SELECT * FROM entity_versions ORDER BY entity, entity_key')).toEqual(versionsBefore);
    const triggers = queryRows(driver, NameRowSchema, 'sqlite_master:triggers', "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").map(r => r.name);
    expect(triggers).toEqual([...WORKSPACE_TRIGGER_NAMES].sort());
    driver.run(`INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
      VALUES ('r_new001', 'Call', NULL, '{"kind":"at","at":"2026-12-07T09:00:00Z"}', 'active', 'send_now', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z')`);
    // The sequence continues after the deleted top row instead of reusing its number.
    const latest = queryFirst(driver, FeedTailRowSchema, 'sync_feed:latest', 'SELECT seq, entity, entity_key FROM sync_feed ORDER BY seq DESC LIMIT 1');
    expect(latest).toEqual({ seq: 3, entity: 'reminder', entity_key: 'r_new001' });
    driver.run("UPDATE tasks SET title='Oldest' WHERE id='t_old001'");
    expect(queryFirst(driver, RevisionValueRowSchema, 'entity_versions', "SELECT revision FROM entity_versions WHERE entity='task' AND entity_key='t_old001'")).toEqual({ revision: 3 });
  });

  it('drops the retired push tables so old reminder firings can be pruned', () => {
    const driver = new NodeSqlDriver();
    // A workspace deployed while Web Push existed: every migration before 007, with a delivered push.
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of WORKSPACE_MIGRATIONS.filter(m => m.id < '007')) {
      for (const sql of migration.statements) driver.run(sql);
      driver.run('INSERT INTO _schema_migrations VALUES (?, ?)', migration.id, '2026-01-01T00:00:00Z');
    }
    driver.run(`INSERT INTO reminder_firings (id, reminder_id, task_id, title, fire_at, due_at, outcome, created_at)
      VALUES (1, 'r_old001', NULL, 'Call', '2026-01-01T09:00:00Z', '2026-01-01T09:00:00Z', 'notify', '2026-01-01T09:00:00Z')`);
    driver.run(`INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, api_base, created_at, updated_at)
      VALUES ('s_old001', 'https://push.example/1', 'p', 'a', 'https://api.example', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
    driver.run(`INSERT INTO push_deliveries (firing_id, subscription_id, status, expires_at, updated_at)
      VALUES (1, 's_old001', 'sent', '2026-01-02T00:00:00Z', '2026-01-01T09:00:00Z')`);

    applyWorkspaceMigrations(driver);

    const pushTables = driver.exec("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'push_%'");
    expect(pushTables).toEqual([]);
    const pruned = new WorkspaceEngine(driver).pruneRetention(Date.parse('2026-12-01T00:00:00Z'));
    expect(pruned.reminderFirings).toBe(1);
  });

  it('enforces foreign keys on workspace tables', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);

    expect(() =>
      driver.run(
        `INSERT INTO tasks (id, title, status, created_at, updated_at, project_id)
         VALUES ('t_bad01', 'Orphan child', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', 'p_missing')`,
      ),
    ).toThrow(/FOREIGN KEY/i);
  });

  it('matches PRAGMA table_info column names and order for all 25 workspace tables', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);

    for (const table of WORKSPACE_TABLES) {
      const actual = queryRows(driver, TableInfoRowSchema, `pragma:${table}`, `PRAGMA table_info(${table})`).map(r => r.name);
      expect(actual, `column mismatch on ${table}`).toEqual([...WORKSPACE_TABLE_COLUMN_SPEC[table]]);
    }
  });

  it('covers every table column in sync_%_insert trigger json_object payloads', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);

    const triggerToTable: Record<string, keyof typeof WORKSPACE_TABLE_COLUMN_SPEC> = {
      sync_task_insert: 'tasks',
      sync_project_insert: 'projects',
      sync_duty_insert: 'duties',
      sync_reminder_insert: 'reminders',
      sync_tag_insert: 'tags',
      sync_filter_insert: 'saved_filters',
      sync_link_insert: 'task_links',
      sync_preference_insert: 'user_preferences',
      sync_action_log_insert: 'action_log',
      sync_command_audit_insert: 'command_audit',
    };
    const triggers = queryRows(
      driver,
      TriggerSqlRowSchema,
      'sqlite_master:sync_insert_triggers',
      "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_%_insert' ORDER BY name",
    );
    const byName = new Map(triggers.map(t => [t.name, t.sql]));
    for (const [triggerName, tableName] of Object.entries(triggerToTable)) {
      const sql = byName.get(triggerName);
      expect(sql, `missing trigger ${triggerName}`).toBeDefined();
      const match = /json_object\((.*)\)/.exec(sql ?? '');
      expect(match, `missing json_object in ${triggerName}`).not.toBeNull();
      const keys = [...(match?.[1] ?? '').matchAll(/'([^']+)',/g)].map(m => m[1]);
      expect(keys, `json_object keys mismatch in ${triggerName}`).toEqual([...WORKSPACE_TABLE_COLUMN_SPEC[tableName]]);
    }
  });

  it('upgrades a pre-008 workspace with STRICT/CHECK tables without emitting sync feed churn', () => {
    const driver = new NodeSqlDriver();
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of WORKSPACE_MIGRATIONS.filter(m => m.id < '008')) {
      for (const sql of migration.statements) driver.run(sql);
      driver.run('INSERT INTO _schema_migrations VALUES (?, ?)', migration.id, '2026-01-01T00:00:00Z');
    }
    driver.run(
      `INSERT INTO projects (id, title, status, created_at, updated_at)
       VALUES ('p_mig01', 'Project', 'active', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
    );
    driver.run(
      `INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at, project_id)
       VALUES ('d_mig01', 'Duty', 'action', 'FREQ=DAILY', '2026-10-01T09:00:00Z', 'active', 'next', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', 'p_mig01')`,
    );
    driver.run(
      `INSERT INTO tasks (id, title, status, created_at, updated_at, project_id, duty_id, occurrence_at)
       VALUES ('t_mig01', 'Parent', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', 'p_mig01', 'd_mig01', '2026-10-01T09:00:00Z')`,
    );
    driver.run(
      `INSERT INTO tasks (id, title, status, created_at, updated_at, project_id, parent_id, position)
       VALUES ('t_mig02', 'Child', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', 'p_mig01', 't_mig01', 1.5)`,
    );
    driver.run(
      `INSERT INTO task_links (from_task_id, to_task_id, link_type)
       VALUES ('t_mig01', 't_mig02', 'blocks'), ('t_mig01', 't_mig01', 'related')`,
    );
    driver.run(
      `INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
       VALUES ('r_mig01', 'Ping', 't_mig01', '{"kind":"at","at":"2026-10-02T09:00:00Z"}', 'active', 'send_now', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
    );

    const beforeProjects = driver.exec('SELECT * FROM projects ORDER BY id');
    const beforeDuties = driver.exec('SELECT * FROM duties ORDER BY id');
    const beforeTasks = driver.exec('SELECT * FROM tasks ORDER BY id');
    const beforeLinks = driver.exec('SELECT * FROM task_links ORDER BY from_task_id, to_task_id, link_type');
    const beforeReminders = driver.exec('SELECT * FROM reminders ORDER BY id');
    const feedBefore = driver.exec('SELECT * FROM sync_feed ORDER BY seq');
    const versionsBefore = driver.exec('SELECT * FROM entity_versions ORDER BY entity, entity_key');

    applyWorkspaceMigrations(driver);

    // Every old value survives; the columns 009 and 011 add start empty.
    expect(driver.exec('SELECT * FROM projects ORDER BY id')).toEqual(beforeProjects.map(row => ({ ...row, parent_id: null, position: null })));
    expect(driver.exec('SELECT * FROM duties ORDER BY id')).toEqual(beforeDuties.map(row => ({ ...row, ...EMPTY_PLANNING_FIELDS, ...EMPTY_DUTY_TEMPLATE_FIELDS })));
    expect(driver.exec('SELECT * FROM tasks ORDER BY id')).toEqual(beforeTasks.map(row => ({ ...row, ...EMPTY_PLANNING_FIELDS })));
    expect(driver.exec('SELECT * FROM task_links ORDER BY from_task_id, to_task_id, link_type')).toEqual(beforeLinks);
    expect(driver.exec('SELECT * FROM reminders ORDER BY id')).toEqual(beforeReminders);
    expect(driver.exec('SELECT * FROM sync_feed ORDER BY seq')).toEqual(feedBefore);
    expect(driver.exec('SELECT * FROM entity_versions ORDER BY entity, entity_key')).toEqual(versionsBefore);
    expect(driver.exec('PRAGMA foreign_key_check')).toEqual([]);

    const ddl = queryRows(
      driver,
      TriggerSqlRowSchema,
      'sqlite_master:strict_tables',
      "SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('projects','duties','tasks','task_links','reminders') ORDER BY name",
    );
    expect(ddl).toHaveLength(5);
    for (const row of ddl) {
      expect(row.sql, `${row.name} should be STRICT`).toMatch(/\bSTRICT\s*$/);
      expect(row.sql, `${row.name} should not reference _008`).not.toContain('_008');
    }
  });

  it('adds the 009 columns and tables to a live workspace, keeping the feed and its sequence', () => {
    const driver = new NodeSqlDriver();
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of WORKSPACE_MIGRATIONS.filter(m => m.id < '009')) {
      for (const sql of migration.statements) driver.run(sql);
      driver.run('INSERT INTO _schema_migrations VALUES (?, ?)', migration.id, '2026-12-01T00:00:00Z');
    }
    const ts = "'2026-12-01T00:00:00Z'";
    driver.run(`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('p_old001', 'Garden', 'active', ${ts}, ${ts})`);
    driver.run(`INSERT INTO duties (id, title, rrule, dtstart, project_id, created_at, updated_at) VALUES ('d_old001', 'Water', 'FREQ=DAILY', ${ts}, 'p_old001', ${ts}, ${ts})`);
    driver.run(`INSERT INTO tasks (id, title, project_id, created_at, updated_at) VALUES ('t_old001', 'Dig', 'p_old001', ${ts}, ${ts}), ('t_gone01', 'Gone', NULL, ${ts}, ${ts})`);
    driver.run("DELETE FROM tasks WHERE id='t_gone01'");
    driver.run("UPDATE sqlite_sequence SET seq=50 WHERE name='sync_feed'");
    expect(() => driver.run("INSERT INTO entity_versions VALUES ('tag','g_probe1',1,NULL)")).toThrow(/CHECK/i);
    const read = () => [
      'SELECT * FROM sync_feed ORDER BY seq', 'SELECT * FROM entity_versions ORDER BY entity, entity_key',
      'SELECT * FROM sync_metadata', 'SELECT * FROM workspace_versions',
    ].map(sql => driver.exec(sql));
    const before = read();

    applyWorkspaceMigrations(driver);
    expect(read()).toEqual(before);
    expect(driver.exec('PRAGMA foreign_key_check')).toEqual([]);

    // The images already in the feed lack the new fields and still parse; the snapshot reads them from the row.
    const delta = readWorkspaceDeltaSync(driver, { cursor: { epoch: 0 as Revision, sequence: 0 as Revision } });
    expect(delta.changes.map(change => change.entity)).toEqual([
      expect.objectContaining({ key: 'p_old001', row: expect.objectContaining({ parent_id: null, position: null }) }),
      expect.objectContaining({ key: 'd_old001', row: expect.objectContaining(EMPTY_PLANNING_FIELDS) }),
      expect.objectContaining({ key: 't_old001', row: expect.objectContaining(EMPTY_PLANNING_FIELDS) }),
      expect.objectContaining({ key: 't_gone01', row: expect.objectContaining(EMPTY_PLANNING_FIELDS) }),
      expect.objectContaining({ key: 't_gone01', row: null }),
    ]);
    expect(readWorkspaceSnapshotSync(driver).entities).toContainEqual(expect.objectContaining({ key: 't_old001', row: expect.objectContaining(EMPTY_PLANNING_FIELDS) }));

    driver.run("UPDATE tasks SET priority='high', estimate_minutes=25, tag_ids='[\"g_out001\"]' WHERE id='t_old001'");
    driver.run(`INSERT INTO projects (id, title, parent_id, position, created_at, updated_at) VALUES ('p_sub001', 'Beds', 'p_old001', 1.5, ${ts}, ${ts})`);
    driver.run(`INSERT INTO tags (id, title, created_at, updated_at) VALUES ('g_out001', 'outside', ${ts}, ${ts})`);
    driver.run(`INSERT INTO saved_filters (id, title, query_json, created_at, updated_at) VALUES ('f_calls1', 'Calls', '{"version":1}', ${ts}, ${ts})`);
    driver.run("DELETE FROM tags WHERE id='g_out001'");
    // The sequence continues where it was rather than from the last row, and new images carry the new columns.
    const after = readWorkspaceDeltaSync(driver, { cursor: { epoch: 0 as Revision, sequence: 5 as Revision } });
    expect(after.changes).toMatchObject([
      { sequence: 51, entity: { entity: 'task', revision: 2, row: { priority: 'high', estimate_minutes: 25, tag_ids: '["g_out001"]' } } },
      { sequence: 52, entity: { entity: 'project', key: 'p_sub001', row: { parent_id: 'p_old001', position: 1.5 } } },
      { sequence: 53, entity: { entity: 'tag', key: 'g_out001', row: { title: 'outside', position: null } } },
      { sequence: 54, entity: { entity: 'filter', key: 'f_calls1', row: { query_json: '{"version":1}' } } },
      { sequence: 55, entity: { entity: 'tag', key: 'g_out001', revision: 2, row: null } },
    ]);
  });

  it('adds the 011 duty columns to a live workspace without touching a row, a revision or the feed', () => {
    const driver = new NodeSqlDriver();
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of WORKSPACE_MIGRATIONS.filter(m => m.id < '011')) {
      for (const sql of migration.statements) driver.run(sql);
      driver.run('INSERT INTO _schema_migrations VALUES (?, ?)', migration.id, '2026-12-20T00:00:00Z');
    }
    const ts = "'2026-12-01T00:00:00Z'";
    driver.run(`INSERT INTO duties (id, title, rrule, dtstart, priority, tag_ids, next_occurrence_at, created_at, updated_at)
      VALUES ('d_old001', 'Water', 'FREQ=DAILY', ${ts}, 'high', '["g_out001"]', ${ts}, ${ts}, ${ts}), ('d_old002', 'Rent', 'FREQ=MONTHLY', ${ts}, 'none', '[]', ${ts}, ${ts}, ${ts})`);
    driver.run(`INSERT INTO tasks (id, title, duty_id, occurrence_at, created_at, updated_at) VALUES ('t_old001', 'Water', 'd_old001', ${ts}, ${ts}, ${ts})`);
    const duties = driver.exec('SELECT * FROM duties ORDER BY id');
    const read = () => [
      'SELECT * FROM tasks', 'SELECT * FROM sync_feed ORDER BY seq', 'SELECT * FROM entity_versions ORDER BY entity, entity_key',
      'SELECT * FROM sync_metadata', 'SELECT * FROM workspace_versions',
    ].map(sql => driver.exec(sql));
    const before = read();

    applyWorkspaceMigrations(driver);
    expect(driver.exec('SELECT * FROM duties ORDER BY id')).toEqual(duties.map(row => ({ ...row, ...EMPTY_DUTY_TEMPLATE_FIELDS })));
    expect(read()).toEqual(before);
    expect(driver.exec('PRAGMA foreign_key_check')).toEqual([]);

    // The image already in the feed lacks the new fields and still reads; the next one carries them.
    const steps = '[{"title":"Agenda","notes":null,"estimateMinutes":15,"dayOffset":-4}]';
    driver.run('UPDATE duties SET steps=?, lead_days=7 WHERE id=?', steps, 'd_old002');
    const images = readWorkspaceDeltaSync(driver, { cursor: { epoch: 0 as Revision, sequence: 0 as Revision } }).changes
      .flatMap(change => (change.entity.entity === 'duty' ? [change.entity] : []));
    expect(images).toMatchObject([
      { key: 'd_old001', revision: 1, row: EMPTY_DUTY_TEMPLATE_FIELDS }, { key: 'd_old002', revision: 1, row: EMPTY_DUTY_TEMPLATE_FIELDS },
      { key: 'd_old002', revision: 2, row: { ...EMPTY_DUTY_TEMPLATE_FIELDS, steps, lead_days: 7 } },
    ]);
  });

  it('refuses values outside the 011 checks', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    const ts = "'2026-12-01T00:00:00Z'";
    driver.run(`INSERT INTO duties (id, title, rrule, dtstart, created_at, updated_at) VALUES ('d_one001', 'One', 'FREQ=DAILY', ${ts}, ${ts}, ${ts})`);
    for (const set of ["steps='{}'", "steps='x'", 'steps=NULL', 'lead_days=-1', 'lead_days=61', "overlap='merge'", "after_done='[]'", "remind='{}'"]) {
      expect(() => driver.run(`UPDATE duties SET ${set}`), set).toThrow(/constraint/i);
    }
  });

  it('refuses values outside the 009 checks', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    const ts = "'2026-12-01T00:00:00Z'";
    driver.run(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p_one001', 'One', ${ts}, ${ts})`);
    driver.run(`INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t_one001', 'One', ${ts}, ${ts})`);
    for (const sql of [
      "UPDATE projects SET parent_id='p_one001'",
      "UPDATE projects SET parent_id='t_one001'",
      'UPDATE projects SET position=9e999',
      "UPDATE tasks SET priority='critical'",
      'UPDATE tasks SET priority=NULL',
      'UPDATE tasks SET estimate_minutes=0',
      'UPDATE tasks SET estimate_minutes=60001',
      "UPDATE tasks SET tag_ids='{}'",
      `INSERT INTO tags (id, title, created_at, updated_at) VALUES ('t_tag001', 'x', ${ts}, ${ts})`,
      `INSERT INTO tags (id, title, created_at, updated_at) VALUES ('g_tag001', ' ', ${ts}, ${ts})`,
      `INSERT INTO saved_filters (id, title, query_json, created_at, updated_at) VALUES ('f_bad001', 'x', '[]', ${ts}, ${ts})`,
      `INSERT INTO saved_filters (id, title, query_json, created_at, updated_at) VALUES ('f_bad001', 'x', '{}', ${ts}, ${ts})`,
    ]) expect(() => driver.run(sql), sql).toThrow(/constraint/i);
  });

  it('saves and repairs legacy rows that would violate 008 instead of aborting the upgrade', () => {
    const driver = new NodeSqlDriver();
    driver.run('CREATE TABLE _schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of WORKSPACE_MIGRATIONS.filter(m => m.id < '008')) {
      for (const sql of migration.statements) driver.run(sql);
      driver.run('INSERT INTO _schema_migrations VALUES (?, ?)', migration.id, '2026-01-01T00:00:00Z');
    }
    const ts = "'2026-10-01T00:00:00Z'";
    driver.run(`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('p_good1', 'Good', 'active', ${ts}, ${ts}), ('bad_project', 'Bad id', 'active', ${ts}, ${ts}), ('p_del001', 'Deleted', 'deleted', ${ts}, ${ts})`);
    driver.run(`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at, project_id) VALUES ('d_bad001', 'Broken', 'action', 'FREQ=DAILY', ${ts}, 'broken', 'next', ${ts}, ${ts}, 'bad_project'), ('d_norule', 'No rule', 'action', char(10,9), ${ts}, 'active', 'next', ${ts}, ${ts}, NULL)`);
    driver.run(`INSERT INTO tasks (id, title, status, created_at, updated_at, due_all_day, defer_kind, focused_until, project_id, duty_id, occurrence_at) VALUES
      ('t_flag01', 'All day 2', 'pending', ${ts}, ${ts}, 2, 'none', NULL, NULL, NULL, NULL),
      ('t_done01', 'Done focused', 'done', ${ts}, ${ts}, NULL, 'none', '2026-11-01T00:00:00Z', 'bad_project', NULL, NULL),
      ('t_blank1', char(9,10,160), 'pending', ${ts}, ${ts}, NULL, 'until', NULL, NULL, 'd_norule', '2026-10-01T09:00:00Z'),
      ('no_prefix', 'No prefix', 'pending', ${ts}, ${ts}, NULL, 'none', NULL, NULL, NULL, NULL)`);
    driver.run(`INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_flag01', 't_flag01', 'blocks'), ('t_flag01', 't_done01', 'parent'), ('t_flag01', 'no_prefix', 'blocks'), ('t_flag01', 't_done01', 'blocks')`);

    applyWorkspaceMigrations(driver);

    expect(driver.exec('SELECT id FROM _schema_migrations WHERE id = \'008_strict_domain_tables\'')).toHaveLength(1);
    expect(driver.exec('SELECT id, status FROM projects ORDER BY id')).toEqual([
      { id: 'p_del001', status: 'archived' },
      { id: 'p_good1', status: 'active' },
    ]);
    expect(driver.exec('SELECT id, status, project_id FROM duties')).toEqual([{ id: 'd_bad001', status: 'paused', project_id: null }]);
    expect(driver.exec('SELECT id, title, due_all_day, defer_kind, focused_until, project_id, duty_id, occurrence_at FROM tasks ORDER BY id')).toEqual([
      { id: 't_blank1', title: 'Untitled', due_all_day: null, defer_kind: 'none', focused_until: null, project_id: null, duty_id: null, occurrence_at: null },
      { id: 't_done01', title: 'Done focused', due_all_day: null, defer_kind: 'none', focused_until: null, project_id: null, duty_id: null, occurrence_at: null },
      { id: 't_flag01', title: 'All day 2', due_all_day: 1, defer_kind: 'none', focused_until: null, project_id: null, duty_id: null, occurrence_at: null },
    ]);
    expect(driver.exec('SELECT from_task_id, to_task_id, link_type FROM task_links')).toEqual([
      { from_task_id: 't_flag01', to_task_id: 't_done01', link_type: 'blocks' },
    ]);
    const saved = driver.exec('SELECT entity, entity_key FROM legacy_invalid_rows ORDER BY id') as { entity: string; entity_key: string }[];
    expect(saved.map(r => `${r.entity}:${r.entity_key}`)).toEqual(expect.arrayContaining(['project:bad_project', 'project:p_del001', 'duty:d_norule', 'duty:d_bad001', 'task:no_prefix', 'task:t_blank1', 'task:t_done01', 'task:t_flag01']));
    expect(driver.exec('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('enforces 008 STRICT types and CHECK constraints on core domain tables', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    const ts = "'2026-10-01T00:00:00Z'";
    driver.run(`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('p_ok001', 'Ok', 'active', ${ts}, ${ts})`);
    driver.run(`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at) VALUES ('d_ok001', 'Ok', 'action', 'FREQ=DAILY', ${ts}, 'active', 'next', ${ts}, ${ts})`);
    driver.run(`INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_ok001', 'Ok', 'pending', ${ts}, ${ts})`);

    const badTasks = [
      [`INSERT INTO tasks (id, title, status, due_all_day, created_at, updated_at) VALUES ('t_b01', 'A', 'pending', 2, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, due_all_day, created_at, updated_at) VALUES ('t_b02', 'A', 'pending', 'yes', ${ts}, ${ts})`, /INT|datatype|cannot store/i],
      [`INSERT INTO tasks (id, title, status, position, created_at, updated_at) VALUES ('t_b03', 'A', 'pending', 'bad', ${ts}, ${ts})`, /REAL|datatype|cannot store/i],
      [`INSERT INTO tasks (id, title, status, position, created_at, updated_at) VALUES ('t_b04', 'A', 'pending', 9e999, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, position, created_at, updated_at) VALUES ('t_b05', 'A', 'pending', -9e999, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_b06', 'A', 'open', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, task_type, created_at, updated_at) VALUES ('t_b07', 'A', 'pending', 'chore', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, defer_kind, created_at, updated_at) VALUES ('t_b08', 'A', 'pending', 'later', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, defer_kind, defer_until, created_at, updated_at) VALUES ('t_b09', 'A', 'pending', 'until', NULL, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, defer_kind, defer_until, created_at, updated_at) VALUES ('t_b10', 'A', 'pending', 'none', ${ts}, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, defer_kind, created_at, updated_at) VALUES ('t_b11', 'A', 'done', 'someday', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, focused_until, created_at, updated_at) VALUES ('t_b12', 'A', 'done', ${ts}, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, defer_kind, focused_until, created_at, updated_at) VALUES ('t_b13', 'A', 'pending', 'someday', ${ts}, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, duty_id, occurrence_at, created_at, updated_at) VALUES ('t_b14', 'A', 'pending', 'd_ok001', NULL, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, duty_id, occurrence_at, created_at, updated_at) VALUES ('t_b15', 'A', 'pending', NULL, ${ts}, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, parent_id, created_at, updated_at) VALUES ('t_b16', 'A', 'pending', 't_b16', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_b17', '   ', 'pending', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('x_b18', 'A', 'pending', ${ts}, ${ts})`, /CHECK/i],
    ] as const;
    for (const [sql, pattern] of badTasks) expect(() => driver.run(sql), sql).toThrow(pattern);

    const badProjects = [
      [`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('p_b01', 'A', 'deleted', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('p_b02', '  ', 'active', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO projects (id, title, status, created_at, updated_at) VALUES ('x_b03', 'A', 'active', ${ts}, ${ts})`, /CHECK/i],
    ] as const;
    for (const [sql, pattern] of badProjects) expect(() => driver.run(sql), sql).toThrow(pattern);

    const badDuties = [
      [`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at) VALUES ('d_b01', 'A', 'action', 'FREQ=DAILY', ${ts}, 'broken', 'next', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at) VALUES ('d_b02', 'A', 'chore', 'FREQ=DAILY', ${ts}, 'active', 'next', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at) VALUES ('d_b03', 'A', 'action', 'FREQ=DAILY', ${ts}, 'active', 'latest', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, next_occurrence_at, created_at, updated_at) VALUES ('d_b04', 'A', 'action', 'FREQ=DAILY', ${ts}, 'ended', 'next', ${ts}, ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at) VALUES ('x_b05', 'A', 'action', 'FREQ=DAILY', ${ts}, 'active', 'next', ${ts}, ${ts})`, /CHECK/i],
    ] as const;
    for (const [sql, pattern] of badDuties) expect(() => driver.run(sql), sql).toThrow(pattern);

    expect(() => driver.run("INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_ok001', 't_ok001', 'parent')")).toThrow(/CHECK/i);
    expect(() => driver.run("INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_ok001', 't_ok001', 'blocks')")).toThrow(/CHECK/i);
    // Legacy related self-links stay allowed for restore round-trips.
    driver.run("INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_ok001', 't_ok001', 'related')");

    const badReminders = [
      [`INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at) VALUES ('x_b01', 'A', NULL, '{"kind":"at","at":"2026-10-01T09:00:00Z"}', 'active', 'send_now', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at) VALUES ('r_b02', '  ', 't_ok001', '{"kind":"at","at":"2026-10-01T09:00:00Z"}', 'active', 'send_now', ${ts}, ${ts})`, /CHECK/i],
      [`INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, expires_after_minutes, created_at, updated_at) VALUES ('r_b03', 'A', NULL, '{"kind":"at","at":"2026-10-01T09:00:00Z"}', 'active', 'send_now', 'sixty', ${ts}, ${ts})`, /INT|datatype|cannot store/i],
    ] as const;
    for (const [sql, pattern] of badReminders) expect(() => driver.run(sql), sql).toThrow(pattern);
  });

  it('throws on corrupt task/link rows and skips corrupt rows in plain list reads', () => {
    // Task with malformed timestamp (passes SQLite CHECK, fails Valibot schema)
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO tasks (id, title, status, created_at, updated_at)
         VALUES ('t_bad01', 'Corrupt', 'pending', 'not-a-timestamp', '2026-10-01T00:00:00Z')`,
      );
      expect(() => getTaskSync(driver, 't_bad01')).toThrow(StoredRowValidationError);
    }
    // Project with malformed timestamp (passes SQLite CHECK, fails Valibot schema)
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO projects (id, title, status, created_at, updated_at)
         VALUES ('p_bad01', 'Corrupt', 'active', 'not-a-timestamp', '2026-10-01T00:00:00Z')`,
      );
      expect(listProjectsSync(driver)).toEqual([]); // list reads skip the corrupt row instead of failing
    }
    // Duty with malformed rrule (passes SQLite CHECK, fails Valibot schema)
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at)
         VALUES ('d_bad01', 'Corrupt', 'action', 'NOT_AN_RRULE', '2026-10-01T09:00:00Z', 'active', 'next', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(listDutiesSync(driver)).toEqual([]); // list reads skip the corrupt row instead of failing
    }
    // Reminder with non-canonical trigger_json key order (passes SQLite CHECK, fails Valibot schema)
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
         VALUES ('r_bad01', 'Corrupt', NULL, '{"at":"2026-10-01T09:00:00Z","kind":"at"}', 'active', 'send_now', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(listRemindersSync(driver)).toEqual([]); // list reads skip the corrupt row instead of failing
      expect(nextReminderDueMs(driver)).toBeNull(); // and so does the alarm computation
    }
    // A corrupt active reminder is left out of dispatch but reported, and a good one still fires.
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
         VALUES ('r_bad01', 'Corrupt', NULL, '{"at":"2026-10-01T09:00:00Z","kind":"at"}', 'active', 'send_now', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(dispatchDueRemindersSync(driver, new Date('2026-10-02T00:00:00Z')).corrupt).toBe(1);
    }
    // Reminder firing: outcome is CHECK-enforced by SQLite; malformed reminder_id passes SQLite and fails Valibot on read
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      expect(() =>
        driver.run(
          `INSERT INTO reminder_firings (id, reminder_id, task_id, title, fire_at, due_at, outcome, created_at)
           VALUES (1, 'r_bad01', NULL, 'Corrupt', '2026-10-01T09:00:00Z', '2026-10-01T09:00:00Z', 'exploded', '2026-10-01T09:00:00Z')`,
        ),
      ).toThrow(/CHECK/i);
      driver.run(
        `INSERT INTO reminder_firings (id, reminder_id, task_id, title, fire_at, due_at, outcome, created_at)
         VALUES (1, 'bad_id', NULL, 'Corrupt', '2026-10-01T09:00:00Z', '2026-10-01T09:00:00Z', 'notify', '2026-10-01T09:00:00Z')`,
      );
      expect(() => listReminderFiringsSync(driver, { limit: 10 })).toThrow(StoredRowValidationError);
    }
    // Task link with short task IDs (passes SQLite GLOB 't_*', fails TaskIdSchema regex)
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO tasks (id, title, status, created_at, updated_at)
         VALUES ('t_a', 'A', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
                ('t_b', 'B', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      driver.run(
        `INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_a', 't_b', 'blocks')`,
      );
      expect(() => listAllLinksSync(driver)).toThrow(StoredRowValidationError); // derived reads stay strict
    }
  });
});
