import type { Duty, Reminder, SavedFilter, Tag, Task } from '../types';
import { markUpgradeRequired, type ApiConfig } from './client';
import type { ApiResult } from './result';
import { api } from './endpoints';
import { buildEnvelope, type BuildContext, type CommandOp } from '../sync/envelope';
import { parseCommandEnvelope, type CommandEnvelope, type ChangesResult } from '@shared/wire/commands';
import { parseProjectId, parseTaskId, type TagId } from '@shared/parse';
import { parseEntityReadKey } from '@shared/wire/versions';
import type { RetainedReason } from './retainedOps';
import type { StoredPendingOp } from './pendingOps';
import { isDurableFailure } from './result';
import { messageFromResult, heldBehind, ATTEMPTS_CAP } from './syncPolicy';
import { intentEntityId, intentWrites, isCreateIntent, isDutyIntent, isFilterIntent, isProjectIntent, isReminderIntent, isTagIntent, withTagReplaced, type Intent } from '../sync/intent';
import { currentWorkspace } from '../sync/pull';
import { idbGetRetainedOps, idbPutRetainedOp, idbRetainOp } from '../idb/retainedOps';
import { idbReadCanonicalCursor } from '../idb/canonical';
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

// Retain (then remove from the queue) every later command that cannot be sent now that this one was refused.
// Returns their IDB ids so the flush loop can skip them without re-fetching.
async function holdDependents(refused: StoredPendingOp): Promise<number[]> {
  const later = (await idbGetPendingOps()).filter(op => op.id > refused.id);
  const held = heldBehind(refused, later);
  const dependsOn = intentEntityId(refused.intent) ?? intentWrites(refused.intent)[0]!;
  const message = isCreateIntent(refused.intent) ? 'Not sent because what it depends on was rejected.' : 'Not sent because an earlier change to the same thing was refused.';
  for (const op of held) {
    await idbRetainOp(op, { kind: 'dependency', dependsOn, message });
    await idbDeletePendingOp(op.id);
  }
  return held.map(op => op.id);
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

async function settleAccepted(op: StoredPendingOp, accepted: ChangesResult | null, epoch: number | undefined): Promise<boolean> {
  if (accepted) {
    await idbLandOp(op, revisionsWritten(accepted), epoch);
    return true;
  }
  await idbDeletePendingOp(op.id);
  return false;
}

/** The parent task or project an intent names, whose current revision its command must carry. */
function parentKey(intent: Intent): { entity: 'task' | 'project'; id: string } | null {
  if (!('parentId' in intent) || !intent.parentId) return null;
  return { entity: isProjectIntent(intent) ? 'project' : 'task', id: intent.parentId };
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
    || intent.kind === 'task.project' || intent.kind === 'task.parent' || intent.kind === 'project.create'
    || intent.kind === 'project.parent' || intent.kind === 'project.delete' || intent.kind === 'link.add' || intent.kind === 'link.remove'
    || intent.kind === 'duty.create' || intent.kind === 'reminder.create' || intent.kind === 'tag.create' || intent.kind === 'tag.delete') {
    return null;
  }
  // The first planning settings replace nothing, and the others here name every field they set, so there is nothing to read.
  if (intent.kind === 'planning.zone' || isProjectIntent(intent) || intent.kind === 'filter.create' || intent.kind === 'filter.delete') return { row: null, structuralRevision: 0, projectRevision: null };
  const ws = await currentWorkspace(apiBase);
  if (!ws) return null;
  let row: Task | null = null;
  let duty: Duty | null = null;
  let reminder: Reminder | null = null;
  let tag: Tag | null = null;
  let filter: SavedFilter | null = null;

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
  } else if (isFilterIntent(intent)) {
    const img = ws.entities.get(`filter:${intent.id}`);
    if (!img || img.entity !== 'filter' || img.row === null || img.revision !== op.base) return null;
    filter = img.row;
  } else {
    const img = ws.entities.get(`task:${intent.id}`);
    if (!img || img.entity !== 'task' || img.row === null || img.revision !== op.base) return null;
    row = img.row;
  }

  return { row, duty, reminder, tag, filter, structuralRevision: 0, projectRevision: null };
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
        let filter: SavedFilter | null = null;
        let structuralRevision: number;
        if (isDutyIntent(op.intent)) {
          const target = await api.entity({ entity: 'duty', id: op.intent.id }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          duty = target.value.entity === 'duty' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        } else if (isProjectIntent(op.intent)) {
          const projectId = parseProjectId(op.intent.id);
          if (!projectId.ok) return { result: synthetic(422, 'The change refers to an invalid project ID.'), op };
          const target = await api.entity({ entity: 'project', id: projectId.value }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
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
        } else if (isFilterIntent(op.intent)) {
          const target = await api.entity({ entity: 'filter', id: op.intent.id }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          filter = target.value.entity === 'filter' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        } else {
          const taskId = parseTaskId(lookupTaskId(op));
          if (!taskId.ok) return { result: synthetic(422, 'The change refers to an invalid task ID.'), op };
          const target = await api.entity({ entity: 'task', id: taskId.value }, config);
          if (target.kind !== 'ok') return { result: failedRead(target), op };
          row = target.value.entity === 'task' ? target.value.row : null;
          structuralRevision = target.value.structuralRevision;
        }
        const parentRef = parentKey(op.intent);
        const projectRef = 'projectId' in op.intent ? (parentRef === null ? op.intent.projectId : null)
          : op.intent.kind === 'duty.content' ? duty?.project_id ?? null : null;
        let projectRevision: number | null = null;
        if (projectRef) {
          const projectId = parseProjectId(projectRef);
          if (!projectId.ok) return { result: synthetic(422, 'The change refers to an invalid project ID.'), op };
          const project = await api.entity({ entity: 'project', id: projectId.value }, config);
          if (project.kind !== 'ok') return { result: failedRead(project), op };
          projectRevision = project.value.version?.revision ?? null;
        }
        let parentRevision: number | null = null;
        if (parentRef) {
          const key = parseEntityReadKey(parentRef);
          if (!key.ok) return { result: synthetic(422, 'The change refers to an invalid parent ID.'), op };
          const parent = await api.entity(key.value, config);
          if (parent.kind !== 'ok') return { result: failedRead(parent), op };
          parentRevision = parent.value.version?.revision ?? null;
        }
        ctx = { row, duty, reminder, tag, filter, structuralRevision, projectRevision, parentRevision };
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

    // Read before sending: a rollback can happen while the reply is on its way, and must count as later than this command.
    const epoch = (await idbReadCanonicalCursor(config.apiBase))?.epoch;
    const { result, op: live } = await sendCommand(op, config);

    if (result.kind === 'contract') {
      // 2xx response whose body failed the schema check. The server already applied the write.
      console.error('[sync] contract violation on queued op; dropping', op.intent.kind);
      _unreconciled = true;
      await settleAccepted(live, null, epoch);
      flushed++;
      continue;
    }

    if (result.kind === 'ok') {
      if (!await settleAccepted(live, result.value as ChangesResult, epoch)) _unreconciled = true;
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
      for (const id of await holdDependents(op)) skippedIds.add(id);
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
