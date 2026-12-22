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
    expect(canRetryRetainedOp(r!, [makeTask({ id: 't_abc001' })])).toBe(true);
    expect(canRetryRetainedOp(r!, [])).toBe(false);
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

  test('retrying one part of a refused reminder edit brings the held parts along', async () => {
    const trigger = { kind: 'at', at: '2026-12-25T09:00:00Z' };
    await idbRetainOp(command({ kind: 'reminder.trigger', id: 'r_first1', trigger }), { kind: 'conflict', status: 409, message: 'conflict', currentRevision: 5 });
    await idbRetainOp(command({ kind: 'reminder.status', id: 'r_first1', status: 'active' }, 'c_old0002'), { kind: 'dependency', dependsOn: 'r_first1', message: 'dep' });
    const [moved] = await idbGetRetainedOps();
    expect(await retryRetainedOp(moved!.id!, 'http://localhost:8787')).toBe(2);
    expect((await idbGetPendingOps()).map(p => p.intent.kind)).toEqual(['reminder.trigger', 'reminder.status']);
  });
});
