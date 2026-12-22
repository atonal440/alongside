import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { installFetchStub, type FetchStub } from '../helpers/fetchStub';
import { config, dutyRow, reminderRow, taskRow } from '../helpers/syncFixtures';
import { flushPendingOps, _resetStuckNotice } from '../../src/api/sync';
import { idbGetPendingOps, idbQueueOp } from '../../src/idb/pendingOps';
import { idbGetRetainedOps } from '../../src/idb/retainedOps';
import type { CommandId } from '@shared/parse';
import type { Intent } from '../../src/sync/intent';
import { consumeUpgradeRequired } from '../../src/api/client';
import { idbGetLandedOps } from '../../src/idb/landedOps';
import { opsAhead } from '../../src/sync/ledger';
import { predictBase } from '../../src/sync/base';

let stub: FetchStub;
beforeEach(async () => { closeDb(); await resetIdb(); _resetStuckNotice(); stub = installFetchStub(); });
afterEach(() => stub.restore());

const queue = (intent: Record<string, unknown>, base: number | null, commandId = 'c_cmd0001') =>
  idbQueueOp({ op: 'command', commandId: commandId as CommandId, intent: intent as Intent, base });
const entityBody = (id: string, revision: number | null, extra: Record<string, unknown> = {}, structuralRevision = 7) => ({
  contractVersion: 2, entity: 'task', id, structuralRevision,
  row: revision === null ? null : taskRow(id, extra), version: revision === null ? null : { revision, deletedAt: null },
});
const entity = (body: unknown) => stub.respondWith({ method: 'POST', path: '/api/v2/entity' }, { type: 'json', status: 200, body });
const changes = (status: number, body: unknown) => stub.respondWith({ method: 'POST', path: '/api/v2/changes' }, { type: 'json', status, body });
const applied = (commandId: string, id: string, before: number, extra: Record<string, unknown>) => ({
  contractVersion: 2, commandId, payloadHash: 'a'.repeat(64), serverNow: '2026-10-02T10:00:00.123Z', applied: true, warnings: [], refs: {},
  changes: [{ entity: 'task', id, before: { revision: before, row: taskRow(id) }, after: { revision: before + 1, row: taskRow(id, extra) } }],
});
const error = (code: string, extra: Record<string, unknown> = {}) => ({ contractVersion: 2, error: { code, path: ['commands', '0'], message: code, retryable: false, recoveryHint: 'x', ...extra } });
const bodies = (path: string) => stub.calls.filter(c => c.path.endsWith(path)).map(c => c.body as Record<string, any>);

