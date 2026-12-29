import { DurableObject } from 'cloudflare:workers';
import type { IsoDateTime } from '@shared/parse';
import type { RollbackTarget } from '@shared/wire/restorePoints';
import { CommandError } from '../domain/commands';
import type { Env } from '../index';
import { MUTATING_MCP_TOOLS } from '../mcp';
import type { OAuthRpcRequest } from './oauthStore';
import type { ReminderDispatchSummary } from './reminderDispatcher';
import { DEFAULT_WORKSPACE_NAME, ROLLBACK_JOURNAL_NAME, resolveWorkspaceStub } from './doBackend';
import {
  finishRollback,
  joinCarry,
  migrateWithRestorePoint,
  prepareRollback,
  readRestoreState,
  recordRestorePoint,
  splitCarry,
  usableBookmark,
  type RestoreState,
  type RollbackCarry,
} from './restorePoints';
import { captureRpc, type WorkspaceRpcEnvelope } from './rpc';
import { DoSqlDriver } from './sqlDriver';
import { WorkspaceEngine } from './WorkspaceEngine';

const ALARM_BACKOFF_MS = 5 * 60 * 1000;
/** How long a prepared rollback waits for the Worker to go on with it before it is called off. */
const ROLLBACK_WAIT_MS = 10_000;
/** How long a start waits to hear whether a rollback needs finishing. The cron asks again later. */
const JOURNAL_WAIT_MS = 3_000;
const ROLLBACK_JOURNAL_KEY = 'rollback:';

function maintenanceReadOnlyCommandError(): CommandError {
  return new CommandError(
    {
      code: 'maintenance_read_only',
      path: [],
      message: 'Workspace is temporarily read-only for storage maintenance. Retry shortly.',
      retryable: true,
      recoveryHint: 'Wait a few seconds and retry the request.',
    },
    503,
  );
}

function rollingBackCommandError(): CommandError {
  return new CommandError(
    {
      code: 'rollback_in_progress',
      path: [],
      message: 'The workspace is going back to an earlier moment. Retry shortly.',
      retryable: true,
      recoveryHint: 'Wait a few seconds and retry the request.',
    },
    503,
  );
}

/** Log a reminder dispatch that recorded anything, and return how many firings it recorded. */
function logReminderDispatch(fired: ReminderDispatchSummary): number {
  const total = fired.notify + fired.inbox_only + fired.skipped + fired.missed;
  if (total > 0 || fired.corrupt > 0) {
    console.log(`reminders: ${fired.notify} notify, ${fired.inbox_only} inbox only, ${fired.skipped} skipped, ${fired.missed} missed${fired.corrupt > 0 ? `, ${fired.corrupt} unreadable row(s) left out` : ''}`);
  }
  return total;
}

