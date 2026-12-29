import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeRestoreState, finishAbandonedRollback, rollBack, type RollbackObjects } from '../../src/restorePoints';
import { CommandError } from '../../src/domain/commands';
import { WORKSPACE_MIGRATIONS, applyWorkspaceMigrations } from '../../src/workspace/migrations';
import {
  finishRollback, goBack, joinCarry, migrateWithRestorePoint, prepareRollback, readRestoreState, recordRestorePoint, splitCarry, usableBookmark,
  type PointInTimeStorage, type RollbackCarry,
} from '../../src/workspace/restorePoints';
import { captureRpc } from '../../src/workspace/rpc';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';
import type { RollbackTarget } from '@shared/wire/restorePoints';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'restore-points-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Stands in for the Durable Object and its history: a bookmark is a file copy of the database, and a restart swaps it in. */
class FakeObject implements PointInTimeStorage {
  driver = new NodeSqlDriver();
  session = 0;
  known: { id: string }[] = [...WORKSPACE_MIGRATIONS];
  private count = 0;
  private next: string | null = null;
  private times: { at: number; bookmark: string }[] = [];

  private file(bookmark: string): string {
    return join(dir, `${bookmark}.sqlite`);
  }

  async getCurrentBookmark(): Promise<string> {
    const bookmark = `0000000a-${String(++this.count).padStart(8, '0')}`;
    this.driver.db.exec(`VACUUM INTO '${this.file(bookmark)}'`);
    return bookmark;
  }

  async mark(at: number): Promise<void> {
    this.times.push({ at, bookmark: await this.getCurrentBookmark() });
  }

  async getBookmarkForTime(time: number | Date): Promise<string> {
    const found = this.times.filter(entry => entry.at <= Number(time)).at(-1);
    if (!found) throw new Error('Requested time is before this database existed.'); // Also for the present, in its first minutes.
    return found.bookmark;
  }

  async onNextSessionRestoreBookmark(bookmark: string): Promise<string> {
    if (this.next !== null) throw new Error('A restore is already scheduled for this session.'); // As Cloudflare does.
    if (bookmark === 'nonsense') throw new Error('Invalid bookmark.');
    const undo = await this.getCurrentBookmark();
    this.next = bookmark;
    return undo;
  }

  async start(): Promise<void> {
    this.session++;
    if (this.next) {
      const copy = join(dir, `live-${this.session}.sqlite`);
      const source = new DatabaseSync(this.file(this.next));
      source.exec(`VACUUM INTO '${copy}'`);
      source.close();
      this.driver = new NodeSqlDriver(new DatabaseSync(copy));
      this.next = null;
    }
    await migrateWithRestorePoint(this.driver, this, driver => {
      applyWorkspaceMigrations(driver);
      for (const { id } of this.known) driver.run('INSERT OR IGNORE INTO _schema_migrations (id, applied_at) VALUES (?, ?)', id, new Date().toISOString());
    }, this.known);
  }

  journal: RollbackCarry | null = null;
  open: RollbackCarry | null = null;
  objects: RollbackObjects = {
    workspace: () => ({
      rpcPrepareRollback: (target: RollbackTarget) => captureRpc(async () => structuredClone(this.open = await prepareRollback(this.driver, this, target))),
      rpcRestart: async (marker: string) => {
        const answer = await captureRpc<null>(async () => {
          if (this.open?.marker !== marker) throw new CommandError({ code: 'rollback_not_done', path: [], message: '', retryable: false, recoveryHint: '' }, 500);
          await goBack(this, this.open);
          return null;
        });
        this.open = null;
        if (!answer.ok) return answer;
        await this.start();
        throw new Error('aborted');
      },
      rpcFinishRollback: (carry: RollbackCarry) => captureRpc(() => finishRollback(this.driver, carry)),
    }),
    journal: () => ({
      rpcReadRollbackJournal: async () => this.journal,
      rpcWriteRollbackJournal: async (carry: RollbackCarry | null) => { this.journal = carry; },
    }),
  };

  /** The same objects, with some calls to the workspace failing. */
  failing(calls: Partial<ReturnType<RollbackObjects['workspace']>>): RollbackObjects {
    return { ...this.objects, workspace: () => ({ ...this.objects.workspace(), ...calls }) };
  }

