import { parseRetainedOp, type RetainedOp, type RetainedReason } from '../api/retainedOps';
import type { PendingOp } from '../api/pendingOps';
import { idbTx } from './db';

/** Retain a refused op (without its pending-queue id) with the reason it was refused. */
export async function idbRetainOp(op: PendingOp, reason: RetainedReason): Promise<void> {
  const { id: _queueId, ...rest } = op;
  await idbTx('retained_ops', 'readwrite', store => store.put({ retained_at: new Date().toISOString(), reason, op: rest }));
}

export async function idbGetRetainedOps(): Promise<RetainedOp[]> {
  const raw = await idbTx<unknown[]>('retained_ops', 'readonly', store => store.getAll());
  return raw.flatMap(item => {
    const parsed = parseRetainedOp(item);
    if (!parsed.ok) {
      console.warn('[idb] malformed retained op skipped', item, parsed.error);
      return [];
    }
    return [parsed.value];
  });
}

export async function idbDeleteRetainedOp(id: number): Promise<void> {
  await idbTx('retained_ops', 'readwrite', store => store.delete(id));
}

export async function idbClearRetainedOps(): Promise<void> {
  await idbTx('retained_ops', 'readwrite', store => store.clear());
}
