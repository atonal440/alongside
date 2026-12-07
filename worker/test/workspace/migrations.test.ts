import { describe, expect, it } from 'vitest';
import {
  D1_WORKSPACE_TABLES,
  WORKSPACE_TABLE_STATEMENTS,
  WORKSPACE_TABLES,
  WORKSPACE_TRIGGER_NAMES,
  WORKSPACE_TRIGGER_STATEMENTS,
  applyWorkspaceMigrations,
} from '../../src/workspace/migrations';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';
import { sqliteD1 } from '../helpers/sqliteD1';

describe('workspace SQLite migrations', () => {
  it('is idempotent and creates all 20 tables, 66 triggers, and singletons', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    applyWorkspaceMigrations(driver);

    const applied = driver.exec<{ id: string }>('SELECT id FROM _schema_migrations ORDER BY id');
    expect(applied.map(r => r.id)).toEqual(['001_workspace_baseline', '002_reminders', '003_reminder_firings', '004_push']);

    const tables = driver
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '_schema_migrations' ORDER BY name",
      )
      .map(r => r.name);
    expect(tables).toEqual([...WORKSPACE_TABLES].sort());

    const triggers = driver
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
      .map(r => r.name);
    expect(triggers).toEqual([...WORKSPACE_TRIGGER_NAMES].sort());
    expect(triggers).toHaveLength(66);

    expect(driver.first<{ structural_revision: number }>('SELECT structural_revision FROM workspace_versions WHERE id=1')).toEqual({
      structural_revision: 0,
    });
    expect(
      driver.first<{ epoch: number; watermark: number; retention_floor: number }>(
        'SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id=1',
      ),
    ).toEqual({
      epoch: 0,
      watermark: 0,
      retention_floor: 0,
    });
  });

  it('matches worker/schema.sql columns and triggers for every table D1 also has', async () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);

    const { d1 } = sqliteD1('fresh');

    const d1Triggers = (
      await d1.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all<{ name: string }>()
    ).results.map(r => r.name);
    const doTriggers = driver
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
      .map(r => r.name)
      // Reminders exist only in the Durable Object workspace.
      .filter(name => !name.startsWith('reminders_') && !name.startsWith('sync_reminder_'));
    expect(doTriggers).toEqual(d1Triggers);

    for (const table of D1_WORKSPACE_TABLES) {
      const d1Cols = (await d1.prepare(`PRAGMA table_info(${table})`).all<{ name: string; type: string }>()).results.map(
        c => `${c.name}:${c.type}`,
      );
      const doCols = driver
        .exec<{ name: string; type: string }>(`PRAGMA table_info(${table})`)
        .map(c => `${c.name}:${c.type}`);
      expect(doCols, `column mismatch on table ${table}`).toEqual(d1Cols);
    }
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
    const triggers = driver.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").map(r => r.name);
    expect(triggers).toEqual([...WORKSPACE_TRIGGER_NAMES].sort());
    driver.run(`INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
      VALUES ('r_new001', 'Call', NULL, '{"kind":"at","at":"2026-12-07T09:00:00Z"}', 'active', 'send_now', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z')`);
    // The sequence continues after the deleted top row instead of reusing its number.
    const latest = driver.first<{ seq: number; entity: string; entity_key: string }>('SELECT seq, entity, entity_key FROM sync_feed ORDER BY seq DESC LIMIT 1');
    expect(latest).toEqual({ seq: 3, entity: 'reminder', entity_key: 'r_new001' });
    driver.run("UPDATE tasks SET title='Oldest' WHERE id='t_old001'");
    expect(driver.first<{ revision: number }>("SELECT revision FROM entity_versions WHERE entity='task' AND entity_key='t_old001'")).toEqual({ revision: 3 });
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
});
