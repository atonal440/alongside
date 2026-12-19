import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import {
  WORKSPACE_MIGRATIONS,
  WORKSPACE_TABLE_STATEMENTS,
  WORKSPACE_TABLES,
  WORKSPACE_TRIGGER_NAMES,
  WORKSPACE_TRIGGER_STATEMENTS,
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
import { WORKSPACE_TABLE_COLUMN_SPEC } from '../../src/workspace/tables';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';

const NameRowSchema = v.strictObject({ name: v.string() });
const TableInfoRowSchema = v.object({ name: v.string() });
const TriggerSqlRowSchema = v.strictObject({ name: v.string(), sql: v.string() });
const FeedTailRowSchema = v.strictObject({ seq: v.number(), entity: v.string(), entity_key: v.string() });
const RevisionValueRowSchema = v.strictObject({ revision: v.number() });

describe('workspace SQLite migrations', () => {
  it('is idempotent and creates all 22 tables, 66 triggers, and singletons', () => {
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
    expect(triggers).toHaveLength(66);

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
    for (const sql of WORKSPACE_TRIGGER_STATEMENTS) if (!/ON reminders|'reminder'/.test(sql)) driver.run(sql);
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

  it('matches PRAGMA table_info column names and order for all 22 workspace tables', () => {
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

  it('throws on corrupt task/link rows and skips corrupt rows in plain list reads', () => {
    // Task with due_all_day = 2
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO tasks (id, title, status, due_all_day, created_at, updated_at)
         VALUES ('t_bad01', 'Corrupt', 'pending', 2, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(() => getTaskSync(driver, 't_bad01')).toThrow(StoredRowValidationError);
    }
    // Project with invalid status
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO projects (id, title, status, created_at, updated_at)
         VALUES ('p_bad01', 'Corrupt', 'deleted', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(listProjectsSync(driver)).toEqual([]); // list reads skip the corrupt row instead of failing
    }
    // Duty with invalid status
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO duties (id, title, task_type, rrule, dtstart, status, catch_up, created_at, updated_at)
         VALUES ('d_bad01', 'Corrupt', 'action', 'FREQ=DAILY', '2026-10-01T09:00:00Z', 'broken', 'next', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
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
    // Task link with invalid link_type
    {
      const driver = new NodeSqlDriver();
      applyWorkspaceMigrations(driver);
      driver.run(
        `INSERT INTO tasks (id, title, status, created_at, updated_at)
         VALUES ('t_aaa01', 'A', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
                ('t_bbb01', 'B', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      driver.run(
        `INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_aaa01', 't_bbb01', 'parent')`,
      );
      expect(() => listAllLinksSync(driver)).toThrow(StoredRowValidationError); // derived reads stay strict
    }
  });
});
