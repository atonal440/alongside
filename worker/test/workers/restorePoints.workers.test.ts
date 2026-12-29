import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker, { type Env } from '../../src/index';
import { DoWorkspaceBackend, ROLLBACK_JOURNAL_NAME, resolveWorkspaceStub } from '../../src/workspace/doBackend';

const testEnv = { ...(env as unknown as Env), AUTH_TOKEN: 'workers-test-token', MAINTENANCE_READ_ONLY: 'false' };
const call = (path: string, init: RequestInit = {}, token = 'workers-test-token', overrides: Partial<Env> = {}) =>
  worker.fetch(new Request(`https://alongside.example${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, Origin: 'https://app.example' } }), { ...testEnv, ...overrides });

// The local runtime keeps no history, so the rollback itself is covered by test/workspace/restorePoints.test.ts.
describe('restore points on the Workers runtime', () => {
  it('starts, says that no history is kept here, and refuses to roll back', async () => {
    const listed = await call('/api/v2/restore-points');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ contractVersion: 2, available: false, earliest: null, points: [] });

    // No client header: an app this server calls out of date can still roll back.
    const refused = await call('/api/v2/rollback', { method: 'POST', body: JSON.stringify({ contractVersion: 2, target: { at: '2026-12-01T00:00:00Z' } }) });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'rollback_unavailable' } });
  });

  it('checks the token, the body and maintenance mode', async () => {
    expect((await call('/api/v2/restore-points', {}, 'wrong')).status).toBe(401);
    const post = { method: 'POST', body: '{"contractVersion":2,"target":{}}' };
    expect((await call('/api/v2/rollback', post)).status).toBe(400);
    expect((await call('/api/v2/rollback', post, undefined, { MAINTENANCE_READ_ONLY: 'true' })).status).toBe(503);
  });

  it('keeps everyone out while going back, survives the restart, and remembers in the other object', async () => {
    const stub = () => resolveWorkspaceStub(testEnv, 'test:rollback-restart');
    const read = () => new DoWorkspaceBackend(stub()).callCommandTool('get_workspace_snapshot', {});
    await read();
    const carry = { marker: 'm', bookmark: 'b', startedAt: new Date().toISOString(), epoch: 7, revision: 40, structuralRevision: 40, undo: 'undo-bookmark', points: [], oauth: {}, firings: [] };
    expect(await stub().rpcRestart('m')).toMatchObject({ ok: false, error: { detail: { code: 'rollback_not_done' } } });
    await runInDurableObject(stub(), (instance, state) => {
      (instance as unknown as { rollingBack: unknown }).rollingBack = carry;
      state.storage.onNextSessionRestoreBookmark = async () => 'undo';
    });
    await expect(read()).rejects.toMatchObject({ status: 503, detail: { code: 'rollback_in_progress' } });
    let restarted = false;
    try { await stub().rpcRestart('m'); } catch { restarted = true; }
    expect(restarted).toBe(true);

    expect(await stub().rpcFinishRollback(carry)).toEqual({ ok: true, value: true });
    expect(await read()).toMatchObject({ cursor: { epoch: 8 } });

    const journal = () => resolveWorkspaceStub(testEnv, 'test:rollback-journal');
    expect(await journal().rpcReadRollbackJournal()).toBeNull();
    await journal().rpcWriteRollbackJournal(carry);
    expect(await journal().rpcReadRollbackJournal()).toEqual(carry);
    await journal().rpcWriteRollbackJournal(null);
    expect(await journal().rpcReadRollbackJournal()).toBeNull();
  });

  it('finishes a rollback before the restarted workspace answers anyone', async () => {
    const stub = () => resolveWorkspaceStub(testEnv);
    const read = () => new DoWorkspaceBackend(stub()).callCommandTool('get_workspace_snapshot', {}) as Promise<{ cursor: { epoch: number } }>;
    const { cursor } = await read();
    const carry = { marker: 'start', bookmark: 'b', startedAt: new Date().toISOString(), epoch: cursor.epoch + 5, revision: 9, structuralRevision: 9, undo: 'u', points: [], oauth: {}, firings: [] };
    const journal = resolveWorkspaceStub(testEnv, ROLLBACK_JOURNAL_NAME);
    await journal.rpcWriteRollbackJournal(carry);
    await runInDurableObject(stub(), (_, state) => { state.abort(); }).catch(() => undefined);
    expect((await read()).cursor.epoch).toBe(cursor.epoch + 6);
    expect(await stub().rpcFinishRollback(carry)).toEqual({ ok: true, value: true });
    expect((await read()).cursor.epoch).toBe(cursor.epoch + 6);
    await journal.rpcWriteRollbackJournal(null);
  });

  it('answers sign-ins with a retry while closed, and keeps the alarm for when it opens again', async () => {
    const stub = resolveWorkspaceStub(testEnv);
    const close = (value: unknown) => runInDurableObject(stub, async (instance, state) => {
      (instance as unknown as { rollingBack: unknown }).rollingBack = value;
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await close({ marker: 'closed' });
    const answer = await call('/mcp', { method: 'POST', body: '{}' }, 'some-oauth-token');
    expect(answer.status).toBe(503);
    expect(answer.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await answer.json()).toMatchObject({ error: { code: 'rollback_in_progress' } });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).not.toBeNull();
    await close(null);
  });
});
