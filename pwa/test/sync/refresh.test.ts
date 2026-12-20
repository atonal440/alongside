import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { resetPullCache } from '../../src/sync/pull';
import { refreshFromCanonical } from '../../src/sync/refresh';
import { loadView } from '../../src/sync/view';
import { idbQueueOp, idbGetPendingOps } from '../../src/idb/pendingOps';
import { idbLandOp, idbGetLandedOps } from '../../src/idb/landedOps';
import type { CommandId } from '@shared/parse';
import type { Intent } from '../../src/sync/intent';
import { installFetchStub, type FetchStub } from '../helpers/fetchStub';
import { config, page, projectImage, snapshot, taskImage } from '../helpers/syncFixtures';

let stub: FetchStub;
beforeEach(async () => { closeDb(); await resetIdb(); resetPullCache(); stub = installFetchStub(); });
afterEach(() => stub.restore());
const queue = (commandId: string, intent: Record<string, unknown>, base: number | null) =>
  idbQueueOp({ op: 'command', commandId: commandId as CommandId, intent: intent as Intent, base });
const snap = (entities: unknown[]) => stub.respondWith({ method: 'GET', path: '/api/v2/sync/snapshot' }, { type: 'json', status: 200, body: snapshot({ epoch: 1, sequence: 3 }, entities) });
const link = { entity: 'link', key: JSON.stringify(['t_aaaaa1', 't_bbbbb1', 'blocks']), revision: 1, deletedAt: null, row: { from_task_id: 't_aaaaa1', to_task_id: 't_bbbbb1', link_type: 'blocks' } };

describe('refreshFromCanonical', () => {
  it('returns canonical tasks, projects and links', async () => {
    snap([taskImage('t_aaaaa1', 1), taskImage('t_bbbbb1', 1), projectImage('p_first1', 1), link]);
    const result = await refreshFromCanonical(config);
    expect(result.online).toBe(true);
    expect(result.unchanged).toBe(false);
    expect(result.tasks?.map(t => t.id).sort()).toEqual(['t_aaaaa1', 't_bbbbb1']);
    expect(result.projects).toHaveLength(1);
    expect(result.links).toHaveLength(1);
  });

  it('reports unchanged=true when delta is empty and queue/ledger are clear', async () => {
    snap([taskImage('t_aaaaa1', 1)]);
    await refreshFromCanonical(config);
    stub.respondWith({ method: 'POST', path: '/api/v2/sync/delta' }, { type: 'json', status: 200, body: page(3, 3, 3, false, []).raw });
    const second = await refreshFromCanonical(config);
    expect(second.online).toBe(true);
    expect(second.unchanged).toBe(true);
  });

  it('keeps offline-created tasks (and their queued edits) because pending ops are replayed', async () => {
    await queue('c_cmd01', { kind: 'task.create', id: 't_local0a', title: 'Same title', notes: null, kickoffNote: null, taskType: 'action' }, null);
    await queue('c_cmd02', { kind: 'task.create', id: 't_local0b', title: 'Same title', notes: null, kickoffNote: null, taskType: 'action' }, null);
    await queue('c_cmd03', { kind: 'task.content', id: 't_local0a', notes: 'edited' }, 1);
    snap([taskImage('t_remote1', 1)]);
    const result = await refreshFromCanonical(config);
    expect(result.tasks?.map(t => t.id).sort()).toEqual(['t_local0a', 't_local0b', 't_remote1']);
    expect(result.tasks?.find(t => t.id === 't_local0a')?.notes).toBe('edited');
  });

  it('a failed pull keeps the landed ledger; the ledger is tidied one successful pull after canonical shows it', async () => {
    await queue('c_land001', { kind: 'task.focus', id: 't_aaaaa1', focusedUntil: '2026-10-05T12:00:00Z' }, 1);
    await idbLandOp((await idbGetPendingOps())[0]!, { 'task:t_aaaaa1': 2 });
    stub.networkError({ method: 'GET', path: '/api/v2/sync/snapshot' });
    expect(await refreshFromCanonical(config)).toEqual({ online: false });
    expect(await idbGetLandedOps()).toHaveLength(1);
    expect((await loadView(config.apiBase)).tasks).toEqual([]);
    snap([taskImage('t_aaaaa1', 2)]);
    expect((await refreshFromCanonical(config)).online).toBe(true);
    expect(await idbGetLandedOps()).toHaveLength(1);
    expect((await loadView(config.apiBase)).tasks[0]?.focused_until).toBeNull();
    stub.respondWith({ method: 'POST', path: '/api/v2/sync/delta' }, { type: 'json', status: 200, body: page(3, 3, 3, false, []).raw });
    expect((await refreshFromCanonical(config)).online).toBe(true);
    expect(await idbGetLandedOps()).toEqual([]);
  });

  it('offline reports offline', async () => {
    stub.networkError({ method: 'GET', path: '/api/v2/sync/snapshot' });
    expect(await refreshFromCanonical(config)).toEqual({ online: false });
  });
});

describe('loadView', () => {
  it('is just the queue before the first pull', async () => {
    await queue('c_cmd01', { kind: 'task.create', id: 't_local01', title: 'Offline first', notes: null, kickoffNote: null, taskType: 'action' }, null);
    const view = await loadView(config.apiBase);
    expect(view.tasks.map(t => t.title)).toEqual(['Offline first']);
  });

  it('reads the stored canonical workspace plus the queue without the network', async () => {
    snap([taskImage('t_aaaaa1', 1, { title: 'Server' })]);
    await refreshFromCanonical(config);
    await queue('c_cmd02', { kind: 'task.content', id: 't_aaaaa1', title: 'Mine' }, 1);
    resetPullCache();
    const view = await loadView(config.apiBase);
    expect(view.tasks.map(t => t.title)).toEqual(['Mine']);
    expect(stub.calls).toHaveLength(1);
  });

  it('ignores a cache written for another server', async () => {
    snap([taskImage('t_aaaaa1', 1)]);
    await refreshFromCanonical(config);
    expect((await loadView('http://other.example')).tasks).toEqual([]);
  });
});
