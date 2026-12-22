import type { Task } from '../types';
import { createsEntity, describeIntent, intentEntityId, intentNeeds, intentWrites, isDutyIntent, isProjectIntent, isReminderIntent } from './intent';
import type { PendingOp } from '../api/pendingOps';
import type { RetainedOp } from '../api/retainedOps';
import { idbDeleteRetainedOp, idbGetRetainedOps } from '../idb/retainedOps';
import { queueIntents } from './commit';

/** One-line description of the intent a retained op preserves. */
export function describeRetainedOp(retained: RetainedOp): string {
  return describeIntent(retained.op.intent);
}

/** The identity a create would have made. */
const createdIdentity = (op: PendingOp): string | null => (createsEntity(op.intent) ? intentWrites(op.intent)[0]! : null);

const madeOrder = (r: RetainedOp): [string, number, number] => [r.op.created_at, r.reason.kind === 'dependency' ? 1 : 0, r.id ?? 0];

/**
 * Orders retained changes by when the user made them. The retained id alone is not enough: a change that is
 * retried and refused again gets a new id, behind changes made after it. Commands from one save share a time,
 * so there the refused one goes ahead of those held behind it.
 */
export function byWhenMade(a: RetainedOp, b: RetainedOp): number {
  const [aAt, aHeld, aId] = madeOrder(a);
  const [bAt, bHeld, bId] = madeOrder(b);
  return aAt < bAt ? -1 : aAt > bAt ? 1 : aHeld - bHeld || aId - bId;
}

/** What a dependency reason names when it was held behind this op. */
const refusalKey = (op: PendingOp): string => intentEntityId(op.intent) ?? intentWrites(op.intent)[0]!;

/** True for a held-back create that replaces a routine: the second half of a schedule change. */
const isReplacement = ({ reason, op }: RetainedOp): boolean =>
  reason.kind === 'dependency' && op.intent.kind === 'duty.create' && op.intent.replaces !== undefined;

/** True when these are the end of a routine and the create that replaces it, queued together by one schedule change. */
const isScheduleChange = (end: RetainedOp, start: RetainedOp): boolean =>
  isReplacement(start) && start.op.intent.kind === 'duty.create' && end.op.intent.kind === 'duty.status' && end.op.intent.status === 'ended'
  && end.op.intent.id === start.op.intent.replaces && end.op.created_at === start.op.created_at;

/**
 * True while a held-back change still has the refused change it was held behind, or another change held
 * behind the same one, made before it. Those are decided first so that retries keep the order the changes
 * were made in; once they are retried or discarded, this one can be retried on its own.
 */
export function isWaitingBehindRefusal(retained: RetainedOp, all: readonly RetainedOp[]): boolean {
  const { reason } = retained;
  if (reason.kind !== 'dependency') return false;
  return all.some(other => other.id !== retained.id && byWhenMade(other, retained) < 0 && (
    (other.reason.kind === 'dependency' && other.reason.dependsOn === reason.dependsOn)
    || refusalKey(other.op) === reason.dependsOn
  ));
}

/**
 * False while the op waits behind an earlier refused change, when its task no longer exists, or for a
 * replacement routine: it is only sent along with the end it was made with, since the two would otherwise run
 * side by side.
 */
export function canRetryRetainedOp(retained: RetainedOp, tasks: readonly Task[], all: readonly RetainedOp[]): boolean {
  if (isWaitingBehindRefusal(retained, all) || isReplacement(retained)) return false;
  const { intent } = retained.op;
  if (intent.kind === 'task.create' || intent.kind === 'link.add' || intent.kind === 'link.remove' || isDutyIntent(intent) || isProjectIntent(intent)) return true;
  if (intent.kind === 'reminder.create') return tasks.some(t => t.id === intent.taskId);
  if (isReminderIntent(intent) || intent.kind === 'planning.zone') return true;
  return tasks.some(t => t.id === intent.id);
}

/** True when `r` belongs with `member` because both came from one save: a routine's schedule change, or an edit of a reminder. */
const isSameSave = (r: RetainedOp, member: RetainedOp): boolean => {
  if (isScheduleChange(member, r) || isScheduleChange(r, member)) return true;
  const { intent } = member.op;
  return isReminderIntent(intent) && intent.kind !== 'reminder.create'
    && r.reason.kind === 'dependency' && r.reason.dependsOn === intent.id && r.op.created_at === member.op.created_at;
};

/** True when `r` was held back and needs something that `member` creates. */
const needsCreated = (r: RetainedOp, member: RetainedOp): boolean => {
  const created = createdIdentity(member.op);
  return created !== null && r.reason.kind === 'dependency' && intentNeeds(r.op.intent).includes(created);
};

/**
 * The retained ops to re-queue or discard together for `target`, in the order they were made. A refused create takes
 * the changes that need what it creates, and those that need what they create in turn. Other changes held behind it,
 * such as an edit of a task that was to move into a refused project, stay for the user to decide. Parts of one save go
 * together (`isSameSave`). A retry also leaves out a change made after one that stays undecided and writes something it
 * writes or needs: sent first, it would be refused, or be undone when the other is retried.
 */
export function retainedGroup(all: readonly RetainedOp[], target: RetainedOp, action: 'retry' | 'discard'): RetainedOp[] {
  const ordered = [...all].sort(byWhenMade);
  const group = new Set([target]);
  const isBlocked = (r: RetainedOp): boolean => {
    const uses = [...intentWrites(r.op.intent), ...intentNeeds(r.op.intent)];
    return ordered.slice(0, ordered.indexOf(r)).some(o => !group.has(o) && intentWrites(o.op.intent).some(identity => uses.includes(identity)));
  };
  // In the order made, so whatever comes before a change is decided first.
  for (const r of ordered) {
    if (group.has(r)) continue;
    const members = [...group];
    if (members.some(member => isSameSave(r, member))
      || (members.some(member => needsCreated(r, member)) && (action === 'discard' || (!isReplacement(r) && !isBlocked(r))))) group.add(r);
  }
  return ordered.filter(r => group.has(r));
}

/** Put the user's intent back in the queue (original order) and forget the retained copies. */
export async function retryRetainedOp(id: number, apiBase = ''): Promise<number> {
  const all = await idbGetRetainedOps();
  const target = all.find(r => r.id === id);
  // The list on screen can be older than the store: a change ahead of this one may have just been refused again.
  if (!target || isWaitingBehindRefusal(target, all)) return 0;
  const group = retainedGroup(all, target, 'retry');
  // Fresh command IDs, and base revisions predicted from the workspace as it is now. Queued in one
  // transaction, so the end of a routine is never sent without its replacement.
  await queueIntents(group.map(r => r.op.intent), apiBase, group.map(r => r.op.created_at));
  for (const r of group) await idbDeleteRetainedOp(r.id!);
  return group.length;
}

/** Abandon the user's intent for this op and whatever only makes sense with it (`retainedGroup`). */
export async function discardRetainedOp(id: number): Promise<number> {
  const all = await idbGetRetainedOps();
  const target = all.find(r => r.id === id);
  if (!target) return 0;
  const group = retainedGroup(all, target, 'discard');
  for (const r of group) await idbDeleteRetainedOp(r.id!);
  return group.length;
}