describe('flushing reliable commands', () => {
  it('builds the envelope from the server row and revision, sends it, and drops the op on success', async () => {
    await queue({ kind: 'task.content', id: 't_abc001', title: 'Mine' }, 3);
    entity(entityBody('t_abc001', 3, { title: 'Server', notes: 'keep me' }));
    changes(200, applied('c_cmd0001', 't_abc001', 3, { title: 'Mine' }));
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, rejected: [], halted: false });
    expect(await idbGetPendingOps()).toEqual([]);
    expect(bodies('/api/v2/changes')[0]).toMatchObject({ commandId: 'c_cmd0001', commands: [{ kind: 'task.content.set', id: 't_abc001', expectedRevision: 3, values: { title: 'Mine', notes: 'keep me' } }] });
  });

  it('a lost response is retried with the identical stored payload and command ID, without re-reading the server', async () => {
    await queue({ kind: 'task.focus', id: 't_abc001', focusedUntil: '2026-10-05T12:00:00Z' }, 3);
    entity(entityBody('t_abc001', 3));
    stub.networkError({ method: 'POST', path: '/api/v2/changes' });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 0, halted: true });
    const [kept] = await idbGetPendingOps();
    expect(kept).toMatchObject({ attempts: 1, sent: { commandId: 'c_cmd0001' } });
    changes(200, applied('c_cmd0001', 't_abc001', 3, { focused_until: '2026-10-05T12:00:00Z' }));
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1 });
    const sent = bodies('/api/v2/changes');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(bodies('/api/v2/entity')).toHaveLength(1);
  });

  it('a revision conflict retains the intent with the current revision and does not retry it', async () => {
    await queue({ kind: 'task.content', id: 't_abc001', title: 'Mine' }, 3);
    entity(entityBody('t_abc001', 5));
    changes(409, error('revision_conflict', { currentEntity: entityBody('t_abc001', 5, { title: 'Theirs' }) }));
    const summary = await flushPendingOps(config);
    expect(summary).toMatchObject({ flushed: 0, halted: false });
    expect(summary.rejected).toHaveLength(1);
    expect(await idbGetPendingOps()).toEqual([]);
    expect(await idbGetRetainedOps()).toMatchObject([{ reason: { kind: 'conflict', status: 409, currentRevision: 5 }, op: { op: 'command', intent: { kind: 'task.content', title: 'Mine' } } }]);
  });

  it('a structural conflict proves nothing applied: rebuild against the new aggregate revision once', async () => {
    await queue({ kind: 'task.delete', id: 't_abc001' }, 3);
    entity(entityBody('t_abc001', 3, {}, 7));
    changes(409, error('structural_conflict', { expectedStructuralRevision: 7 }));
    entity(entityBody('t_abc001', 3, {}, 8));
    changes(200, { ...applied('c_cmd0001', 't_abc001', 3, {}), changes: [{ entity: 'task', id: 't_abc001', before: { revision: 3, row: taskRow('t_abc001') }, after: { revision: 4, deleted: true } }] });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1 });
    expect(bodies('/api/v2/changes').map(b => b.commands[0].expectedStructuralRevision)).toEqual([7, 8]);
  });

  it('sends a client-ID create after asking only for the aggregate revision', async () => {
    await queue({ kind: 'task.create', id: 't_new001', title: 'Hello', notes: null, kickoffNote: null, taskType: 'action' }, null);
    entity(entityBody('t_new001', null));
    changes(200, { ...applied('c_cmd0001', 't_new001', 0, { title: 'Hello' }), changes: [{ entity: 'task', id: 't_new001', before: null, after: { revision: 1, row: taskRow('t_new001', { title: 'Hello' }) } }] });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1 });
    expect(bodies('/api/v2/changes')[0]).toMatchObject({ commands: [{ kind: 'task.create', id: 't_new001', expectedRevision: null, expectedStructuralRevision: 7, values: { title: 'Hello' } }] });
  });

  it('a refused create retains the commands queued on its task as dependency failures', async () => {
    await queue({ kind: 'task.create', id: 't_new001', title: 'Hello', notes: null, kickoffNote: null, taskType: 'action' }, null, 'c_cmd0001');
    await queue({ kind: 'task.content', id: 't_new001', notes: 'later' }, 1, 'c_cmd0002');
    entity(entityBody('t_new001', null));
    changes(400, error('invalid_input'));
    await flushPendingOps(config);
    expect(await idbGetPendingOps()).toEqual([]);
    expect((await idbGetRetainedOps()).map(r => [r.op.op === 'command' ? r.op.intent.kind : '', r.reason.kind])).toEqual([['task.create', 'rejected'], ['task.content', 'dependency']]);
  });

  it('an edit to a task that no longer exists is retained without a changes request', async () => {
    await queue({ kind: 'task.focus', id: 't_abc001', focusedUntil: null }, 3);
    entity(entityBody('t_abc001', null));
    await flushPendingOps(config);
    expect(bodies('/api/v2/changes')).toHaveLength(0);
    expect(await idbGetRetainedOps()).toMatchObject([{ reason: { kind: 'rejected', status: 422 } }]);
  });

  it('a read in a shape this build does not know keeps the command queued and asks for a reload', async () => {
    consumeUpgradeRequired();
    await queue({ kind: 'task.delete', id: 't_abc001' }, 3);
    entity(entityBody('t_abc001', 3, { status: 'from_the_future' }));
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 0, halted: true });
    expect(await idbGetPendingOps()).toMatchObject([{ attempts: 1 }]);
    expect(consumeUpgradeRequired()).toBe(true);
  });

  it('server errors keep the command queued and halt the flush', async () => {
    await queue({ kind: 'task.reopen', id: 't_abc001' }, 3);
    await queue({ kind: 'task.reopen', id: 't_abc002' }, 3, 'c_cmd0002');
    entity(entityBody('t_abc001', 3));
    changes(503, { error: 'down' });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 0, halted: true });
    expect(await idbGetPendingOps()).toHaveLength(2);
    expect(await idbGetRetainedOps()).toEqual([]);
  });

  it('after a revision conflict, later commands on the same task are retained, not sent', async () => {
    await queue({ kind: 'task.focus', id: 't_abc001', focusedUntil: '2026-10-05T12:00:00Z' }, 1, 'c_cmd0001');
    await queue({ kind: 'task.delete', id: 't_abc001' }, 2, 'c_cmd0002');
    await queue({ kind: 'task.reopen', id: 't_abc002' }, 1, 'c_cmd0003');
    entity(entityBody('t_abc001', 2));
    changes(409, error('revision_conflict', { currentEntity: entityBody('t_abc001', 2) }));
    entity(entityBody('t_abc002', 1));
    changes(200, applied('c_cmd0003', 't_abc002', 1, {}));
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, halted: false });
    expect(bodies('/api/v2/changes').map(b => b.commandId)).toEqual(['c_cmd0001', 'c_cmd0003']);
    expect(await idbGetPendingOps()).toEqual([]);
    expect((await idbGetRetainedOps()).map(r => [r.op.op === 'command' ? r.op.intent.kind : '', r.reason.kind])).toEqual([['task.focus', 'conflict'], ['task.delete', 'dependency']]);
  });

  it('an accepted command stays in the landed ledger when a later send halts, so nothing is forgotten without a pull', async () => {
    await queue({ kind: 'task.focus', id: 't_abc001', focusedUntil: '2026-10-05T12:00:00Z' }, 1, 'c_cmd0001');
    await queue({ kind: 'task.reopen', id: 't_abc001' }, 2, 'c_cmd0002');
    entity(entityBody('t_abc001', 1));
    changes(200, applied('c_cmd0001', 't_abc001', 1, { focused_until: '2026-10-05T12:00:00Z' }));
    entity(entityBody('t_abc001', 2));
    changes(503, { error: 'down' });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, halted: true });
    expect((await idbGetPendingOps()).map(o => o.op === 'command' ? o.commandId : '')).toEqual(['c_cmd0002']);
    expect((await idbGetLandedOps()).map(l => l.op.op === 'command' ? l.op.commandId : '')).toEqual(['c_cmd0001']);
    // The next write is predicted against canonical (rev 1) plus the landed focus and the queued reopen.
    const canonical = { entities: new Map([['task:t_abc001', { revision: 1 } as never]]) };
    expect(predictBase(canonical, await opsAhead(canonical), 'task:t_abc001')).toBe(3);
    // Once canonical has caught up with the landed focus (rev 2) it is no longer counted twice.
    const caughtUp = { entities: new Map([['task:t_abc001', { revision: 2 } as never]]) };
    expect(predictBase(caughtUp, await opsAhead(caughtUp), 'task:t_abc001')).toBe(3);
    expect((await idbGetLandedOps())[0]).toMatchObject({ revisions: { 'task:t_abc001': 2 } });
  });
});

