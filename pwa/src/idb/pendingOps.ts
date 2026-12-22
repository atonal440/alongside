import { nowUtc } from '@shared/parse';
import { type PendingOp, type PendingOpPayload, type StoredPendingOp, parseStoredPendingOp } from '../api/pendingOps';
import { idbTx } from './db';
import { idbQuarantineUnreadable } from './retainedOps';

export async function idbGetPendingOps(): Promise<StoredPendingOp[]> {
  const raw = await idbTx<unknown[]>('pending_ops', 'readonly', store => store.getAll());
  const ops: StoredPendingOp[] = [];
  for (const item of raw) {
    const parsed = parseStoredPendingOp(item);
    if (parsed.ok) {
      ops.push(parsed.value);
      continue;
    }
    console.warn('[idb] unreadable pending op moved to review', item, parsed.error);
    const queueId = (item as { id?: unknown } | null)?.id;
    if (typeof queueId === 'number') {
      const message = `Queued by an older version and no longer readable: ${parsed.error.map(issue => issue.message).join('; ')}`;
      try {
        await idbQuarantineUnreadable(queueId, item, message);
      } catch (cause) {
        // Leave it in the queue; a storage failure here must not hide the healthy ops.
        console.error('[idb] could not move unreadable pending op to review', queueId, cause);
      }
    } else {
      console.error('[idb] unreadable pending record has no numeric id and cannot be kept', item);
    }
  }
  return ops;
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
      const op: PendingOp = { created_at: now, ...payload, attempts: 0 };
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
