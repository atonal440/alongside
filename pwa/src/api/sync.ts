import type { Duty, Reminder, Tag, Task } from '../types';
import { markUpgradeRequired, type ApiConfig } from './client';
import type { ApiResult } from './result';
import { api } from './endpoints';
import { buildEnvelope, type BuildContext, type CommandOp } from '../sync/envelope';
import { parseCommandEnvelope, type CommandEnvelope, type ChangesResult } from '@shared/wire/commands';
import { parseProjectId, parseTaskId, type TagId } from '@shared/parse';
import type { RetainedReason } from './retainedOps';
import type { StoredPendingOp } from './pendingOps';
import { isDurableFailure } from './result';
import { messageFromResult, referencesTaskId, ATTEMPTS_CAP } from './syncPolicy';
import { intentBlocks, intentEntityId, intentHeldBy, intentWrites, isDutyIntent, isReminderIntent, isTagIntent, withTagReplaced } from '../sync/intent';
import { currentWorkspace } from '../sync/pull';
import { idbGetRetainedOps, idbPutRetainedOp, idbRetainOp } from '../idb/retainedOps';
import { idbLandOp } from '../idb/landedOps';
import { idbGetPendingOps, idbDeletePendingOp, idbPutPendingOp } from '../idb/pendingOps';

export interface FlushSummary {
  flushed: number;
  rejected: string[];
  halted: boolean;
  /** An accepted op left the queue without a ledger entry (unreadable response), so only a pull can reconcile it. */
  unrecorded: boolean;
}

// Set when an accepted op left the queue with no ledger entry; stays set until a pull succeeds, so a
// reconciliation pull that fails (or a later flush that halts) does not forget it.
let _unreconciled = false;

export function markReconciled(): void {
  _unreconciled = false;
}

// Surfaced once per app session when an op sits wedged at the attempts cap.
let _stuckNoticeFired = false;

export function _resetStuckNotice(): void {
  _stuckNoticeFired = false;
}

// Retain (then remove from the queue) all queued ops that reference taskId, and later ones that write what those
// would have created (a reminder on the task). Returns the IDB ids that were deleted so the flush loop can skip
// them without re-fetching.
async function dropDependentOps(taskId: string, dependsOn: string): Promise<Set<number>> {
  const skipped = new Set<number>();
  const heldIdentities = new Set<string>();
  const pending = await idbGetPendingOps();
  for (const op of pending) {
    if (referencesTaskId(op, taskId) || intentHeldBy(op.intent).some(identity => heldIdentities.has(identity))) {
      for (const identity of intentWrites(op.intent)) heldIdentities.add(identity);
      await idbRetainOp(op, { kind: 'dependency', dependsOn, message: 'Not sent because the task it depends on was rejected.' });
      await idbDeletePendingOp(op.id);
      skipped.add(op.id);
    }
  }
  return skipped;
}

// Retain (then remove from the queue) every later command that writes or needs an identity the refused command wrote,
// and so on for what those would have written: each was guarded by a revision that will now not exist.
async function holdSameIdentityOps(refused: StoredPendingOp, skipped: Set<number>): Promise<void> {
  const written = new Set(intentBlocks(refused.intent));
  const dependsOn = intentEntityId(refused.intent) ?? [...written][0]!;
  const pending = await idbGetPendingOps();
  for (const op of pending) {
    if (op.id === refused.id || skipped.has(op.id)) continue;
    if (op.id < refused.id || !intentHeldBy(op.intent).some(identity => written.has(identity))) continue;
    for (const identity of intentBlocks(op.intent)) written.add(identity);
    await idbRetainOp(op, { kind: 'dependency', dependsOn, message: 'Not sent because an earlier change it builds on was refused.' });
    await idbDeletePendingOp(op.id);
    skipped.add(op.id);
  }
}

// The tag that already has the name a refused `tag.create` asked for: another device made it first.
function existingTag(op: StoredPendingOp, result: ApiResult<unknown>): { from: TagId; to: TagId } | null {
  if (op.intent.kind !== 'tag.create' || result.kind !== 'http' || result.body.contractError?.code !== 'title_taken') return null;
  const current = result.body.contractError.currentEntity;
  return current?.entity === 'tag' && current.row !== null ? { from: op.intent.id, to: current.row.id } : null;
}

