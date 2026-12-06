import { parseTaskRow } from '@shared/wire/rows';
import type { Duty, Task } from '../types';
import type { ApiConfig } from './client';
import type { ApiResult } from './result';
import { toRequest, rebindTaskId } from './pendingOps';
import { api } from './endpoints';
import { buildEnvelope, type CommandOp } from '../sync/envelope';
import { parseCommandEnvelope, type CommandEnvelope } from '@shared/wire/commands';
import { parseDutyId, parseProjectId, parseTaskId } from '@shared/parse';
import type { ChangesResult } from '@shared/wire/commands';
import type { RetainedReason } from './retainedOps';
import type { PendingOp } from './pendingOps';
import { isDurableFailure } from './result';
import { messageFromResult, referencesTaskId, ATTEMPTS_CAP } from './syncPolicy';
import { intentHeldBy, intentTaskId, intentWrites, isDutyIntent } from '../sync/intent';
import { idbRetainOp } from '../idb/retainedOps';
import { idbLandOp } from '../idb/landedOps';
import {
  idbGetPendingOps, idbDeletePendingOp, idbPutPendingOp,
} from '../idb/pendingOps';

export interface FlushSummary {
  flushed: number;
  rejected: string[];
  halted: boolean;
  /** An accepted op left the queue without a ledger entry (legacy op, unreadable response), so only a pull can reconcile it. */
  unrecorded: boolean;
}

// Set when an accepted op left the queue with no ledger entry; stays set until a pull succeeds, so a
// reconciliation pull that fails (or a later flush that halts) does not forget it. Not persisted: it only
// concerns legacy ops and unreadable responses, and a reload pulls from scratch anyway.
let _unreconciled = false;

export function markReconciled(): void {
  _unreconciled = false;
}

// Surfaced once per app session when an op sits wedged at the attempts cap.
let _stuckNoticeFired = false;

export function _resetStuckNotice(): void {
  _stuckNoticeFired = false;
}

// Rebind all queued ops that reference oldId to newId.
async function rebindTempId(oldId: string, newId: string): Promise<void> {
  const pending = await idbGetPendingOps();
  for (const op of pending) {
    const rebound = rebindTaskId(op, oldId, newId);
    if (rebound !== op) await idbPutPendingOp(rebound);
  }
}

// Retain (then remove from the queue) all queued ops that reference taskId. Returns the IDB ids that were
// deleted so the flush loop can skip them without re-fetching.
async function dropDependentOps(taskId: string, dependsOn: string): Promise<Set<number>> {
  const skipped = new Set<number>();
  const pending = await idbGetPendingOps();
  for (const op of pending) {
    if (referencesTaskId(op, taskId) && op.id !== undefined) {
      await idbRetainOp(op, { kind: 'dependency', dependsOn, message: 'Not sent because the task it depends on was rejected.' });
      await idbDeletePendingOp(op.id);
      skipped.add(op.id);
    }
  }
  return skipped;
}

// Retain (then remove from the queue) every later command that writes an identity the refused command
// wrote. Their guards were predicted assuming the refused one would land, so after a refusal they no
// longer mean anything: another device's write could even match one by coincidence and let a delete
// through. They wait for an explicit retry instead.
async function holdSameIdentityOps(refused: CommandOp, skipped: Set<number>): Promise<void> {
  const written = new Set(intentWrites(refused.intent));
  const dependsOn = intentTaskId(refused.intent) ?? [...written][0]!;
  const pending = await idbGetPendingOps();
  for (const op of pending) {
    if (op.op !== 'command' || op.id === undefined || op.id === refused.id || skipped.has(op.id)) continue;
    if (op.id < (refused.id ?? 0) || !intentHeldBy(op.intent).some(identity => written.has(identity))) continue;
    await idbRetainOp(op, { kind: 'dependency', dependsOn, message: 'Not sent because an earlier change to the same task was refused.' });
    await idbDeletePendingOp(op.id);
    skipped.add(op.id);
  }
}

// The revision the server gave each identity the command wrote, so a later read can tell exactly when
// canonical has caught up with it.
function revisionsWritten(result: ChangesResult): Record<string, number> {
  const out: Record<string, number> = {};
  for (const change of result.changes) {
    if (change.entity === 'task' || change.entity === 'project' || change.entity === 'link' || change.entity === 'duty') out[`${change.entity}:${change.id}`] = change.after.revision;
  }
  return out;
}

