import { type StoredPendingOp, parseStoredPendingOp } from '../api/pendingOps';
import { getDB, idbTx } from './db';
import { idbQuarantineUnreadable } from './retainedOps';

/**
 * A command the server accepted. `revisions` maps each identity it wrote (`task:t_…`, `link:[…]`) to the
 * revision the server gave it, which is how a reader can tell exactly when canonical has caught up. `epoch` is
 * the sync epoch of the canonical copy when it was sent, if there was one.
 */
export interface LandedOp { op: StoredPendingOp; revisions: Record<string, number>; epoch?: number }

const parseRevisions = (value: unknown): Record<string, number> | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  return entries.every(([, revision]) => typeof revision === 'number' && Number.isInteger(revision) && revision >= 0)
    ? Object.fromEntries(entries as [string, number][]) : null;
};

const parseLanded = (raw: unknown[]): LandedOp[] => raw.flatMap(item => {
  const record = (typeof item === 'object' && item !== null ? item : {}) as { op?: unknown; revisions?: unknown; epoch?: unknown };
  const parsed = parseStoredPendingOp(record.op);
  const revisions = parseRevisions(record.revisions);
  if (!parsed.ok || revisions === null) {
    console.error('[idb] unreadable landed op ignored; it will be absorbed by the next full refresh', item, parsed.ok ? 'bad revisions' : parsed.error);
    return [];
  }
  return [{ op: parsed.value, revisions, ...(typeof record.epoch === 'number' ? { epoch: record.epoch } : {}) }];
});

const parseQueue = (raw: unknown[]): StoredPendingOp[] => raw.flatMap(item => {
  const parsed = parseStoredPendingOp(item);
  if (parsed.ok) return [parsed.value];
  // Left out of the queue view, and moved to the review list in the background so it is not lost.
  console.warn('[idb] unreadable pending op moved to review', item, parsed.error);
  const queueId = (item as { id?: unknown } | null)?.id;
  if (typeof queueId === 'number') {
    const message = `Queued by an older version and no longer readable: ${parsed.error.map(issue => issue.message).join('; ')}`;
    idbQuarantineUnreadable(queueId, item, message).catch(cause => console.error('[idb] could not move unreadable pending op to review', queueId, cause));
  }
  return [];
});

/** Move an accepted command from the queue to the ledger in one transaction, so it is never in both or neither. */
export async function idbLandOp(op: StoredPendingOp, revisions: Record<string, number>, epoch?: number): Promise<void> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['pending_ops', 'landed_ops'], 'readwrite');
    tx.objectStore('landed_ops').put({ id: op.id, op, revisions, ...(epoch === undefined ? {} : { epoch }) });
    tx.objectStore('pending_ops').delete(op.id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Both stores in one snapshot, so a command landing meanwhile is seen in exactly one of them. */
export async function idbReadLedgerAndQueue(): Promise<{ landed: LandedOp[]; queue: StoredPendingOp[] }> {
  const db = await getDB();
  const [landed, queue] = await new Promise<[unknown[], unknown[]]>((resolve, reject) => {
    const tx = db.transaction(['landed_ops', 'pending_ops'], 'readonly');
    const out: [unknown[], unknown[]] = [[], []];
    tx.objectStore('landed_ops').getAll().onsuccess = event => { out[0] = (event.target as IDBRequest).result as unknown[]; };
    tx.objectStore('pending_ops').getAll().onsuccess = event => { out[1] = (event.target as IDBRequest).result as unknown[]; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return { landed: parseLanded(landed), queue: parseQueue(queue) };
}

export async function idbGetLandedOps(): Promise<LandedOp[]> {
  return parseLanded(await idbTx<unknown[]>('landed_ops', 'readonly', store => store.getAll()));
}

/** Forget landed commands by id, or all of them without a list. */
export async function idbClearLandedOps(ids?: readonly number[]): Promise<void> {
  if (ids && ids.length === 0) return;
  await idbTx('landed_ops', 'readwrite', store => {
    if (ids) for (const id of ids) store.delete(id);
    else store.clear();
  });
}
