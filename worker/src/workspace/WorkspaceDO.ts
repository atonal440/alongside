import { DurableObject } from 'cloudflare:workers';
import type { IsoDateTime } from '@shared/parse';
import { CalendarService, type CalendarOp } from '../calendar/service';
import { CommandError } from '../domain/commands';
import type { Env } from '../index';
import { MUTATING_MCP_TOOLS } from '../mcp';
import { applyWorkspaceMigrations } from './migrations';
import type { OAuthRpcRequest } from './oauthStore';
import type { ReminderDispatchSummary } from './reminderDispatcher';
import { captureRpc, type WorkspaceRpcEnvelope } from './rpc';
import { DoSqlDriver } from './sqlDriver';
import { WorkspaceEngine } from './WorkspaceEngine';

const ALARM_BACKOFF_MS = 5 * 60 * 1000;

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
  private readonly calendar: CalendarService;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.driver = new DoSqlDriver(ctx.storage);
    this.engine = new WorkspaceEngine(this.driver, {
      maintenance: env.MAINTENANCE_READ_ONLY === 'true',
    });
    this.calendar = new CalendarService(this.driver, env);
    void ctx.blockConcurrencyWhile(async () => {
      applyWorkspaceMigrations(this.driver);
      await this.scheduleNextAlarm();
    });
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

  async rpcFoundationTool(name: string, args: unknown, now?: string): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(() => this.engine.callFoundationTool(name, args, now));
  }

  async rpcCommandTool(
    name: string,
    args: unknown,
    readOnly = false,
  ): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(async () => {
      if (readOnly && (name === 'apply_changes' || name === 'restore_workspace')) {
        throw maintenanceReadOnlyCommandError();
      }
      this.engine.consumeAlarmDirty();
      const result = await this.engine.callCommandTool(name, args, { readOnly });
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
    return captureRpc(async () => {
      if (readOnly && MUTATING_MCP_TOOLS.has(name)) {
        throw maintenanceReadOnlyCommandError();
      }
      this.engine.consumeAlarmDirty();
      const result = await this.engine.callMcpTool(name, args, { readOnly });
      if (!readOnly && (MUTATING_MCP_TOOLS.has(name) || this.engine.consumeAlarmDirty())) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcMaterializeDueDuties(at?: string): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(async () => {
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
    return captureRpc(() => ({
      generatedAt: new Date().toISOString(),
      items: this.engine.listUpcomingReminders(new Date(), horizonHours),
    }));
  }

  async rpcReminderAction(
    reminderId: string,
    dueAt: string,
    action: 'done' | 'snooze',
  ): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(async () => {
      const result = await this.engine.runReminderAction(reminderId, dueAt, action);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  async rpcOAuth(req: OAuthRpcRequest): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(() => this.engine.runOAuthOp(req));
  }

  async rpcTakeQuickAddQuota(
    day: string,
    limit: number,
  ): Promise<WorkspaceRpcEnvelope<{ allowed: boolean; used: number }>> {
    return captureRpc(() => this.engine.takeQuickAddQuota(day, limit));
  }

  /** The Google sign-in and requests stay in here, so its tokens never leave the workspace. */
  async rpcCalendar(op: CalendarOp): Promise<WorkspaceRpcEnvelope<unknown>> {
    return captureRpc(() => this.calendar.run(op));
  }

  override async alarm(): Promise<void> {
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