// Use the existing tag instead: drop the create, and point everything queued or waiting for review at
// that tag. Returns what changed in the queue.
async function mergeIntoTag(op: StoredPendingOp, { from, to }: { from: TagId; to: TagId }): Promise<StoredPendingOp[]> {
  const changed: StoredPendingOp[] = [];
  for (const later of await idbGetPendingOps()) {
    const intent = withTagReplaced(later.intent, from, to);
    if (later.id <= op.id || intent === later.intent) continue;
    changed.push({ ...later, intent });
    await idbPutPendingOp({ ...later, intent });
  }
  for (const retained of await idbGetRetainedOps()) {
    const intent = withTagReplaced(retained.op.intent, from, to);
    if (intent !== retained.op.intent) await idbPutRetainedOp({ ...retained, op: { ...retained.op, intent } });
  }
  await idbDeletePendingOp(op.id);
  return changed;
}

// The revision the server gave each identity the command wrote, so a later read can tell exactly when
// canonical has caught up with it.
function revisionsWritten(result: ChangesResult): Record<string, number> {
  const out: Record<string, number> = {};
  for (const change of result.changes) {
    if (change.entity === 'task' || change.entity === 'project' || change.entity === 'link' || change.entity === 'duty'
      || change.entity === 'reminder' || change.entity === 'tag' || change.entity === 'filter' || change.entity === 'planning_settings') {
      out[`${change.entity}:${change.id}`] = change.after.revision;
    }
  }
  return out;
}

async function settleAccepted(op: StoredPendingOp, accepted: ChangesResult | null): Promise<boolean> {
  if (accepted) {
    await idbLandOp(op, revisionsWritten(accepted));
    return true;
  }
  await idbDeletePendingOp(op.id);
  return false;
}

// The task whose row and aggregate revision to ask the server about if local canonical cannot supply them.
function lookupTaskId(op: CommandOp): string {
  const i = op.intent;
  return i.kind === 'link.add' || i.kind === 'link.remove' ? i.from : intentEntityId(i) ?? '';
}

// An unreadable reply to a read says nothing about the command, which has not been sent: keep it queued and try later.
// (Only an unreadable reply to the write itself means the server applied it.)
// JSON in a shape this build does not know will not fix itself, so also tell the user to reload; a page that is not
// JSON at all is something in between (a captive portal, a proxy) and passes.
function failedRead(result: ApiResult<unknown>): ApiResult<unknown> {
  if (result.kind !== 'contract') return result;
  if (!result.issues.some(issue => issue.code === 'invalid_json')) markUpgradeRequired();
  return { kind: 'network' };
}

const synthetic = (status: number, error: string): ApiResult<unknown> => ({ kind: 'http', status, body: { error } });

/**
 * Try to build the send context from the locally cached canonical workspace, avoiding a pre-flight
 * `POST /api/v2/entity` round trip. Returns null when the cache lacks the target row, project
 * revision, or structural revision (e.g. cold start, chained offline edits, or structural retry).
 */