  async addTask(id: string): Promise<void> {
    await new WorkspaceEngine(this.driver).callMcpTool('add_task', { title: id });
  }

  titles(): string[] {
    return this.driver.exec('SELECT title FROM tasks ORDER BY title').map(row => String(row.title));
  }

  epoch(): number {
    return Number(this.driver.first('SELECT epoch FROM sync_metadata')!.epoch);
  }

  async list() {
    return describeRestoreState(await readRestoreState(this.driver, this), this.known);
  }
}

async function started(): Promise<FakeObject> {
  const object = new FakeObject();
  await object.start();
  return object;
}

const NEXT = { id: '999_next' };
const token = (driver: NodeSqlDriver, hash: string) =>
  driver.run("INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, family_id, expires_at) VALUES (?, 'access', 'c', 'mcp', 'f', 1)", hash);

describe('restore points', () => {
  it('keeps one before a database change, but not for a new workspace', async () => {
    const object = await started();
    expect((await object.list()).points).toEqual([]);

    await object.addTask('before');
    object.known.push(NEXT);
    await object.start();
    await object.start();
    const { points, available } = await object.list();
    expect(available).toBe(true);
    expect(points).toMatchObject([{ reason: 'migration', migrations: ['999_next'], reapplies: ['999_next'], newer: [] }]);
  });

  it('leaves no trail of points when a change fails at every start, and keeps the point of one that got partway', async () => {
    const object = await started();
    const fail = () => { throw new Error('bad change'); };
    for (let i = 0; i < 3; i++) await expect(migrateWithRestorePoint(object.driver, object, fail, [...object.known, NEXT])).rejects.toThrow('bad change');
    expect((await object.list()).points).toEqual([]);

    await expect(migrateWithRestorePoint(object.driver, object, driver => {
      driver.run("INSERT INTO _schema_migrations (id, applied_at) VALUES ('999_next', '2030-01-01T00:00:00.000Z')");
      fail();
    }, [...object.known, NEXT, { id: '999_other' }])).rejects.toThrow('bad change');
    expect((await object.list()).points).toHaveLength(1);
  });

  it('still makes the change when the storage gives no bookmark', async () => {
    const object = await started();
    vi.spyOn(object, 'getCurrentBookmark').mockRejectedValue(new Error('no history'));
    const migrate = vi.fn();
    await migrateWithRestorePoint(object.driver, object, migrate, [...object.known, NEXT]);
    expect(migrate).toHaveBeenCalledOnce();
    expect(await usableBookmark({ ...object, getCurrentBookmark: async () => '00000000-00000000' } as unknown as PointInTimeStorage)).toBeNull();
  });

  it('forgets points older than the 30 days Cloudflare keeps', async () => {
    const object = await started();
    recordRestorePoint(object.driver, { bookmark: 'b-old00000', reason: 'import' }, new Date(Date.now() - 31 * 86_400_000));
    expect((await object.list()).points).toEqual([]);
    recordRestorePoint(object.driver, { bookmark: 'b-new00000', reason: 'import' });
    expect(object.driver.exec('SELECT bookmark FROM _restore_points')).toEqual([{ bookmark: 'b-new00000' }]);
  });
});

