import type { ApiResult } from './result';
import type { PendingOp } from './pendingOps';
import { createsEntity, intentHeldBy, intentNeeds, intentWrites } from '../sync/intent';

// Flush stops retrying after this many transient failures on a single op.
// At the 30s cycle that's ~12 minutes before the "stuck" notice fires.
export const ATTEMPTS_CAP = 25;

// Extract a human-readable rejection message from a durable ApiResult.
export function messageFromResult(result: ApiResult<unknown>): string {
  if (result.kind === 'http') {
    const { error, details } = result.body;
    if (details && details.length > 0) return `${error}: ${details[0]?.message ?? ''}`;
    return error;
  }
  if (result.kind === 'contract') return 'App/server version mismatch — please reload.';
  return 'Unexpected error';
}

/**
 * The commands queued after `refused` that must be held back with it, in order. A command is held when it writes something
 * the refused one (or one held already) wrote, because its revision guard counted on that write, or when it needs something
 * that one would have created.
 */
export function heldBehind<Op extends PendingOp>(refused: PendingOp, later: readonly Op[]): Op[] {
  const written = new Set<string>();
  const created = new Set<string>();
  const lost = ({ intent }: PendingOp) => {
    const writes = intentWrites(intent);
    for (const identity of writes) written.add(identity);
    if (createsEntity(intent)) created.add(writes[0]!);
  };
  lost(refused);
  return later.filter(op => {
    const held = intentHeldBy(op.intent).some(identity => written.has(identity)) || intentNeeds(op.intent).some(identity => created.has(identity));
    if (held) lost(op);
    return held;
  });
}