async function localBuildContext(op: CommandOp, apiBase: string): Promise<BuildContext | null> {
  const { intent } = op;
  // Structural commands need the server's aggregate structuralRevision; only non-structural edits
  // can build directly from the locally cached canonical row without a pre-flight /api/v2/entity.
  if (intent.kind === 'task.create' || intent.kind === 'task.delete' || intent.kind === 'task.complete'
    || intent.kind === 'task.project' || intent.kind === 'link.add' || intent.kind === 'link.remove'
    || intent.kind === 'duty.create' || intent.kind === 'reminder.create' || intent.kind === 'tag.create' || intent.kind === 'tag.delete') {
    return null;
  }
  // The first planning settings replace nothing, so there is nothing to read.
  if (intent.kind === 'planning.zone') return { row: null, structuralRevision: 0, projectRevision: null };
  const ws = await currentWorkspace(apiBase);
  if (!ws) return null;
  let row: Task | null = null;
  let duty: Duty | null = null;
  let reminder: Reminder | null = null;
  let tag: Tag | null = null;

  if (isDutyIntent(intent)) {
    const img = ws.entities.get(`duty:${intent.id}`);
    if (!img || img.entity !== 'duty' || img.row === null || img.revision !== op.base) return null;
    duty = img.row;
    // A content edit names the template's project at the server's current revision, which the cached copy
    // can be behind (a rename on another device), so that one is read fresh.
    if (intent.kind === 'duty.content' && duty.project_id) return null;
  } else if (isReminderIntent(intent)) {
    const img = ws.entities.get(`reminder:${intent.id}`);
    if (!img || img.entity !== 'reminder' || img.row === null || img.revision !== op.base) return null;
    reminder = img.row;
  } else if (isTagIntent(intent)) {
    const img = ws.entities.get(`tag:${intent.id}`);
    if (!img || img.entity !== 'tag' || img.row === null || img.revision !== op.base) return null;
    tag = img.row;
  } else {
    const img = ws.entities.get(`task:${intent.id}`);
    if (!img || img.entity !== 'task' || img.row === null || img.revision !== op.base) return null;
    row = img.row;
  }

  return { row, duty, reminder, tag, structuralRevision: 0, projectRevision: null };
}

/**
 * Send one command. The envelope is built once (preferring the local canonical cache, falling back
 * to `/api/v2/entity` when missing or on a structural conflict) and persisted before the first send;
 * retries after a lost response replay the exact payload under the same command ID.
 */
