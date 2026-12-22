import { nowUtc, type IsoDateTime } from '@shared/parse';
import type { PendingOpPayload } from '../api/pendingOps';
import { idbQueueOps } from '../idb/pendingOps';
import { genId } from '../utils/genId';
import { predictBase } from './base';
import type { AffectedRow } from '@shared/wire/affected';
import { tagIdsOf } from '@shared/tags';
import type { TagId } from '@shared/parse';
import { intentWrites, isCreateIntent, type Intent } from './intent';
import { opsAhead } from './ledger';
import { overlayPendingOps } from './overlay';
import { currentWorkspace } from './pull';
import type { CanonicalWorkspace } from './canonical';
import type { PendingOp } from '../api/pendingOps';

/** Every task and routine that carries the tag once `ahead` has landed, at the revision it will have then. */
function carriersOf(tag: TagId, workspace: Pick<CanonicalWorkspace, 'entities'>, ahead: readonly PendingOp[]): AffectedRow[] {
  const view = overlayPendingOps(workspace, ahead);
  const carrying = (entity: AffectedRow['entity'], rows: readonly { id: string; tag_ids: string }[]) => rows.filter(row => tagIdsOf(row).includes(tag))
    .map(({ id }) => ({ entity, id, expectedRevision: predictBase(workspace, ahead, `${entity}:${id}`) }));
  // The envelope is parsed when it is built, so an id the server would refuse is caught there.
  return [...carrying('task', view.tasks), ...carrying('duty', view.duties)] as AffectedRow[];
}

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
    const intent = made.kind === 'tag.delete' ? { ...made, affected: carriersOf(made.id, workspace, ahead) } : made;
    const base = isCreateIntent(intent) ? null : predictBase(workspace, ahead, intentWrites(intent)[0]!);
    const payload: PendingOpPayload = { op: 'command', commandId: genId('c'), intent, base, created_at: madeAt[i] ?? now };
    payloads.push(payload);
    ahead.push({ ...payload, created_at: madeAt[i] ?? now, attempts: 0 });
  }
  await idbQueueOps(payloads);
}
