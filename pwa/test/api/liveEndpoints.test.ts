import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { api } from '../../src/api/endpoints';
import { installFetchStub, type FetchStub } from '../helpers/fetchStub';
import { parseCommandEnvelope } from '@shared/wire/commands';
import { parseTaskId, type CommandId, type DutyId, type NonEmptyString, type TaskId } from '@shared/parse';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { resetPullCache } from '../../src/sync/pull';
import { refreshFromCanonical } from '../../src/sync/refresh';
import { idbQueueOp } from '../../src/idb/pendingOps';
import { flushPendingOps } from '../../src/api/sync';
import { config, dutyImage, dutyRow, projectImage, snapshot, taskImage, taskRow } from '../helpers/syncFixtures';

let stub: FetchStub;
beforeEach(async () => { closeDb(); await resetIdb(); resetPullCache(); stub = installFetchStub(); });
afterEach(() => stub.restore());

describe('live PWA API boundaries', () => {
  it('api.entity validates entity identity match and rejects mismatched IDs', async () => {
    const id = parseTaskId('t_abc001');
    if (!id.ok) throw new Error();
    const valid = { contractVersion: 2, entity: 'task', id: 't_abc001', structuralRevision: 3, row: taskRow('t_abc001'), version: { revision: 2, deletedAt: null } };
    stub.respondWith({ method: 'POST', path: '/api/v2/entity' }, { type: 'json', status: 200, body: valid });
    expect(await api.entity({ entity: 'task', id: id.value }, config)).toEqual({ kind: 'ok', value: valid });

    stub.respondWith({ method: 'POST', path: '/api/v2/entity' }, { type: 'json', status: 200, body: { ...valid, id: 't_other1', row: taskRow('t_other1') } });
    expect((await api.entity({ entity: 'task', id: id.value }, config)).kind).toBe('contract');
  });

  it('api.applyChanges parses valid receipts and rejects contract violations', async () => {
    const env = parseCommandEnvelope({ contractVersion: 2, commandId: 'c_live01', actor: 'user', commands: [{ kind: 'task.type.set', id: 't_abc001', expectedRevision: 1, taskType: 'plan' }] });
    if (!env.ok) throw new Error();
    const row = taskRow('t_abc001');
    const receipt = {
      contractVersion: 2, commandId: 'c_live01', payloadHash: 'a'.repeat(64), serverNow: '2026-10-01T10:00:00.000Z', applied: true, warnings: [], refs: {},
      changes: [{ entity: 'task', id: 't_abc001', before: { row, revision: 1 }, after: { row: { ...row, task_type: 'plan' }, revision: 2 } }],
    };
    stub.respondWith({ method: 'POST', path: '/api/v2/changes' }, { type: 'json', status: 200, body: receipt });
    expect(await api.applyChanges(env.value, config)).toEqual({ kind: 'ok', value: receipt });
  });

  it('api.interpretQuickAdd validates model response shape', async () => {
    stub.respondWith({ method: 'POST', path: '/api/v2/quick-add/interpret' }, { type: 'json', status: 200, body: { title: 'Call Mom', notes: null, task_type: 'action' } });
    expect(await api.interpretQuickAdd('call mom', config)).toEqual({ kind: 'ok', value: { title: 'Call Mom', notes: null, task_type: 'action' } });

    stub.respondWith({ method: 'POST', path: '/api/v2/quick-add/interpret' }, { type: 'json', status: 200, body: { title: 'Call Mom', notes: null, task_type: 'bogus' } });
    expect((await api.interpretQuickAdd('call mom', config)).kind).toBe('contract');
  });

  it('non-structural command flushes directly from local canonical cache without calling /api/v2/entity', async () => {
    stub.respondWith({ method: 'GET', path: '/api/v2/sync/snapshot' }, { type: 'json', status: 200, body: snapshot({ epoch: 1, sequence: 2 }, [taskImage('t_abc001', 3, { notes: 'keep' })]) });
    await refreshFromCanonical(config);

    await idbQueueOp({ op: 'command', commandId: 'c_fast01' as CommandId, intent: { kind: 'task.content', id: 't_abc001' as TaskId, title: 'Updated' as NonEmptyString<200> }, base: 3 });
    const row = taskRow('t_abc001', { notes: 'keep' });
    stub.respondWith({ method: 'POST', path: '/api/v2/changes' }, {
      type: 'json', status: 200, body: {
        contractVersion: 2, commandId: 'c_fast01', payloadHash: 'a'.repeat(64), serverNow: '2026-10-02T10:00:00.123Z', applied: true, warnings: [], refs: {},
        changes: [{ entity: 'task', id: 't_abc001', before: { revision: 3, row }, after: { revision: 4, row: { ...row, title: 'Updated' } } }],
      },
    });
    const summary = await flushPendingOps(config);
    expect(summary).toMatchObject({ flushed: 1, rejected: [], halted: false });
    expect(stub.calls.filter(c => c.path.endsWith('/api/v2/entity'))).toHaveLength(0);
    expect(stub.calls.filter(c => c.path.endsWith('/api/v2/changes'))).toHaveLength(1);
  });

  it('a routine template edit still reads its project fresh: the cached project revision can be stale', async () => {
    stub.respondWith({ method: 'GET', path: '/api/v2/sync/snapshot' }, { type: 'json', status: 200, body: snapshot({ epoch: 1, sequence: 2 }, [
      projectImage('p_proj01', 2), dutyImage('d_abc001', 3, { project_id: 'p_proj01' }),
    ]) });
    await refreshFromCanonical(config);

    await idbQueueOp({ op: 'command', commandId: 'c_duty01' as CommandId, intent: { kind: 'duty.content', id: 'd_abc001' as DutyId, title: 'Renamed' as NonEmptyString<200>, notes: null, taskType: 'action', catchUp: 'next' }, base: 3 });
    const project = projectImage('p_proj01', 5);
    stub.respondWith({ method: 'POST', path: '/api/v2/entity' }, { type: 'json', status: 200, body: {
      contractVersion: 2, entity: 'duty', id: 'd_abc001', structuralRevision: 7, row: dutyRow('d_abc001', { project_id: 'p_proj01' }), version: { revision: 3, deletedAt: null },
    } });
    stub.respondWith({ method: 'POST', path: '/api/v2/entity' }, { type: 'json', status: 200, body: {
      contractVersion: 2, entity: 'project', id: 'p_proj01', structuralRevision: 7, row: project.row, version: { revision: 5, deletedAt: null },
    } });
    stub.respondWith({ method: 'POST', path: '/api/v2/changes' }, { type: 'json', status: 200, body: {
      contractVersion: 2, commandId: 'c_duty01', payloadHash: 'a'.repeat(64), serverNow: '2026-10-02T10:00:00.123Z', applied: true, warnings: [], refs: {},
      changes: [{ entity: 'duty', id: 'd_abc001', before: { revision: 3, row: dutyRow('d_abc001', { project_id: 'p_proj01' }) },
        after: { revision: 4, row: dutyRow('d_abc001', { project_id: 'p_proj01', title: 'Renamed' }) } }],
    } });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, rejected: [] });
    const sent = stub.calls.filter(c => c.path.endsWith('/api/v2/changes')).map(c => c.body as Record<string, any>);
    expect(sent[0]).toMatchObject({ commands: [{ kind: 'duty.content.set', values: { project: { id: 'p_proj01', expectedRevision: 5 } } }] });
  });
});
