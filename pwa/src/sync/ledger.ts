import type { PendingOp } from '../api/pendingOps';
import type { CanonicalWorkspace } from './canonical';
import { idbReadLedgerAndQueue, type LandedOp } from '../idb/landedOps';

type Canonical = Pick<CanonicalWorkspace, 'entities'> & Partial<Pick<CanonicalWorkspace, 'cursor'>>;

/**
 * Whether canonical already reflects an accepted command: every identity it wrote is at (or past) the
 * revision the server gave it. Revisions only grow, also when the workspace is replaced or rolled back, so this is exact and stateless: a pull that ran
 * while the command landed, a crash before the ledger was tidied, or a concurrent cycle cannot make the
 * command count twice or vanish. The exception is an identity that is missing altogether in a later epoch: a
 * rollback undid the command that made it.
 */
export function isAbsorbed({ revisions, epoch }: LandedOp, canonical: Canonical | null): boolean {
  if (canonical === null) return false;
  const replaced = epoch !== undefined && canonical.cursor !== undefined && canonical.cursor.epoch > epoch;
  return Object.entries(revisions).every(([identity, revision]) => {
    const current = canonical.entities.get(identity);
    return current === undefined ? replaced || revision === 0 : current.revision >= revision;
  });
}

/**
 * Everything the canonical copy does not reflect yet, oldest first: commands the server accepted that
 * canonical has not caught up to (the landed ledger), then the queue. The view replays this on canonical
 * and `predictBase` counts it, so an accepted command neither vanishes from the screen nor is forgotten
 * by the revision guard of the next write while a halted flush keeps the pull from running.
 */
export async function opsAhead(canonical: Canonical | null): Promise<PendingOp[]> {
  const { landed, queue } = await idbReadLedgerAndQueue();
  return [...landed.filter(entry => !isAbsorbed(entry, canonical)).map(entry => entry.op), ...queue];
}
