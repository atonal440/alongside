import { describe, test, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { CommandId, TaskId } from '@shared/parse';
import { resetIdb } from '../helpers/idb';
import { closeDb, getDB } from '../../src/idb/db';
import { idbQueueOp, idbQueueOps, idbGetPendingOps, idbDeletePendingOp, idbClearPendingOps } from '../../src/idb/pendingOps';
import { idbGetRetainedOps, idbGetUnreadableOps } from '../../src/idb/retainedOps';
import type { PendingOpPayload } from '../../src/api/pendingOps';

beforeEach(async () => {
  closeDb();
  await resetIdb();
});

const tid = (id: string) => id as TaskId;
const cmd = (commandId: string, intent: PendingOpPayload['intent'], base: number | null = 1): PendingOpPayload => ({
  op: 'command',
  commandId: commandId as CommandId,
  intent,
  base,
});

describe('idbQueueOp / idbQueueOps / idbGetPendingOps', () => {
  test('enqueue a command op and read it back with assigned numeric id', async () => {
    await idbQueueOp(cmd('c_cmd01', { kind: 'task.create', id: tid('t_local1'), title: 'Buy milk' as never, notes: null, kickoffNote: null, taskType: 'action' }, null));
    const ops = await idbGetPendingOps();
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    expect(op.op).toBe('command');
    expect(op.intent).toMatchObject({ kind: 'task.create', id: 't_local1', title: 'Buy milk' });
    expect(op.attempts).toBe(0);
    expect(typeof op.created_at).toBe('string');
    expect(typeof op.id).toBe('number');
  });

  test('idbQueueOps enqueues multiple ops in one transaction preserving order', async () => {
    await idbQueueOps([
      cmd('c_cmd01', { kind: 'task.create', id: tid('t_a00001'), title: 'First' as never, notes: null, kickoffNote: null, taskType: 'action' }, null),
      cmd('c_cmd02', { kind: 'task.complete', id: tid('t_b00001'), successorId: null }, 1),
      cmd('c_cmd03', { kind: 'link.add', from: tid('t_a00001'), to: tid('t_b00001'), linkType: 'blocks' }, null),
    ]);
    const ops = await idbGetPendingOps();
    expect(ops.map(o => o.intent.kind)).toEqual(['task.create', 'task.complete', 'link.add']);
  });

  test('unreadable record is moved to the review list, not dropped', async () => {
    await idbQueueOp(cmd('c_cmd01', { kind: 'task.delete', id: tid('t_abc001') }, 1));
    const db = await getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('pending_ops', 'readwrite');
      tx.objectStore('pending_ops').put({
        id: 9999,
        created_at: '2026-01-01T00:00:00.000Z',
        attempts: 0,
        op: 'not.a.real.op',
        garbage: true,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ops = await idbGetPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.intent.kind).toBe('task.delete');
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    // Gone from the queue, but kept for the user to see and discard.
    expect(await idbGetPendingOps()).toHaveLength(1);
    const unreadable = await idbGetUnreadableOps();
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]!.raw).toMatchObject({ garbage: true });
    expect(await idbGetRetainedOps()).toHaveLength(0);
  });

  test('idbDeletePendingOp removes by id', async () => {
    await idbQueueOp(cmd('c_cmd01', { kind: 'task.complete', id: tid('t_abc001'), successorId: null }, 1));
    const [op] = await idbGetPendingOps();
    await idbDeletePendingOp(op!.id);
    expect(await idbGetPendingOps()).toHaveLength(0);
  });

  test('idbClearPendingOps empties the store', async () => {
    await idbQueueOps([
      cmd('c_cmd01', { kind: 'task.delete', id: tid('t_a00001') }, 1),
      cmd('c_cmd02', { kind: 'task.delete', id: tid('t_b00001') }, 1),
    ]);
    await idbClearPendingOps();
    expect(await idbGetPendingOps()).toHaveLength(0);
  });
});
