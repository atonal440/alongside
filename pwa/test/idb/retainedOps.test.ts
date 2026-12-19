import { describe, test, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import { closeDb, getDB } from '../../src/idb/db';
import { idbRetainOp, idbGetRetainedOps, idbDeleteRetainedOp, idbClearRetainedOps, idbGetUnreadableOps } from '../../src/idb/retainedOps';
import { parseRetainedOp } from '../../src/api/retainedOps';
import type { CommandId, IsoDateTime, TaskId } from '@shared/parse';
import type { PendingOp } from '../../src/api/pendingOps';

beforeEach(async () => { closeDb(); await resetIdb(); });

const op: PendingOp = {
  id: 7,
  op: 'command',
  commandId: 'c_abc001' as CommandId,
  intent: { kind: 'task.complete', id: 't_abc001' as TaskId, successorId: null },
  base: 1,
  created_at: '2026-10-02T09:00:00.000Z' as IsoDateTime,
  attempts: 2,
};

describe('retained ops store', () => {
  test('round-trips an op with its reason and drops the queue id', async () => {
    await idbRetainOp(op, { kind: 'rejected', status: 409, message: 'stale' });
    const [got] = await idbGetRetainedOps();
    expect(got).toMatchObject({ reason: { kind: 'rejected', status: 409, message: 'stale' }, op: { op: 'command', commandId: 'c_abc001', attempts: 2 } });
    expect(got!.op.id).toBeUndefined();
    expect(typeof got!.id).toBe('number');
  });

  test('delete and clear', async () => {
    await idbRetainOp(op, { kind: 'rejected', status: 400, message: 'a' });
    await idbRetainOp(op, { kind: 'dependency', dependsOn: 't_abc001', message: 'b' });
    const all = await idbGetRetainedOps();
    await idbDeleteRetainedOp(all[0]!.id!);
    expect(await idbGetRetainedOps()).toHaveLength(1);
    await idbClearRetainedOps();
    expect(await idbGetRetainedOps()).toEqual([]);
  });

  test('malformed records are skipped with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = await getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('retained_ops', 'readwrite');
      tx.objectStore('retained_ops').put({ retained_at: 'x', reason: { kind: 'nope' }, op: {} });
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    expect(await idbGetRetainedOps()).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    // ...but it is listed for review instead of vanishing.
    const unreadable = await idbGetUnreadableOps();
    expect(unreadable).toHaveLength(1);
    expect(typeof unreadable[0]!.id).toBe('number');
  });

  test('parser rejects an embedded op that is not a valid pending op', () => {
    expect(parseRetainedOp({ retained_at: 'x', reason: { kind: 'rejected', status: 400, message: 'm' }, op: { op: 'bogus' } }).ok).toBe(false);
  });
});