export class WorkspaceDO extends DurableObject<Env> {
  private readonly driver: DoSqlDriver;
  private readonly engine: WorkspaceEngine;
  /** Set from the moment a rollback is prepared until the restart, because anything written then would be lost. */
  private rollingBack = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.driver = new DoSqlDriver(ctx.storage);
    this.engine = new WorkspaceEngine(this.driver, {
      maintenance: env.MAINTENANCE_READ_ONLY === 'true',
    });
    void ctx.blockConcurrencyWhile(async () => {
      await migrateWithRestorePoint(this.driver, ctx.storage);
      await this.finishRollbackAtStart();
      await this.scheduleNextAlarm();
    });
  }

  /** Runs before the first request, so nobody sees the restored database with revoked access or old sync numbers in it. */
  private async finishRollbackAtStart(): Promise<void> {
    if (!this.ctx.id.equals(this.env.WORKSPACES.idFromName(DEFAULT_WORKSPACE_NAME))) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const carry = await Promise.race([
        resolveWorkspaceStub(this.env, ROLLBACK_JOURNAL_NAME).rpcReadRollbackJournal(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The rollback journal did not answer.')), JOURNAL_WAIT_MS); }),
      ]);
      if (carry !== null) await this.applyCarry(carry);
    } catch (cause) {
      console.error('rollback: could not check for one to finish at the start', cause);
    } finally {
      clearTimeout(timer);
    }
  }

  private async applyCarry(carry: RollbackCarry): Promise<boolean> {
    const finished = finishRollback(this.driver, carry);
    if (finished) {
      // The alarm may have come back from the past too, and `scheduleNextAlarm` leaves a due one alone.
      await this.ctx.storage.deleteAlarm();
      await this.scheduleNextAlarm();
    }
    return finished;
  }

  private isBackgroundEnabled(): boolean {
    return this.env.MAINTENANCE_READ_ONLY !== 'true';
  }

  private async scheduleNextAlarm(options: { backoffMs?: number } = {}): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    if (!this.isBackgroundEnabled()) {
      if (existing !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const parts = this.engine.nextAlarmParts();
    const nextMs = this.engine.computeNextAlarmMs(parts);
    if (nextMs === null) {
      if (existing !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    if (options.backoffMs === undefined && existing !== null && existing <= now) {
      return;
    }
    let target = Math.max(nextMs, now + 1000);
    if (options.backoffMs !== undefined && nextMs <= now) {
      target = now + options.backoffMs;
      // A backoff for stuck duty work must not hold back a reminder that is due sooner.
      if (parts.reminder !== null && parts.reminder > now) {
        target = Math.min(target, Math.max(parts.reminder, now + 1000));
      }
    }
    if (existing === null || Math.abs(existing - target) > 1000) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  /** Loading an export replaces everything, so keep the moment before it as a restore point. */
  private async withImportRestorePoint(name: string, args: unknown, run: () => Promise<unknown>): Promise<unknown> {
    if (name !== 'restore_workspace' || (args as { mode?: unknown } | undefined)?.mode !== 'apply') return run();
    const bookmark = await usableBookmark(this.ctx.storage);
    const result = await run();
    if (bookmark !== null) recordRestorePoint(this.driver, { bookmark, reason: 'import' });
    return result;
  }

  private async serve<T>(fn: () => Promise<T> | T): Promise<WorkspaceRpcEnvelope<T>> {
    return captureRpc(() => {
      if (this.rollingBack) throw rollingBackCommandError();
      return fn();
    });
  }

  // ── Restore points and rollback (see docs/worker/restore-points.md) ─────────

  async rpcRestoreState(): Promise<WorkspaceRpcEnvelope<RestoreState>> {
    return this.serve(() => readRestoreState(this.driver, this.ctx.storage));
  }

  /** Schedules the rollback for the next start and returns what must survive it. Then the Worker calls `rpcRestart`. */
  async rpcPrepareRollback(target: RollbackTarget): Promise<WorkspaceRpcEnvelope<RollbackCarry>> {
    return this.serve(async () => {
      this.rollingBack = true;
      try {
        const carry = await prepareRollback(this.driver, this.ctx.storage, target);
        setTimeout(() => void this.callOffRollback(), ROLLBACK_WAIT_MS);
        return carry;
      } catch (cause) {
        this.rollingBack = false;
        throw cause;
      }
    });
  }

  /** The Worker went away. Aim the next start at this moment instead, then start again to clear the request. */
  private async callOffRollback(): Promise<void> {
    try {
      await this.ctx.storage.onNextSessionRestoreBookmark(await this.ctx.storage.getCurrentBookmark());
    } catch (cause) {
      console.error('rollback: could not call it off, so it goes ahead', cause);
    }
    this.ctx.abort('Restarting after a rollback was called off.');
  }

  /** Never returns: the call fails with the abort. */
  rpcRestart(): void {
    this.ctx.abort('Restarting to roll back.');
  }

  /** False when the database did not go back. */
  async rpcFinishRollback(carry: RollbackCarry): Promise<WorkspaceRpcEnvelope<boolean>> {
    return this.serve(() => this.applyCarry(carry));
  }

  // The journal is another object of this class, because nothing kept in the workspace itself survives its rollback.

  async rpcReadRollbackJournal(): Promise<RollbackCarry | null> {
    return joinCarry([...(await this.ctx.storage.list<string>({ prefix: ROLLBACK_JOURNAL_KEY })).values()]);
  }

  async rpcWriteRollbackJournal(carry: RollbackCarry | null): Promise<void> {
    const chunks = carry === null ? [] : splitCarry(carry);
    this.ctx.storage.transactionSync(() => {
      const { kv } = this.ctx.storage;
      for (const [key] of [...kv.list({ prefix: ROLLBACK_JOURNAL_KEY })]) kv.delete(key);
      chunks.forEach((chunk, i) => kv.put(`${ROLLBACK_JOURNAL_KEY}${String(i).padStart(6, '0')}`, chunk));
    });
  }

  async rpcFoundationTool(name: string, args: unknown, now?: string): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(() => this.engine.callFoundationTool(name, args, now));
  }

  async rpcCommandTool(
    name: string,
    args: unknown,
    readOnly = false,
  ): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(async () => {
      if (readOnly && (name === 'apply_changes' || name === 'restore_workspace')) {
        throw maintenanceReadOnlyCommandError();
      }
      this.engine.consumeAlarmDirty();
      const result = await this.withImportRestorePoint(name, args, () => this.engine.callCommandTool(name, args, { readOnly }));
      const mutated =
        name === 'apply_changes' ||
        (name === 'restore_workspace' && (args as { mode?: unknown } | undefined)?.mode === 'apply');
      if (mutated || (!readOnly && this.engine.consumeAlarmDirty())) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcMcpTool(
    name: string,
    args: Record<string, unknown>,
    readOnly = false,
  ): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(async () => {
      if (readOnly && MUTATING_MCP_TOOLS.has(name)) {
        throw maintenanceReadOnlyCommandError();
      }
      this.engine.consumeAlarmDirty();
      const result = await this.withImportRestorePoint(name, args, () => this.engine.callMcpTool(name, args, { readOnly }));
      if (!readOnly && (MUTATING_MCP_TOOLS.has(name) || this.engine.consumeAlarmDirty())) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcMaterializeDueDuties(at?: string): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(async () => {
      const summary = await this.engine.materializeDueDuties(at as IsoDateTime | undefined);
      if (this.isBackgroundEnabled()) {
        try {
          logReminderDispatch(this.engine.dispatchDueReminders(at === undefined ? undefined : new Date(at)));
        } catch (cause) {
          console.error('WorkspaceDO cron reminder dispatch failed', cause);
        }
        try {
          this.engine.pruneRetention(at === undefined ? undefined : Date.parse(at));
        } catch (cause) {
          console.error('WorkspaceDO cron retention pruning failed', cause);
        }
      }
      await this.scheduleNextAlarm();
      return summary;
    });
  }

  async rpcUpcomingReminders(horizonHours: number): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(() => ({
      generatedAt: new Date().toISOString(),
      items: this.engine.listUpcomingReminders(new Date(), horizonHours),
    }));
  }

  async rpcReminderAction(
    reminderId: string,
    dueAt: string,
    action: 'done' | 'snooze',
  ): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(async () => {
      const result = await this.engine.runReminderAction(reminderId, dueAt, action);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  async rpcOAuth(req: OAuthRpcRequest): Promise<WorkspaceRpcEnvelope<unknown>> {
    return this.serve(() => this.engine.runOAuthOp(req));
  }

  async rpcTakeQuickAddQuota(
    day: string,
    limit: number,
  ): Promise<WorkspaceRpcEnvelope<{ allowed: boolean; used: number }>> {
    return this.serve(() => this.engine.takeQuickAddQuota(day, limit));
  }

  override async alarm(): Promise<void> {
    if (this.rollingBack) return; // The restart sets the alarm again.
    if (!this.isBackgroundEnabled()) {
      await this.scheduleNextAlarm();
      return;
    }
    let failed = false;
    let madeProgress = false;
    try {
      const summary = await this.engine.materializeDueDuties();
      failed = summary.failed > 0;
      madeProgress = summary.duties > 0 || summary.instances > 0;
      if (summary.duties > 0 || summary.failed > 0) {
        console.log(`duties: ${summary.instances} instance(s) for ${summary.duties} duty(ies), ${summary.failed} failed`);
      }
    } catch (cause) {
      failed = true;
      console.error('WorkspaceDO alarm duty materialization failed', cause);
    }
    try {
      if (logReminderDispatch(this.engine.dispatchDueReminders()) > 0) madeProgress = true;
    } catch (cause) {
      failed = true;
      console.error('WorkspaceDO alarm reminder dispatch failed', cause);
    } finally {
      let nextMs: number | null = null;
      try {
        nextMs = this.engine.computeNextAlarmMs();
      } catch (cause) {
        failed = true;
        console.error('WorkspaceDO alarm next-alarm computation failed', cause);
      }
      try {
        if (failed || (!madeProgress && nextMs !== null && nextMs <= Date.now())) {
          await this.scheduleNextAlarm({ backoffMs: ALARM_BACKOFF_MS });
        } else {
          await this.scheduleNextAlarm();
        }
      } catch (cause) {
        // Never leave the DO without an alarm: retry later with a fixed delay.
        console.error('WorkspaceDO alarm re-arm failed; retrying after backoff', cause);
        if (this.isBackgroundEnabled()) {
          try { await this.ctx.storage.setAlarm(Date.now() + ALARM_BACKOFF_MS); } catch (fallback) { console.error('WorkspaceDO fallback alarm failed', fallback); }
        }
      }
    }
  }

  override async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  }
}