// The server accepted this op. A command stays in the landed ledger until a pull absorbs it, so the view
// and the revisions predicted for later writes keep counting it if the flush then halts and the pull is
// skipped; legacy ops have no such bookkeeping.
async function settleAccepted(op: PendingOp, accepted: ChangesResult | null): Promise<boolean> {
  // Without a readable response there is nothing to match canonical against, so the op just leaves the
  // queue and only a pull can reconcile it; the caller is told so it does not skip that pull.
  if (op.op === 'command' && op.id !== undefined && accepted) { await idbLandOp(op, revisionsWritten(accepted)); return true; }
  await idbDeletePendingOp(op.id!);
  return false;
}

// The task whose row and the aggregate revision to ask the server about before building a command.
function lookupTaskId(op: CommandOp): string {
  const i = op.intent;
  return i.kind === 'link.add' || i.kind === 'link.remove' ? i.from : i.id;
}

const synthetic = (status: number, error: string): ApiResult<unknown> => ({ kind: 'http', status, body: { error } });

/**
 * Send one command. The envelope is built once, from the server's current row and aggregate
 * revision, and persisted before the first send; every retry (a lost response, a transient failure)
 * resends exactly that payload under the same command ID, so the server replays the original result
 * instead of applying it twice. Only a structural-guard conflict, which proves nothing was applied,
 * discards it and builds again, once.
 */
async function sendCommand(initial: CommandOp, config: ApiConfig): Promise<{ result: ApiResult<unknown>; op: CommandOp }> {
  let op = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    // A previously sent envelope is only trusted if it still parses; anything else is rebuilt.
    const stored = attempt === 0 && op.sent !== undefined ? parseCommandEnvelope(op.sent) : null;
    let envelope: CommandEnvelope;
    if (stored?.ok) {
      envelope = stored.value;
    } else {
      let row: Task | null = null;
      let duty: Duty | null = null;
      let structuralRevision: number;
      if (isDutyIntent(op.intent)) {
        const dutyId = parseDutyId(op.intent.id);
        if (!dutyId.ok) return { result: synthetic(422, 'The change refers to an invalid routine ID.'), op };
        const target = await api.entity({ entity: 'duty', id: dutyId.value }, config);
        if (target.kind !== 'ok') return { result: target, op };
        duty = target.value.entity === 'duty' ? target.value.row as Duty | null : null;
        structuralRevision = target.value.structuralRevision;
      } else {
        const taskId = parseTaskId(lookupTaskId(op));
        if (!taskId.ok) return { result: synthetic(422, 'The change refers to an invalid task ID.'), op };
        const target = await api.entity({ entity: 'task', id: taskId.value }, config);
        if (target.kind !== 'ok') return { result: target, op };
        row = target.value.entity === 'task' ? target.value.row : null;
        structuralRevision = target.value.structuralRevision;
      }
      // The project whose revision the command must name: a task's new project, or a routine's template project.
      const projectRef = op.intent.kind === 'task.project' || op.intent.kind === 'duty.create' ? op.intent.projectId
        : op.intent.kind === 'duty.content' ? duty?.project_id ?? null : null;
      let projectRevision: number | null = null;
      if (projectRef) {
        const projectId = parseProjectId(projectRef);
        if (!projectId.ok) return { result: synthetic(422, 'The change refers to an invalid project ID.'), op };
        const project = await api.entity({ entity: 'project', id: projectId.value }, config);
        if (project.kind !== 'ok') return { result: project, op };
        projectRevision = project.value.version?.revision ?? null;
      }
      const built = buildEnvelope(op, { row, duty, structuralRevision, projectRevision });
      if (!built.ok) return { result: synthetic(422, built.error[0]?.message ?? 'The change could not be expressed as a command.'), op };
      envelope = built.value;
      op = { ...op, sent: envelope };
      if (op.id !== undefined) await idbPutPendingOp(op);
    }
    const result = await api.applyChanges(envelope, config);
    const code = result.kind === 'http' ? result.body.contractError?.code : undefined;
    if (code === 'structural_conflict' && attempt === 0) {
      { const { sent: _discarded, ...rest } = op; op = rest as CommandOp; }
      if (op.id !== undefined) await idbPutPendingOp(op);
      continue;
    }
    // Two structural conflicts in a row mean the graph is busy, not that the command is wrong.
    return { result: code === 'structural_conflict' ? { kind: 'network' } : result, op };
  }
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

