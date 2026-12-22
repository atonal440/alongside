import { parseRetainedOp, type RetainedOp, type RetainedReason } from '../api/retainedOps';
import type { PendingOp } from '../api/pendingOps';
import { idbTx } from './db';

/** Retain a refused op (without its pending-queue id) with the reason it was refused. */
export async function idbRetainOp(op: PendingOp, reason: RetainedReason): Promise<void> {
  const { id: _queueId, ...rest } = op;
  await idbTx('retained_ops', 'readwrite', store => store.put({ retained_at: new Date().toISOString(), reason, op: rest }));
}

/**
 * A queued op that no longer matches the current schemas (written by an older build). It is kept
 * verbatim, never replayed, and listed so the user can see and discard it instead of losing it silently.
 */
export interface UnreadableOp { id?: number; retained_at: string; reason: { kind: 'unreadable'; message: string }; raw: unknown }

const isUnreadable = (item: unknown): item is UnreadableOp =>
  typeof item === 'object' && item !== null && (item as { reason?: { kind?: unknown } }).reason?.kind === 'unreadable';

// Queue ids being quarantined right now in this tab, so overlapping reads do not copy one record twice.
const quarantining = new Set<number>();

/** Move a pending-queue record that fails today's schemas into the review list, keeping its data. */
export async function idbQuarantineUnreadable(queueId: number, raw: unknown, message: string): Promise<void> {
  if (quarantining.has(queueId)) return;
  quarantining.add(queueId);
  try {
    const { id: _queueId, ...rest } = (raw ?? {}) as Record<string, unknown>;
    const entry: UnreadableOp = { retained_at: new Date().toISOString(), reason: { kind: 'unreadable', message }, raw: rest };
    // Two transactions (one store each): copy first, delete second, so a crash between them duplicates rather than loses.
    await idbTx('retained_ops', 'readwrite', store => store.put(entry));
    await idbTx('pending_ops', 'readwrite', store => store.delete(queueId));
  } finally {
    quarantining.delete(queueId);
  }
}

/** Short description of what an unreadable record held, for the review list. */
export function describeUnreadable(item: UnreadableOp): string {
  const raw = item.raw as { intent?: { kind?: unknown; title?: unknown }; op?: { intent?: { kind?: unknown; title?: unknown } } } | null;
  const intent = raw?.intent ?? raw?.op?.intent;
  const kind = typeof intent?.kind === 'string' ? intent.kind : null;
  const title = typeof intent?.title === 'string' ? `: ${intent.title}` : '';
  return kind === null ? 'A queued change could not be read' : `A queued change could not be read (${kind}${title})`;
}

/** Quarantined records, plus retained ops from an older build that no longer parse, so none vanish silently. */
export async function idbGetUnreadableOps(): Promise<UnreadableOp[]> {
  const raw = await idbTx<unknown[]>('retained_ops', 'readonly', store => store.getAll());
  return raw.flatMap((item): UnreadableOp[] => {
    if (isUnreadable(item)) return [item];
    const parsed = parseRetainedOp(item);
    if (parsed.ok) return [];
    const { id, retained_at, ...rest } = (item ?? {}) as Record<string, unknown>;
    if (typeof id !== 'number') return [];
    return [{ id, retained_at: typeof retained_at === 'string' ? retained_at : '', reason: { kind: 'unreadable', message: `Refused earlier, and no longer readable after an update: ${parsed.error.map(issue => issue.message).join('; ')}` }, raw: rest }];
  });
}

export async function idbGetRetainedOps(): Promise<RetainedOp[]> {
  const raw = (await idbTx<unknown[]>('retained_ops', 'readonly', store => store.getAll())).filter(item => !isUnreadable(item));
  return raw.flatMap(item => {
    const parsed = parseRetainedOp(item);
    if (!parsed.ok) {
      console.warn('[idb] malformed retained op skipped', item, parsed.error);
      return [];
    }
    return [parsed.value];
  });
}

/** Replace a retained op already in the store. */
export async function idbPutRetainedOp(retained: RetainedOp): Promise<void> {
  await idbTx('retained_ops', 'readwrite', store => store.put(retained));
}

export async function idbDeleteRetainedOp(id: number): Promise<void> {
  await idbTx('retained_ops', 'readwrite', store => store.delete(id));
}

export async function idbClearRetainedOps(): Promise<void> {
  await idbTx('retained_ops', 'readwrite', store => store.clear());
}