async function sendCommand(initial: StoredPendingOp, config: ApiConfig): Promise<{ result: ApiResult<unknown>; op: StoredPendingOp }> {
  let op = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    const stored = attempt === 0 && op.sent !== undefined ? parseCommandEnvelope(op.sent) : null;
    let envelope: CommandEnvelope;
    if (stored?.ok) {
      envelope = stored.value;
    } else {
      let ctx: BuildContext | null = attempt === 0 ? await localBuildContext(op, config.apiBase) : null;
      if (!ctx) {
        let row: Task | null = null;
        let duty: Duty | null = null;
        let reminder: Reminder | null = null;
        let tag: Tag | null = null;
        let structuralRevision: number;
        if (isDutyIntent(op.intent)) {
          const target = await api.entity({ entity: 'duty', id: op.intent.id }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          duty = target.value.entity === 'duty' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        } else if (isReminderIntent(op.intent)) {
          const target = await api.entity({ entity: 'reminder', id: op.intent.id }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          reminder = target.value.entity === 'reminder' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        } else if (isTagIntent(op.intent)) {
          const target = await api.entity({ entity: 'tag', id: op.intent.id }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          tag = target.value.entity === 'tag' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        } else {
          const taskId = parseTaskId(lookupTaskId(op));
          if (!taskId.ok) return { result: synthetic(422, 'The change refers to an invalid task ID.'), op };
          const target = await api.entity({ entity: 'task', id: taskId.value }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          row = target.value.entity === 'task' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        }
        const projectRef = op.intent.kind === 'task.project' || op.intent.kind === 'duty.create' ? op.intent.projectId
          : op.intent.kind === 'duty.content' ? duty?.project_id ?? null : null;
        let projectRevision: number | null = null;
        if (projectRef) {
          const projectId = parseProjectId(projectRef);
          if (!projectId.ok) return { result: synthetic(422, 'The change refers to an invalid project ID.'), op };
          const project = await api.entity({ entity: 'project', id: projectId.value }, config);
          if (project.kind !== 'ok') return { result: failedRead(project), op };
          projectRevision = project.value.version?.revision ?? null;
        }
        ctx = { row, duty, reminder, tag, structuralRevision, projectRevision };
      }
      const built = buildEnvelope(op, ctx);
      if (!built.ok) return { result: synthetic(422, built.error[0]?.message ?? 'The change could not be expressed as a command.'), op };
      envelope = built.value;
      op = { ...op, sent: envelope };
      await idbPutPendingOp(op);
    }
    const result = await api.applyChanges(envelope, config);
    const code = result.kind === 'http' ? result.body.contractError?.code : undefined;
    if (code !== 'structural_conflict') return { result, op };
    // Nothing was applied, and this envelope's structural guard can never match again: build a new one.
    const { sent: _discarded, ...rest } = op;
    op = rest as StoredPendingOp;
    await idbPutPendingOp(op);
  }
  // Two structural conflicts in a row mean the graph is busy, not that the command is wrong.
  return { result: { kind: 'network' }, op };
}

function retainedReason(result: ApiResult<unknown>): RetainedReason {
  const message = messageFromResult(result);
  const status = result.kind === 'http' ? result.status : 0;
  if (result.kind === 'http' && result.body.contractError?.code === 'revision_conflict') {
    const current = result.body.contractError.currentEntity?.version?.revision ?? result.body.contractError.currentLink?.version?.revision ?? null;
    return { kind: 'conflict', status, message, currentRevision: current };
  }
  return { kind: 'rejected', status, message };
}

// Single-flight flush: concurrent callers share one run; mid-flush arrivals request one more pass.
let inFlight: Promise<FlushSummary> | null = null;
let rerunRequested = false;

export function flushPendingOps(config: ApiConfig): Promise<FlushSummary> {
  if (inFlight) {
    rerunRequested = true;
    return inFlight;
  }
  inFlight = (async () => {
    let total = await flushQueue(config);
    while (rerunRequested && !total.halted) {
      rerunRequested = false;
      const next = await flushQueue(config);
      total = { flushed: total.flushed + next.flushed, rejected: [...total.rejected, ...next.rejected], halted: next.halted, unrecorded: next.unrecorded };
    }
    return total;
  })().finally(() => { inFlight = null; rerunRequested = false; });
  return inFlight;
}

async function flushQueue(config: ApiConfig): Promise<FlushSummary> {
  const ops = await idbGetPendingOps();
  let flushed = 0;
  const rejected: string[] = [];
  let halted = false;
  const skippedIds = new Set<number>();
  const rewritten = new Map<number, StoredPendingOp>();

  for (const queued of ops) {
    if (skippedIds.has(queued.id)) continue;
    const op = rewritten.get(queued.id) ?? queued;

    const { result, op: live } = await sendCommand(op, config);

    if (result.kind === 'contract') {
      // 2xx response whose body failed the schema check. The server already applied the write.
      console.error('[sync] contract violation on queued op; dropping', op.intent.kind);
      _unreconciled = true;
      await settleAccepted(live, null);
      flushed++;
      continue;
    }

    if (result.kind === 'ok') {
      if (!await settleAccepted(live, result.value as ChangesResult)) _unreconciled = true;
      flushed++;
      continue;
    }

    const existing = existingTag(op, result);
    if (existing !== null) {
      for (const changed of await mergeIntoTag(op, existing)) rewritten.set(changed.id, changed);
      continue;
    }

    if (isDurableFailure(result)) {
      const message = messageFromResult(result);
      rejected.push(message);
      await idbRetainOp(op, retainedReason(result));
      await idbDeletePendingOp(op.id);

      if (op.intent.kind === 'task.create') {
        const newSkipped = await dropDependentOps(op.intent.id, op.intent.id);
        for (const id of newSkipped) skippedIds.add(id);
      }
      await holdSameIdentityOps(op, skippedIds);
      continue;
    }

    // Transient failure (network, 5xx, unconfigured): increment attempts and stop the flush.
    const newAttempts = op.attempts + 1;
    await idbPutPendingOp({ ...live, attempts: newAttempts });
    halted = true;

    if (newAttempts >= ATTEMPTS_CAP && !_stuckNoticeFired) {
      _stuckNoticeFired = true;
      rejected.push('Some changes aren\'t syncing — they may need to be redone.');
    }
    break;
  }

  return { flushed, rejected, halted, unrecorded: _unreconciled };
}
