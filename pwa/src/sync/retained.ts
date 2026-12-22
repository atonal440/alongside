import type { Task } from '../types';
import { describeIntent, intentWrites, isCreateIntent, isDutyIntent, isReminderIntent } from './intent';
import { currentWorkspace } from './pull';
import { predictBase } from './base';
import { genId } from '../utils/genId';
import type { PendingOp } from '../api/pendingOps';
import type { RetainedOp } from '../api/retainedOps';
import { idbDeleteRetainedOp, idbGetRetainedOps } from '../idb/retainedOps';
import { idbQueueOp } from '../idb/pendingOps';
import { opsAhead } from './ledger';

/** One-line description of the intent a retained op preserves. */
export function describeRetainedOp(retained: RetainedOp): string {
  return describeIntent(retained.op.intent);
}

const createdId = (op: PendingOp): string | null =>
  op.intent.kind === 'task.create' || op.intent.kind === 'duty.create' || op.intent.kind === 'reminder.create' ? op.intent.id : null;

/** False when a retained task command points at a task that no longer exists. */
export function canRetryRetainedOp(retained: RetainedOp, tasks: readonly Task[]): boolean {
  if (retained.reason.kind === 'dependency') return false;
  const { intent } = retained.op;
  if (intent.kind === 'task.create' || intent.kind === 'link.add' || intent.kind === 'link.remove' || isDutyIntent(intent)) return true;
  if (intent.kind === 'reminder.create') return tasks.some(t => t.id === intent.taskId);
  if (isReminderIntent(intent) || intent.kind === 'planning.zone') return true;
  return tasks.some(t => t.id === intent.id);
}

/**
 * The retained ops to re-queue or discard together for `target`: the op itself and,
 * for a refused create, the dependents that were retained because of it, in original order.
 * One edit of a reminder can be several commands, so its held ones go along too.
 */
export function retryGroup(all: readonly RetainedOp[], target: RetainedOp): RetainedOp[] {
  const ordered = [...all].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  const localId = createdId(target.op);
  if (localId === null) {
    const { intent } = target.op;
    if (!isReminderIntent(intent)) return [target];
    return ordered.filter(r => r === target || ((r.id ?? 0) > (target.id ?? 0) && r.reason.kind === 'dependency' && r.reason.dependsOn === intent.id));
  }
  return ordered.filter(r => r === target || (r.reason.kind === 'dependency' && r.reason.dependsOn === localId));
}

// Re-queue a retained command with a fresh ID and a base revision predicted from current state.
async function requeue(op: PendingOp, apiBase: string): Promise<void> {
  const workspace = (await currentWorkspace(apiBase)) ?? { entities: new Map() };
  const identity = intentWrites(op.intent)[0]!;
  const base = isCreateIntent(op.intent) ? null : predictBase(workspace, await opsAhead(workspace), identity);
  await idbQueueOp({ op: 'command', commandId: genId('c'), intent: op.intent, base });
}

/** Put the user's intent back in the queue (original order) and forget the retained copies. */
export async function retryRetainedOp(id: number, apiBase = ''): Promise<number> {
  const all = await idbGetRetainedOps();
  const target = all.find(r => r.id === id);
  if (!target) return 0;
  const group = retryGroup(all, target);
  for (const r of group) {
    await requeue(r.op, apiBase);
    await idbDeleteRetainedOp(r.id!);
  }
  return group.length;
}

/** Abandon the user's intent for this op (and, for a refused create, its dependents). */
export async function discardRetainedOp(id: number): Promise<number> {
  const all = await idbGetRetainedOps();
  const target = all.find(r => r.id === id);
  if (!target) return 0;
  const group = retryGroup(all, target);
  for (const r of group) await idbDeleteRetainedOp(r.id!);
  return group.length;
}
