import { nowUtc } from '@shared/parse';
import { type PendingOp, type PendingOpPayload, type StoredPendingOp, parseStoredPendingOp } from '../api/pendingOps';
import { idbTx } from './db';

export async function idbGetPendingOps(): Promise<StoredPendingOp[]> {
  const raw = await idbTx<unknown[]>('pending_ops', 'readonly', store => store.getAll());
  return raw.flatMap(item => {
    const parsed = parseStoredPendingOp(item);
    if (!parsed.ok) {
      console.warn('[idb] malformed pending op skipped', item, parsed.error);
      return [];
    }
    return [parsed.value];
  });
}

export async function idbQueueOp(payload: PendingOpPayload): Promise<void> {
  await idbQueueOps([payload]);
}

/** Queue one or more commands atomically in a single IndexedDB transaction. */
export async function idbQueueOps(payloads: readonly PendingOpPayload[]): Promise<void> {
  if (payloads.length === 0) return;
  const now = nowUtc();
  await idbTx('pending_ops', 'readwrite', store => {
    for (const payload of payloads) {
      const op: PendingOp = { ...payload, created_at: now, attempts: 0 };
      store.put(op);
    }
  });
}

export async function idbPutPendingOp(op: PendingOp): Promise<void> {
  await idbTx('pending_ops', 'readwrite', store => store.put(op));
}

export async function idbDeletePendingOp(id: number): Promise<void> {
  await idbTx('pending_ops', 'readwrite', store => store.delete(id));
}

export async function idbClearPendingOps(): Promise<void> {
  await idbTx('pending_ops', 'readwrite', store => store.clear());
}