describe('rolling back', () => {
  it('undoes a database change after its code is reverted, and can be undone', async () => {
    const object = await started();
    await object.addTask('before');
    object.known.push(NEXT);
    await object.start();
    await object.addTask('after');
    const [point] = (await object.list()).points;

    object.known.pop(); // The pull request is reverted, and the old version is deployed.
    expect((await object.list()).points[0]!.reapplies).toEqual([]);
    const result = await rollBack(object.objects, { bookmark: point!.bookmark }, 0);
    expect(object.titles()).toEqual(['before']);
    expect(object.driver.exec("SELECT id FROM _schema_migrations WHERE id = '999_next'")).toEqual([]);
    const { points } = await object.list();
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ bookmark: result.undo.bookmark, reason: 'rollback', newer: ['999_next'] });

    await rollBack(object.objects, result.undo, 0);
    expect(object.titles()).toEqual(['after', 'before']);
    expect((await object.list()).points).toHaveLength(3);
  });

  it('makes every app load everything again, also after several rollbacks', async () => {
    const object = await started();
    await object.mark(Date.now());
    await new Promise(resolve => setTimeout(resolve, 5));
    const at = new Date().toISOString() as Extract<RollbackTarget, { at: unknown }>['at'];
    await object.addTask('later');
    const seen = new Set([object.epoch()]);
    for (let i = 1; i <= 3; i++) {
      await rollBack(object.objects, { at }, 0);
      expect(object.titles()).toEqual([]);
      expect(object.epoch()).toBeGreaterThan(Math.max(...seen));
      seen.add(object.epoch());
    }
  });

  it('keeps sign-ins and rung reminders as they are now', async () => {
    const object = await started();
    token(object.driver, 'revoked');
    const bookmark = await object.getCurrentBookmark();
    object.driver.run("DELETE FROM oauth_tokens WHERE token_hash = 'revoked'");
    token(object.driver, 'current');
    object.driver.run("INSERT INTO reminder_firings (reminder_id, title, fire_at, due_at, outcome, created_at) VALUES ('r_1', 'x', 'a', 'b', 'notify', 'c')");
    await rollBack(object.objects, { bookmark } as RollbackTarget, 0);
    expect(object.driver.exec('SELECT token_hash FROM oauth_tokens')).toEqual([{ token_hash: 'current' }]);
    expect(object.driver.exec('SELECT reminder_id FROM reminder_firings')).toEqual([{ reminder_id: 'r_1' }]);
  });

  it('signs assistants out, rather than fail, when their rows no longer fit', async () => {
    const object = await started();
    token(object.driver, 'old');
    const carry = await prepareRollback(object.driver, object, { bookmark: await object.getCurrentBookmark() } as RollbackTarget);
    object.driver.run('DELETE FROM _rollback_marker'); // As the restored database would be.
    expect(finishRollback(object.driver, { ...carry, oauth: { ...carry.oauth, oauth_tokens: [{ token_hash: 'x', unknown_column: 1 }] } })).toBe(true);
    expect(object.driver.exec('SELECT * FROM oauth_tokens')).toEqual([]);
  });

  it('refuses a time outside the history', async () => {
    const object = await started();
    for (const at of ['2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
      await expect(rollBack(object.objects, { at } as RollbackTarget, 0)).rejects.toMatchObject({ detail: { code: 'restore_time_out_of_range' } });
    }
    expect(object.session).toBe(1);
  });

  it('finishes later when the last step fails, without forgetting what it had to keep', async () => {
    const object = await started();
    token(object.driver, 'revoked');
    const bookmark = await object.getCurrentBookmark();
    object.driver.run('UPDATE sync_metadata SET epoch = 5');
    object.driver.run('DELETE FROM oauth_tokens');
    const broken = object.failing({ rpcFinishRollback: async () => { throw new Error('down'); } });
    const failure = await rollBack(broken, { bookmark } as RollbackTarget, 0).catch(error => error as CommandError);
    expect(failure).toBeInstanceOf(CommandError);
    expect((failure as CommandError).detail).toMatchObject({ code: 'rollback_unfinished', recoveryHint: expect.stringContaining('0000000a-') });

    await expect(finishAbandonedRollback(object.objects)).rejects.toMatchObject({ detail: { code: 'rollback_in_progress' } });
    await finishAbandonedRollback(object.objects, Date.now() + 120_000);
    expect(object.epoch()).toBe(6);
    expect(object.driver.exec('SELECT * FROM oauth_tokens')).toEqual([]);
    expect((await object.list()).points).toMatchObject([{ reason: 'rollback' }]);
    expect(object.journal).toBeNull();
  });

  it('says so, and touches nothing, when the workspace did not go back', async () => {
    const object = await started();
    const bookmark = await object.getCurrentBookmark();
    await object.addTask('kept');
    const epoch = object.epoch();
    await expect(rollBack(object.failing({ rpcRestart: async () => { throw new Error('lost'); } }), { bookmark } as RollbackTarget, 0)).rejects.toMatchObject({ detail: { code: 'rollback_not_done' } });
    expect([object.titles(), object.epoch(), object.journal]).toEqual([['kept'], epoch, null]);
  });

  it('asks for the restart again when the first call for it got lost', async () => {
    const object = await started();
    const bookmark = await object.getCurrentBookmark();
    await object.addTask('gone');
    let calls = 0;
    const real = object.objects.workspace();
    const lossy = object.failing({
      rpcRestart: async marker => { if (++calls > 1) return real.rpcRestart(marker); throw new Error('lost'); },
      rpcFinishRollback: async carry => calls > 1 ? real.rpcFinishRollback(carry)
        : captureRpc(() => { throw new CommandError({ code: 'rollback_in_progress', path: [], message: '', retryable: true, recoveryHint: '' }, 503); }),
    });
    await expect(rollBack(lossy, { bookmark } as RollbackTarget, 0)).resolves.toMatchObject({ rolledBack: true });
    expect([calls, object.titles()]).toEqual([2, []]);
  });

  it('believes the database, not a repeated restart call that the restarted workspace refused', async () => {
    const object = await started();
    const bookmark = await object.getCurrentBookmark();
    await object.addTask('gone');
    const real = object.objects.workspace();
    const repeated = object.failing({ rpcRestart: async marker => { await real.rpcRestart(marker).catch(() => null); return real.rpcRestart(marker); } });
    await expect(rollBack(repeated, { bookmark } as RollbackTarget, 0)).resolves.toMatchObject({ rolledBack: true });
    expect(object.titles()).toEqual([]);
  });

  it('refuses an unknown point without restarting, and leaves nothing behind', async () => {
    const object = await started();
    await object.addTask('kept');
    await expect(rollBack(object.objects, { bookmark: 'nonsense' } as RollbackTarget, 0)).rejects.toMatchObject({ detail: { code: 'restore_point_not_found' } });
    await object.start();
    expect([object.titles(), object.journal]).toEqual([['kept'], null]);
  });

  it('schedules nothing before the restart, so a rollback given up on never happens', async () => {
    const object = await started();
    const bookmark = await object.getCurrentBookmark();
    await object.addTask('kept');
    await prepareRollback(object.driver, object, { bookmark } as RollbackTarget);
    await object.start();
    expect(object.titles()).toEqual(['kept']);
  });

  it('can run the last step twice without bringing back access revoked in between', async () => {
    const object = await started();
    token(object.driver, 'later-revoked');
    const carry = await prepareRollback(object.driver, object, { bookmark: await object.getCurrentBookmark() } as RollbackTarget);
    await goBack(object, carry);
    await object.start();
    expect(finishRollback(object.driver, carry)).toBe(true);
    const epoch = object.epoch();
    object.driver.run('DELETE FROM oauth_tokens');
    expect(finishRollback(object.driver, carry)).toBe(true);
    expect([object.epoch(), object.driver.exec('SELECT * FROM oauth_tokens')]).toEqual([epoch, []]);
  });

  it('never hands out a revision twice, so an edit queued before the rollback cannot match by accident', async () => {
    const object = await started();
    await object.addTask('task');
    object.driver.run("INSERT INTO user_preferences (key, value) VALUES ('sort_by', 'due') ON CONFLICT DO NOTHING");
    const revisions = () => object.driver.exec("SELECT revision FROM entity_versions UNION ALL SELECT revision FROM sync_aux_versions WHERE entity = 'preference'").map(row => Number(row.revision));
    const structural = () => Number(object.driver.first('SELECT structural_revision AS n FROM workspace_versions')!.n);
    const bookmark = await object.getCurrentBookmark();
    for (const title of ['a', 'b', 'c']) object.driver.run('UPDATE tasks SET title = ?', title);
    const [highest, before] = [Math.max(...revisions()), structural()];
    await rollBack(object.objects, { bookmark } as RollbackTarget, 0);
    expect(object.titles()).toEqual(['task']);
    expect(Math.min(...revisions())).toBeGreaterThan(highest);
    expect(structural()).toBeGreaterThan(before);
    await expect(new WorkspaceEngine(object.driver).callCommandTool('get_workspace_snapshot', {})).resolves.toBeDefined();
  });

  it('keeps a journal entry of any size in pieces that fit', async () => {
    const object = await started();
    const carry = await prepareRollback(object.driver, object, { bookmark: await object.getCurrentBookmark() } as RollbackTarget);
    const big = { ...carry, firings: Array.from({ length: 20_000 }, (_, id) => ({ id, reminder_id: 'r_é'.repeat(20) })) };
    const pieces = splitCarry(big);
    expect(pieces.length).toBeGreaterThan(1);
    expect(joinCarry(pieces)).toEqual(big);
    expect(joinCarry([])).toBeNull();
  });
});
