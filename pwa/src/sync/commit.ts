import { nowUtc } from '@shared/parse';
import type { PendingOpPayload } from '../api/pendingOps';
import { idbQueueOps } from '../idb/pendingOps';
import { genId } from '../utils/genId';
import { predictBase } from './base';
import { intentWrites, isCreateIntent, type Intent } from './intent';
import { opsAhead } from './ledger';
import { currentWorkspace } from './pull';

/**
 * Turn intents into reliable commands and queue them in one IDB transaction. Each command's base
 * revision is predicted sequentially against the canonical workspace plus already-queued ops
 * (including earlier intents in this same batch).
 */
export async function queueIntents(intents: readonly Intent[], apiBase: string): Promise<void> {
  if (intents.length === 0) return;
  const workspace = (await currentWorkspace(apiBase)) ?? { entities: new Map() };
  const ahead = [...await opsAhead(workspace)];
  const payloads: PendingOpPayload[] = [];
  const createdAt = nowUtc();
  for (const intent of intents) {
    const base = isCreateIntent(intent) ? null : predictBase(workspace, ahead, intentWrites(intent)[0]!);
    const payload: PendingOpPayload = { op: 'command', commandId: genId('c'), intent, base };
    payloads.push(payload);
    ahead.push({ ...payload, created_at: createdAt, attempts: 0 });
  }
  await idbQueueOps(payloads);
}
