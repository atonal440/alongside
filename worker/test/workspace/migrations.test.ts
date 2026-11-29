import { describe, expect, it } from 'vitest';
import {
  WORKSPACE_TABLES,
  WORKSPACE_TRIGGER_NAMES,
  applyWorkspaceMigrations,
} from '../../src/workspace/migrations';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';
import { sqliteD1 } from '../helpers/sqliteD1';

describe('workspace SQLite migrations', () => {
  it('is idempotent and creates all 16 tables, 60 triggers, and singletons', () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    applyWorkspaceMigrations(driver);

    const applied = driver.exec<{ id: string }>('SELECT id FROM _schema_migrations ORDER BY id');
    expect(applied.map(r => r.id)).toEqual(['001_workspace_baseline']);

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
    expect(triggers).toHaveLength(60);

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

  it('matches worker/schema.sql columns and triggers for every workspace table', async () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);

    const { d1 } = sqliteD1('fresh');

    const d1Triggers = (
      await d1.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all<{ name: string }>()
    ).results.map(r => r.name);
    const doTriggers = driver
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
      .map(r => r.name);
    expect(doTriggers).toEqual(d1Triggers);

    for (const table of WORKSPACE_TABLES) {
      const d1Cols = (await d1.prepare(`PRAGMA table_info(${table})`).all<{ name: string; type: string }>()).results.map(
        c => `${c.name}:${c.type}`,
      );
      const doCols = driver
        .exec<{ name: string; type: string }>(`PRAGMA table_info(${table})`)
        .map(c => `${c.name}:${c.type}`);
      expect(doCols, `column mismatch on table ${table}`).toEqual(d1Cols);
    }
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
