import { nowUtc, type IsoDateTime } from '@shared/parse';
import type { PendingOpPayload } from '../api/pendingOps';
import { idbQueueOps } from '../idb/pendingOps';
import { genId } from '../utils/genId';
import { withAffected, withoutDeletedTags } from './affected';
import { predictBase } from './base';
import { intentWrites, isCreateIntent, type Intent } from './intent';
import { opsAhead } from './ledger';
import { overlayPendingOps } from './overlay';
import { currentWorkspace } from './pull';

/**
 * Turn intents into reliable commands and queue them in one IDB transaction. Each command's base
 * revision is predicted sequentially against the canonical workspace plus already-queued ops
 * (including earlier intents in this same batch). Changes being retried pass `madeAt`, the time each was first made.
 */
export async function queueIntents(intents: readonly Intent[], apiBase: string, madeAt: readonly IsoDateTime[] = []): Promise<void> {
  if (intents.length === 0) return;
  const workspace = (await currentWorkspace(apiBase)) ?? { entities: new Map() };
  const ahead = [...await opsAhead(workspace)];
  const payloads: PendingOpPayload[] = [];
  const now = nowUtc();
  for (const [i, made] of intents.entries()) {
    const live = withoutDeletedTags(made, workspace);
    if (!live) continue;
    const intent = withAffected(live, () => overlayPendingOps(workspace, ahead), identity => predictBase(workspace, ahead, identity));
    const base = isCreateIntent(intent) ? null : predictBase(workspace, ahead, intentWrites(intent)[0]!);
    const payload: PendingOpPayload = { op: 'command', commandId: genId('c'), intent, base, created_at: madeAt[i] ?? now };
    payloads.push(payload);
    ahead.push({ ...payload, created_at: madeAt[i] ?? now, attempts: 0 });
  }
  await idbQueueOps(payloads);
}
