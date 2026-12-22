import { describe, test, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { idbRetainOp, idbGetRetainedOps } from '../../src/idb/retainedOps';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import { makeTask } from '../helpers/fixtures';
import { canRetryRetainedOp, describeRetainedOp, discardRetainedOp, retryRetainedOp } from '../../src/sync/retained';
import type { CommandId, IsoDateTime } from '@shared/parse';
import type { PendingOp } from '../../src/api/pendingOps';

const at = '2026-10-02T09:00:00.000Z' as IsoDateTime;
const command = (intent: Record<string, unknown>, commandId = 'c_old0001'): PendingOp => ({
  op: 'command',
  commandId: commandId as CommandId,
  base: 3,
  sent: { stale: true },
  intent: intent as PendingOp['intent'],
  created_at: at,
  attempts: 3,
});

beforeEach(async () => { closeDb(); await resetIdb(); });

describe('retained reliable commands', () => {
  test('describes the intent and checks whether target still exists', async () => {
    await idbRetainOp(command({ kind: 'task.content', id: 't_abc001', title: 'Mine', notes: 'same' }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    const [r] = await idbGetRetainedOps();
    expect(describeRetainedOp(r!)).toBe('Edit task title, notes');
    expect(canRetryRetainedOp(r!, [makeTask({ id: 't_abc001' })], [r!])).toBe(true);
    expect(canRetryRetainedOp(r!, [], [r!])).toBe(false);
  });

  test('retrying a conflicted command re-queues it as a new command guarded by the current revision', async () => {
    await idbRetainOp(command({ kind: 'task.focus', id: 't_abc001', focusedUntil: null }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    const [r] = await idbGetRetainedOps();
    await retryRetainedOp(r!.id!, 'http://localhost:8787');
    const [queued] = await idbGetPendingOps();
    expect(queued).toMatchObject({ op: 'command', intent: { kind: 'task.focus', id: 't_abc001' }, attempts: 0 });
    expect(queued).not.toHaveProperty('sent');
    expect(queued!.commandId).not.toBe('c_old0001');
    expect(await idbGetRetainedOps()).toEqual([]);
  });

  test('a refused create retries together with its dependents, and discarding drops them all', async () => {
    await idbRetainOp(command({ kind: 'task.create', id: 't_new0001', title: 'X', notes: null, kickoffNote: null, taskType: 'action' }), { kind: 'rejected', status: 400, message: 'bad' });
    await idbRetainOp(command({ kind: 'task.content', id: 't_new0001', notes: 'n' }, 'c_old0002'), { kind: 'dependency', dependsOn: 't_new0001', message: 'dep' });
    const [create] = await idbGetRetainedOps();
    expect(await retryRetainedOp(create!.id!, 'http://localhost:8787')).toBe(2);
    expect((await idbGetPendingOps()).map(p => p.base)).toEqual([null, 1]);
    await idbRetainOp(command({ kind: 'task.create', id: 't_new0002', title: 'Y', notes: null, kickoffNote: null, taskType: 'action' }), { kind: 'rejected', status: 400, message: 'bad' });
    const [again] = await idbGetRetainedOps();
    expect(await discardRetainedOp(again!.id!)).toBe(1);
    expect(await discardRetainedOp(9999)).toBe(0);
  });

  test('discarding a refused tag takes only what is about that tag; other changes stay, without it', async () => {
    const held = { kind: 'dependency', dependsOn: 'g_new001', message: 'dep' } as const;
    await idbRetainOp(command({ kind: 'tag.create', id: 'g_new001', title: 'home' }), { kind: 'rejected', status: 400, message: 'bad' });
    await idbRetainOp(command({ kind: 'task.tags', id: 't_abc001', add: ['g_new001'], remove: [] }), held);
    await idbRetainOp(command({ kind: 'task.tags', id: 't_abc001', add: ['g_new001', 'g_old001'], remove: [] }), held);
    await idbRetainOp(command({ kind: 'task.complete', id: 't_abc001', successorId: null }), held);
    const [create] = await idbGetRetainedOps();
    expect(await discardRetainedOp(create!.id!)).toBe(2);
    expect((await idbGetRetainedOps()).map(r => r.op.intent)).toEqual([
      { kind: 'task.tags', id: 't_abc001', add: ['g_old001'], remove: [] }, { kind: 'task.complete', id: 't_abc001', successorId: null }]);
  });

  test('a refused project is retried and discarded together with what was going into it, at any depth', async () => {
    const held = { kind: 'dependency', dependsOn: 'p_new0001', message: 'dep' } as const;
    const retain = async () => {
      await idbRetainOp(command({ kind: 'project.create', id: 'p_new0001', title: 'Garden', parentId: null, position: null }), { kind: 'rejected', status: 422, message: 'bad' });
      await idbRetainOp(command({ kind: 'project.create', id: 'p_new0002', title: 'Beds', parentId: 'p_new0001', position: null }, 'c_old0002'), held);
      await idbRetainOp(command({ kind: 'task.create', id: 't_new0001', title: 'Weed', notes: null, kickoffNote: null, taskType: 'action', projectId: 'p_new0002' }, 'c_old0003'), held);
      return idbGetRetainedOps();
    };
    const all = await retain();
    expect(all.map(r => canRetryRetainedOp(r, [], all))).toEqual([true, false, false]);
    expect(await discardRetainedOp(all[0]!.id!)).toBe(3);
    expect(await retryRetainedOp((await retain())[0]!.id!, 'http://localhost:8787')).toBe(3);
    expect((await idbGetPendingOps()).map(p => p.intent)).toMatchObject([{ id: 'p_new0001' }, { id: 'p_new0002' }, { id: 't_new0001' }]);
  });

  test('deciding on a refused project leaves edits of tasks that already existed alone', async () => {
    const tasks = [makeTask({ id: 't_abc001' })];
    const held = { kind: 'dependency', dependsOn: 'p_new0001', message: 'dep' } as const;
    await idbRetainOp(command({ kind: 'project.create', id: 'p_new0001', title: 'Garden', parentId: null, position: null }), { kind: 'rejected', status: 422, message: 'bad' });
    await idbRetainOp(command({ kind: 'task.project', id: 't_abc001', projectId: 'p_new0001', affected: [] }, 'c_old0002'), held);
    await idbRetainOp(command({ kind: 'task.delete', id: 't_abc001' }, 'c_old0003'), held);
    const before = await idbGetRetainedOps();
    expect(before.map(r => canRetryRetainedOp(r, tasks, before))).toEqual([true, false, false]);
    expect(await retryRetainedOp(before[0]!.id!, 'http://localhost:8787')).toBe(2);
    const left = await idbGetRetainedOps();
    expect(left.map(r => [r.op.intent.kind, canRetryRetainedOp(r, tasks, left)])).toEqual([['task.delete', true]]);
  });

  test('discarding a held create takes what needs it, and leaves the rest of what was held', async () => {
    const held = { kind: 'dependency', dependsOn: 'p_new0001', message: 'dep' } as const;
    const create = { title: 'X', notes: null, kickoffNote: null, taskType: 'action' };
    await idbRetainOp(command({ kind: 'project.create', id: 'p_new0001', title: 'Garden', parentId: null, position: null }), { kind: 'rejected', status: 422, message: 'bad' });
    await idbRetainOp(command({ ...create, kind: 'task.create', id: 't_new0001', projectId: 'p_new0001' }, 'c_old0002'), held);
    await idbRetainOp(command({ ...create, kind: 'task.create', id: 't_new0002', parentId: 't_new0001' }, 'c_old0003'), held);
    await idbRetainOp(command({ kind: 'task.type', id: 't_new0002', taskType: 'plan' }, 'c_old0004'), held);
    await idbRetainOp(command({ ...create, kind: 'task.create', id: 't_new0003', projectId: 'p_new0001' }, 'c_old0005'), held);
    expect(await discardRetainedOp((await idbGetRetainedOps())[1]!.id!)).toBe(3);
    expect((await idbGetRetainedOps()).map(r => r.op.intent)).toMatchObject([{ id: 'p_new0001' }, { id: 't_new0003' }]);
  });

  describe('the order of a retry', () => {
    const held = (dependsOn: string) => ({ kind: 'dependency', dependsOn, message: 'dep' }) as const;
    const refused = { kind: 'rejected', status: 422, message: 'bad' } as const;
    const project = (id: string, parentId: string | null = null) => ({ kind: 'project.create', id, title: 'P', parentId, position: null });
    const create = (id: string, projectId: string | null = null) => ({ kind: 'task.create', id, title: 'T', notes: null, kickoffNote: null, taskType: 'action', projectId });
    const move = (id: string, projectId: string) => ({ kind: 'task.project', id, projectId, affected: [] });
    const retain = async (...ops: [Record<string, unknown>, Parameters<typeof idbRetainOp>[1]][]) => {
      for (const [i, [intent, reason]] of ops.entries()) await idbRetainOp(command(intent, `c_order00${i}`), reason);
      return idbGetRetainedOps();
    };
    const queued = async () => (await idbGetPendingOps()).map(p => p.intent);

    test('follows the order the changes were made in, however they depend on the refused one', async () => {
      const p1 = held('p_new0001');
      const all = await retain([project('p_new0001'), refused], [project('p_new0002', 'p_new0001'), p1], [create('t_new0001', 'p_new0002'), p1], [move('t_new0001', 'p_new0001'), p1]);
      expect(await retryRetainedOp(all[0]!.id!, 'http://localhost:8787')).toBe(4);
      expect((await queued()).map(intent => intent.kind)).toEqual(['project.create', 'project.create', 'task.create', 'task.project']);
    });

    test('leaves out a change that also needs another refused create', async () => {
      const all = await retain([create('t_aaa001'), refused], [create('t_bbb001'), refused], [{ kind: 'link.add', from: 't_aaa001', to: 't_bbb001', linkType: 'blocks' }, held('t_aaa001')]);
      expect(await retryRetainedOp(all[1]!.id!, 'http://localhost:8787')).toBe(1);
      expect(await retryRetainedOp(all[0]!.id!, 'http://localhost:8787')).toBe(2);
    });

    test('still holds a change back once the create it was held behind is gone, if an earlier one is undecided', async () => {
      const tasks = [makeTask({ id: 't_abc001' })];
      const all = await retain([project('p_new0001'), refused], [move('t_abc001', 'p_new0001'), held('p_new0001')]);
      const later = '2026-10-02T09:05:00.000Z' as IsoDateTime;
      await discardRetainedOp(all[1]!.id!);
      await idbRetainOp(command(move('t_abc001', 'p_home001'), 'c_home0001'), refused);
      await idbRetainOp({ ...command(move('t_abc001', 'p_new0001'), 'c_late0001'), created_at: later }, held('p_new0001'));
      expect(await retryRetainedOp(all[0]!.id!, 'http://localhost:8787')).toBe(1);
      const left = await idbGetRetainedOps();
      expect(left.map(r => canRetryRetainedOp(r, tasks, left))).toEqual([true, false]);
    });

    test('puts a create before what needs it even when the clock was set back in between', async () => {
      const [root] = await retain([project('p_new0001'), refused]);
      const p1 = held('p_new0001');
      await idbRetainOp({ ...command(create('t_new0001', 'p_new0001'), 'c_parent001'), created_at: '2026-10-02T09:05:00.000Z' as IsoDateTime }, p1);
      await idbRetainOp({ ...command({ ...create('t_new0002'), parentId: 't_new0001' }, 'c_step0001'), created_at: '2026-10-02T09:01:00.000Z' as IsoDateTime }, p1);
      expect(await retryRetainedOp(root!.id!, 'http://localhost:8787')).toBe(3);
      expect(await queued()).toMatchObject([{ id: 'p_new0001' }, { id: 't_new0001' }, { id: 't_new0002' }]);
    });

    test('never sends a later change to a task ahead of an earlier one', async () => {
      const p1 = held('p_new0001');
      const all = await retain([project('p_new0001'), refused], [move('t_abc001', 'p_new0001'), p1], [move('t_abc001', 'p_home001'), p1], [move('t_abc001', 'p_new0001'), p1]);
      expect(await retryRetainedOp(all[0]!.id!, 'http://localhost:8787')).toBe(2);
      const left = await idbGetRetainedOps();
      expect(left.map(r => canRetryRetainedOp(r, [makeTask({ id: 't_abc001' })], left))).toEqual([true, false]);
    });
  });

  test('changes held behind a refused edit can each be retried once the ones before them are decided', async () => {
    const tasks = [makeTask({ id: 't_abc001' })];
    const held = { kind: 'dependency', dependsOn: 't_abc001', message: 'dep' } as const;
    await idbRetainOp(command({ kind: 'task.content', id: 't_abc001', title: 'A' }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    await idbRetainOp(command({ kind: 'task.content', id: 't_abc001', title: 'B' }, 'c_old0002'), held);
    await idbRetainOp(command({ kind: 'task.delete', id: 't_abc001' }, 'c_old0003'), held);
    const retryable = async () => { const all = await idbGetRetainedOps(); return all.map(r => canRetryRetainedOp(r, tasks, all)); };
    expect(await retryable()).toEqual([true, false, false]);

    // Discarding a refused edit leaves the changes made after it, and retrying one never sends the others.
    await discardRetainedOp((await idbGetRetainedOps())[0]!.id!);
    expect(await retryable()).toEqual([true, false]);
    expect(await retryRetainedOp((await idbGetRetainedOps())[0]!.id!, 'http://localhost:8787')).toBe(1);
    expect((await idbGetPendingOps()).map(p => p.intent)).toEqual([expect.objectContaining({ title: 'B' })]);
    expect(await retryable()).toEqual([true]);
  });

  test('a change refused again after a retry keeps its place ahead of the ones made after it', async () => {
    const tasks = [makeTask({ id: 't_abc001' })];
    const later = '2026-10-02T09:05:00.000Z' as IsoDateTime;
    await idbRetainOp(command({ kind: 'task.content', id: 't_abc001', title: 'A' }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    await idbRetainOp({ ...command({ kind: 'task.delete', id: 't_abc001' }, 'c_old0002'), created_at: later }, { kind: 'dependency', dependsOn: 't_abc001', message: 'dep' });
    await retryRetainedOp((await idbGetRetainedOps())[0]!.id!, 'http://localhost:8787');
    const [again] = await idbGetPendingOps();
    expect(again!.created_at).toBe(at);
    await idbRetainOp(again!, { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 6 });
    const all = await idbGetRetainedOps();
    expect(all.map(r => [r.op.intent.kind, canRetryRetainedOp(r, tasks, all)])).toEqual([['task.delete', false], ['task.content', true]]);
  });

  test('a change refused again stays ahead of the others from the same save', async () => {
    await idbRetainOp(command({ kind: 'task.focus', id: 't_abc001', focusedUntil: null }, 'c_old0002'), { kind: 'dependency', dependsOn: 't_abc001', message: 'dep' });
    await idbRetainOp(command({ kind: 'task.content', id: 't_abc001', title: 'A' }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    const all = await idbGetRetainedOps();
    expect(all.map(r => canRetryRetainedOp(r, [makeTask({ id: 't_abc001' })], all))).toEqual([false, true]);
  });

  test('the writes of one move are retried or discarded together', async () => {
    const place = (id: string, position: number, after?: string) => ({ kind: 'task.parent', id, parentId: 't_parent', position, ...(after ? { after } : {}) });
    const retain = async () => {
      await idbRetainOp(command(place('t_one001', 1), 'c_move01'), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
      await idbRetainOp(command(place('t_two001', 2, 't_one001'), 'c_move02'), { kind: 'dependency', dependsOn: 't_one001', message: 'dep' });
      return (await idbGetRetainedOps())[0]!.id!;
    };
    expect(await discardRetainedOp(await retain())).toBe(2);
    expect(await retryRetainedOp(await retain(), 'http://localhost:8787')).toBe(2);
    expect((await idbGetPendingOps()).map(p => p.intent)).toMatchObject([{ id: 't_one001' }, { id: 't_two001', after: 't_one001' }]);
  });

  test('retrying one write of a move leaves out another that waits for an older change', async () => {
    const place = (id: string, position: number, after?: string) => ({ kind: 'task.parent', id, parentId: 't_parent', position, ...(after ? { after } : {}) });
    const conflict = { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 } as const;
    const later = '2026-10-02T09:05:00.000Z' as IsoDateTime;
    await idbRetainOp(command(place('t_two001', 5), 'c_move01'), conflict);
    await idbRetainOp({ ...command(place('t_two001', 2, 't_one001'), 'c_move03'), created_at: later }, { kind: 'dependency', dependsOn: 't_two001', message: 'dep' });
    await idbRetainOp({ ...command(place('t_one001', 1), 'c_move02'), created_at: later }, conflict);
    expect(await retryRetainedOp((await idbGetRetainedOps())[2]!.id!, 'http://localhost:8787')).toBe(1);
    expect((await idbGetPendingOps()).map(p => p.intent)).toMatchObject([{ id: 't_one001' }]);
  });

  describe('a routine whose schedule was changed', () => {
    const end = (id: string) => ({ kind: 'duty.status', id, status: 'ended' });
    const start = (id: string, replaces: string) => ({ kind: 'duty.create', id, title: 'Water plants', notes: null, kickoffNote: null, taskType: 'action', projectId: null,
      catchUp: 'next', rrule: 'FREQ=DAILY', dtstart: '2026-10-02T12:00:00Z', timezone: null, replaces });
    const conflict = { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 } as const;
    const behind = (dependsOn: string) => ({ kind: 'dependency', dependsOn, message: 'dep' }) as const;
    const kept = async () => (await idbGetRetainedOps()).map(r => r.op.commandId);

    // Two schedule changes in a row, d_first1 -> d_second -> d_third1, with the first end refused.
    beforeEach(async () => {
      const next = '2026-10-02T09:02:00.000Z' as IsoDateTime;
      await idbRetainOp(command(end('d_first1'), 'c_end0001'), conflict);
      await idbRetainOp(command(start('d_second', 'd_first1'), 'c_start2'), behind('d_first1'));
      await idbRetainOp({ ...command(end('d_second'), 'c_end0002'), created_at: next }, { kind: 'rejected', status: 404, message: 'missing' });
      await idbRetainOp({ ...command(start('d_third1', 'd_second'), 'c_start3'), created_at: next }, behind('d_second'));
    });

    test('retries the end and its replacement together, but not a later schedule change', async () => {
      expect(await retryRetainedOp((await idbGetRetainedOps())[0]!.id!, 'http://localhost:8787')).toBe(2);
      expect((await idbGetPendingOps()).map(p => p.intent.kind)).toEqual(['duty.status', 'duty.create']);
      expect(await kept()).toEqual(['c_end0002', 'c_start3']);
    });

    test('the replacement is never offered alone, and discarding either half discards both', async () => {
      const all = await idbGetRetainedOps();
      expect(canRetryRetainedOp(all[1]!, [], [all[1]!])).toBe(false);
      await discardRetainedOp(all[3]!.id!);
      expect(await kept()).toEqual(['c_end0001', 'c_start2']);
      await discardRetainedOp(all[0]!.id!);
      expect(await kept()).toEqual([]);
    });

    test('a second schedule change of the same routine stays separate from the first', async () => {
      const later = '2026-10-02T09:05:00.000Z' as IsoDateTime;
      await idbRetainOp({ ...command(end('d_first1'), 'c_end0009'), created_at: later }, conflict);
      await idbRetainOp({ ...command(start('d_other1', 'd_first1'), 'c_start9'), created_at: later }, behind('d_first1'));
      await retryRetainedOp((await idbGetRetainedOps())[0]!.id!, 'http://localhost:8787');
      expect(await kept()).toEqual(['c_end0002', 'c_start3', 'c_end0009', 'c_start9']);
    });
  });

  test('retrying one part of a refused reminder edit brings the held parts along', async () => {
    const trigger = { kind: 'at', at: '2026-12-25T09:00:00Z' };
    await idbRetainOp(command({ kind: 'reminder.trigger', id: 'r_first1', trigger }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    await idbRetainOp(command({ kind: 'reminder.status', id: 'r_first1', status: 'active' }, 'c_old0002'), { kind: 'dependency', dependsOn: 'r_first1', message: 'dep' });
    // A separate, later change to the same reminder is not part of that edit.
    await idbRetainOp({ ...command({ kind: 'reminder.status', id: 'r_first1', status: 'cancelled' }, 'c_old0003'), created_at: '2026-10-02T09:05:00.000Z' as IsoDateTime },
      { kind: 'dependency', dependsOn: 'r_first1', message: 'dep' });
    const [moved, , removed] = await idbGetRetainedOps();
    expect(await retryRetainedOp(removed!.id!, 'http://localhost:8787')).toBe(0);
    expect(await retryRetainedOp(moved!.id!, 'http://localhost:8787')).toBe(2);
    expect((await idbGetPendingOps()).map(p => p.intent.kind)).toEqual(['reminder.trigger', 'reminder.status']);
    expect((await idbGetRetainedOps()).map(r => r.op.commandId)).toEqual(['c_old0003']);
  });
});