describe('flushing routine commands', () => {
  const dutyBody = (id: string, revision: number | null, extra: Record<string, unknown> = {}) => ({
    contractVersion: 2, entity: 'duty', id, structuralRevision: 7,
    row: revision === null ? null : dutyRow(id, extra), version: revision === null ? null : { revision, deletedAt: null },
  });
  const projectBody = (id: string, revision: number) => ({ contractVersion: 2, entity: 'project', id, structuralRevision: 7,
    row: { id, title: id, notes: null, kickoff_note: null, status: 'active', created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z' }, version: { revision, deletedAt: null } });
  const dutyApplied = (commandId: string, id: string, before: number | null, extra: Record<string, unknown> = {}) => ({
    contractVersion: 2, commandId, payloadHash: 'a'.repeat(64), serverNow: '2026-10-02T10:00:00.123Z', applied: true, warnings: [], refs: {},
    changes: [{ entity: 'duty', id, before: before === null ? null : { revision: before, row: dutyRow(id) }, after: { revision: (before ?? 0) + 1, row: dutyRow(id, extra) } }],
  });

  it('reads the routine and its project before a template edit', async () => {
    await queue({ kind: 'duty.content', id: 'd_abc001', title: 'Water plants', notes: null, taskType: 'action', catchUp: 'all' }, 2);
    entity(dutyBody('d_abc001', 2, { project_id: 'p_proj01', kickoff_note: 'keep' }));
    entity(projectBody('p_proj01', 4));
    changes(200, dutyApplied('c_cmd0001', 'd_abc001', 2, { title: 'Water plants', catch_up: 'all' }));
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, rejected: [] });
    expect(bodies('/api/v2/entity').map(b => b.entity)).toEqual(['duty', 'project']);
    expect(bodies('/api/v2/changes')[0]).toMatchObject({ commands: [{ kind: 'duty.content.set', id: 'd_abc001', expectedRevision: 2,
      values: { title: 'Water plants', kickoffNote: 'keep', project: { id: 'p_proj01', expectedRevision: 4 }, catchUp: 'all' } }] });
  });

  it('a refused place holds back the one that counts on it', async () => {
    await queue({ kind: 'project.parent', id: 'p_aaaaa1', parentId: null, position: 1 }, 2, 'c_cmd0001');
    await queue({ kind: 'project.parent', id: 'p_ccccc1', parentId: null, position: 2, after: 'p_aaaaa1' }, 1, 'c_cmd0002');
    entity(projectBody('p_aaaaa1', 3));
    changes(409, error('revision_conflict'));
    await flushPendingOps(config);
    expect(await idbGetPendingOps()).toEqual([]);
    expect((await idbGetRetainedOps())[1]?.reason).toMatchObject({ kind: 'dependency', dependsOn: 'p_aaaaa1' });
  });

  it('a refused end holds back the routine that replaces it', async () => {
    await queue({ kind: 'duty.status', id: 'd_old001', status: 'ended' }, 2, 'c_cmd0001');
    await queue({ kind: 'duty.create', id: 'd_new001', title: 'x', notes: null, kickoffNote: null, taskType: 'action', projectId: null, catchUp: 'next',
      rrule: 'FREQ=DAILY', dtstart: '2026-12-08T12:00:00Z', timezone: null, replaces: 'd_old001' }, null, 'c_cmd0002');
    entity(dutyBody('d_old001', 3));
    changes(409, error('revision_conflict'));
    const summary = await flushPendingOps(config);
    expect(summary.rejected).toHaveLength(1);
    expect(await idbGetPendingOps()).toEqual([]);
    const retained = await idbGetRetainedOps();
    expect(retained.map(r => (r.op as { intent: Intent }).intent.kind)).toEqual(['duty.status', 'duty.create']);
    expect(retained[1]?.reason).toMatchObject({ kind: 'dependency', dependsOn: 'd_old001' });
    expect(bodies('/api/v2/changes')).toHaveLength(1);
  });
});

describe('flushing reminder commands', () => {
  const at9 = { kind: 'at', at: '2026-12-24T09:00:00Z' };
  const create = (id: string, taskId: string) => ({ kind: 'reminder.create', id, taskId, title: null, trigger: at9 });

  it('creates a reminder and records the revision it was given', async () => {
    await queue(create('r_new001', 't_abc001'), null);
    entity({ contractVersion: 2, entity: 'reminder', id: 'r_new001', structuralRevision: 7, row: null, version: null });
    changes(200, { ...applied('c_cmd0001', 't_abc001', 1, {}), changes: [{ entity: 'reminder', id: 'r_new001', before: null, after: { revision: 1, row: reminderRow('r_new001', { task_id: 't_abc001' }) } }] });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, rejected: [] });
    expect(bodies('/api/v2/changes')[0]).toMatchObject({ commands: [{ kind: 'reminder.create', id: 'r_new001', expectedStructuralRevision: 7 }] });
    expect((await idbGetLandedOps())[0]).toMatchObject({ revisions: { 'reminder:r_new001': 1 } });
  });

  it('sets the workspace time zone without reading anything first', async () => {
    await queue({ kind: 'planning.zone', timezone: 'Europe/Oslo' }, null);
    const settings = { timezone: 'Europe/Oslo', workingHours: [], bufferMinutes: 0, revision: 1 };
    // No canonical copy is stored here, so this also covers setting the zone before the first pull.
    changes(200, { ...applied('c_cmd0001', 't_abc001', 1, {}), changes: [{ entity: 'planning_settings', id: 'workspace', before: null, after: settings }] });
    expect(await flushPendingOps(config)).toMatchObject({ flushed: 1, rejected: [] });
    expect(bodies('/api/v2/entity')).toHaveLength(0);
    expect((await idbGetLandedOps())[0]).toMatchObject({ revisions: { 'planning_settings:workspace': 1 } });
  });

  it('a refused task holds back its reminder and that reminder\'s later edits', async () => {
    await queue({ kind: 'task.create', id: 't_new001', title: 'Hello', notes: null, kickoffNote: null, taskType: 'action' }, null, 'c_cmd0001');
    await queue(create('r_new001', 't_new001'), null, 'c_cmd0002');
    await queue({ kind: 'reminder.title', id: 'r_new001', title: 'Later' }, 1, 'c_cmd0003');
    entity(entityBody('t_new001', null));
    changes(400, error('invalid_input'));
    await flushPendingOps(config);
    expect(await idbGetPendingOps()).toEqual([]);
    expect((await idbGetRetainedOps()).map(r => [r.op.intent.kind, r.reason.kind])).toEqual([['task.create', 'rejected'], ['reminder.create', 'dependency'], ['reminder.title', 'dependency']]);
    expect(bodies('/api/v2/changes')).toHaveLength(1);
  });
});