// Overlapping flushes (StrictMode's doubled effects, a service-worker nudge landing mid-cycle)
// would each send the same queued op and duplicate creates, so concurrent callers share one run.
let inFlight: Promise<FlushSummary> | null = null;
// A caller that arrives mid-flush may have just queued something the running pass has already read past (quick-add
// queues a create and, a moment later, the edit that carries the date and title). It asks for one more pass.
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

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.id !== undefined && skippedIds.has(op.id)) continue;

    let live: PendingOp = op;
    let result: ApiResult<unknown>;
    if (op.op === 'command') {
      const sent = await sendCommand(op, config);
      result = sent.result;
      live = sent.op;
    } else {
      result = await toRequest(op, config);
    }

    if (result.kind === 'contract') {
      // 2xx response whose body failed the schema check. The server has already
      // applied the write — drop the op to prevent retry duplication.
      console.error('[sync] contract violation on queued op; dropping', op.op);
      _unreconciled = true;
      await settleAccepted(live, null);
      if (op.op === 'task.create') {
        const raw = result.raw as Record<string, unknown> | undefined;
        const serverId = typeof raw?.['id'] === 'string' ? raw['id'] : null;
        if (serverId) {
          await rebindTempId(op.localId, serverId);
          for (let j = i + 1; j < ops.length; j++) {
            ops[j] = rebindTaskId(ops[j]!, op.localId, serverId);
          }
        }
      }
      flushed++;
      continue;
    }

    if (result.kind === 'ok') {
      if (op.op === 'task.create') {
        _unreconciled = true;
        // Parse the server row BEFORE deleting the op so that a validation
        // failure doesn't leave the op gone with no rebinding done.
        const parsed = parseTaskRow(result.value);
        const oldId = op.localId;

        if (!parsed.ok) {
          console.error('[sync] offline-create response failed schema check', parsed.error);
          await idbDeletePendingOp(op.id!);
          const raw = result.value as Record<string, unknown>;
          const serverId = typeof raw?.['id'] === 'string' ? raw['id'] : null;
          if (serverId) {
            await rebindTempId(oldId, serverId);
            for (let j = i + 1; j < ops.length; j++) {
              ops[j] = rebindTaskId(ops[j]!, oldId, serverId);
            }
          }
          flushed++;
          continue;
        }

        const newId = parsed.value.id;
        await idbDeletePendingOp(op.id!);
        // Rebind in IDB and in the local array so subsequent ops in this cycle
        // use the real server ID, not the temp ID.
        await rebindTempId(oldId, newId);
        for (let j = i + 1; j < ops.length; j++) {
          ops[j] = rebindTaskId(ops[j]!, oldId, newId);
        }
      } else {
        if (!await settleAccepted(live, op.op === 'command' ? result.value as ChangesResult : null)) _unreconciled = true;
      }
      flushed++;
      continue;
    }

    if (isDurableFailure(result)) {
      // 4xx rejection: the write can never succeed. Retain it with diagnostics, remove it from the queue and report to caller.
      const message = messageFromResult(result);
      rejected.push(message);
      // Keep the user's intent with the diagnostics before it leaves the queue.
      await idbRetainOp(op, retainedReason(result));
      await idbDeletePendingOp(op.id!);

      if (op.op === 'task.create' || (op.op === 'command' && op.intent.kind === 'task.create')) {
        const createdId = op.op === 'task.create' ? op.localId : (op.intent as { id: string }).id;
        // All ops targeting this temp ID will also fail (the task will never
        // exist on the server), so drop them and mark them as skipped in the
        // current loop to avoid sending doomed requests.
        const newSkipped = await dropDependentOps(createdId, createdId);
        for (const id of newSkipped) skippedIds.add(id);
      }
      if (op.op === 'command') await holdSameIdentityOps(op, skippedIds);
      continue;
    }

    // Transient failure (network, 5xx, unconfigured): increment attempts and
    // stop the flush to preserve op ordering. Later ops are not attempted.
    const newAttempts = op.attempts + 1;
    await idbPutPendingOp({ ...live, attempts: newAttempts } as PendingOp);
    halted = true;

    if (newAttempts >= ATTEMPTS_CAP && !_stuckNoticeFired) {
      _stuckNoticeFired = true;
      rejected.push('Some changes aren\'t syncing — they may need to be redone.');
    }

    break;
  }

  return { flushed, rejected, halted, unrecorded: _unreconciled };
}
