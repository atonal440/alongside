import { DurableObject } from 'cloudflare:workers';
import type { IsoDateTime } from '@shared/parse';
import { CommandError } from '../domain/commands';
import type { Env } from '../index';
import { MUTATING_MCP_TOOLS } from '../mcp';
import type { RawWorkspaceDump } from './exportRestore';
import { applyWorkspaceMigrations } from './migrations';
import { captureRpcJson } from './rpc';
import { fetchPushSender, readPushConfig } from './pushDelivery';
import type { ReminderDispatchSummary } from './reminderDispatcher';
import { DoSqlDriver } from './sqlDriver';
import { WorkspaceEngine } from './WorkspaceEngine';

const ALARM_BACKOFF_MS = 5 * 60 * 1000;

const ALARM_REFRESH_MCP_TOOLS = new Set([
  'apply_changes',
  'restore_workspace',
  'add_task',
  'complete_task',
  'defer_task',
  'update_task',
  'focus_task',
  'find',
  'show_tasks',
  'get_workspace_snapshot',
  'get_workspace_delta',
]);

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
  if (total > 0) {
    console.log(`reminders: ${fired.notify} notify, ${fired.inbox_only} inbox only, ${fired.skipped} skipped, ${fired.missed} missed`);
  }
  return total;
}

export class WorkspaceDO extends DurableObject<Env> {
  private readonly driver: DoSqlDriver;
  private readonly engine: WorkspaceEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.driver = new DoSqlDriver(ctx.storage);
    this.engine = new WorkspaceEngine(this.driver, {
      webPushConfigured: readPushConfig(env) !== null,
      // Background delivery runs only on the active DO backend outside maintenance (see alarm()).
      maintenance: !(env.STORAGE_BACKEND === 'do' && env.MAINTENANCE_READ_ONLY !== 'true'),
    });
    ctx.blockConcurrencyWhile(async () => {
      applyWorkspaceMigrations(this.driver);
      await this.scheduleNextAlarm();
    });
  }

  private isActiveDoBackend(): boolean {
    return this.env.STORAGE_BACKEND === 'do' && this.env.MAINTENANCE_READ_ONLY !== 'true';
  }

  private async scheduleNextAlarm(options: { backoffMs?: number } = {}): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    if (!this.isActiveDoBackend()) {
      if (existing !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const parts = this.engine.nextAlarmParts();
    const nextMs = this.engine.computeNextAlarmMs();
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
      // A backoff for stuck work must not hold back a reminder or a push retry that is due sooner.
      for (const sooner of [parts.reminder, parts.push]) {
        if (sooner !== null && sooner > now) target = Math.min(target, Math.max(sooner, now + 1000));
      }
    }
    if (existing === null || Math.abs(existing - target) > 1000) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  async rpcFoundationTool(name: string, argsJson: string, now?: string): Promise<string> {
    return captureRpcJson(() => {
      const { args } = JSON.parse(argsJson) as { args?: unknown };
      return this.engine.callFoundationTool(name, args, now);
    });
  }

  async rpcCommandTool(
    name: string,
    argsJson: string,
    source: 'mcp' | 'rest' = 'rest',
    readOnly = false,
  ): Promise<string> {
    return captureRpcJson(async () => {
      const { args } = JSON.parse(argsJson) as { args?: unknown };
      if (readOnly && (name === 'apply_changes' || name === 'restore_workspace')) {
        throw maintenanceReadOnlyCommandError();
      }
      const result = await this.engine.callCommandTool(name, args, { source, readOnly });
      if (
        name === 'apply_changes' ||
        (name === 'restore_workspace' && (args as { mode?: unknown } | undefined)?.mode === 'apply') ||
        (!readOnly && (name === 'get_workspace_snapshot' || name === 'get_workspace_delta'))
      ) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcMcpTool(name: string, argsJson: string, readOnly = false): Promise<string> {
    return captureRpcJson(async () => {
      const { args } = JSON.parse(argsJson) as { args?: Record<string, unknown> };
      if (readOnly && MUTATING_MCP_TOOLS.has(name)) {
        throw maintenanceReadOnlyCommandError();
      }
      const result = await this.engine.callMcpTool(name, (args ?? {}) as Record<string, unknown>, { readOnly });
      if (!readOnly && ALARM_REFRESH_MCP_TOOLS.has(name)) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcUiFocusedTasks(): Promise<string> {
    return captureRpcJson(() => this.engine.getUiFocusedTasks());
  }

  async rpcUiCompleteTask(id: string): Promise<string> {
    return captureRpcJson(async () => {
      const result = await this.engine.completeUiTask(id);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  async rpcMaterializeDueDuties(at?: string): Promise<string> {
    return captureRpcJson(async () => {
      const summary = await this.engine.materializeDueDuties(at as IsoDateTime | undefined);
      // The cron backstop runs through here too, so it also catches reminder firings an alarm
      // missed. A dispatch failure is logged on its own and does not fail the duty run.
      if (this.isActiveDoBackend()) {
        try {
          logReminderDispatch(this.engine.dispatchDueReminders(at === undefined ? undefined : new Date(at)));
        } catch (cause) {
          console.error('WorkspaceDO cron reminder dispatch failed', cause);
        }
        try {
          await this.deliverPushes();
        } catch (cause) {
          console.error('WorkspaceDO cron push delivery failed', cause);
        }
      }
      await this.scheduleNextAlarm();
      return summary;
    });
  }

  async rpcImportRawD1Dump(dumpJson: string): Promise<string> {
    return captureRpcJson(async () => {
      const result = this.engine.importRawD1Dump(JSON.parse(dumpJson) as RawWorkspaceDump);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  async rpcGetMigrationVerification(): Promise<string> {
    return captureRpcJson(() => this.engine.getMigrationVerification());
  }

  /** Send the push deliveries that are due; returns how many it settled. */
  private async deliverPushes(): Promise<number> {
    const summary = await this.engine.deliverDuePushes(readPushConfig(this.env), fetchPushSender);
    const settled = summary.sent + summary.gone + summary.failed + summary.expired + summary.skipped;
    if (settled + summary.retrying > 0) {
      console.log(`push: ${summary.sent} sent, ${summary.retrying} retrying, ${summary.gone} gone, ${summary.failed} failed, ${summary.expired} expired, ${summary.skipped} skipped`);
    }
    return settled;
  }

  async rpcPushSubscribe(inputJson: string): Promise<string> {
    return captureRpcJson(() => {
      const input = JSON.parse(inputJson) as Parameters<WorkspaceEngine['upsertPushSubscription']>[0];
      const row = this.engine.upsertPushSubscription(input);
      return { id: row.id, label: row.label, created_at: row.created_at };
    });
  }

  async rpcPushUnsubscribe(endpoint: string): Promise<string> {
    return captureRpcJson(() => ({ removed: this.engine.disablePushSubscription(endpoint, 'unsubscribed') }));
  }

  async rpcPushSubscriptions(): Promise<string> {
    return captureRpcJson(() => ({
      subscriptions: this.engine.listPushSubscriptions().map(({ endpoint, p256dh: _p, auth: _a, ...rest }) => ({ ...rest, endpoint_host: new URL(endpoint).host })),
    }));
  }

  async rpcPushStatus(endpoint: string): Promise<string> {
    return captureRpcJson(() => {
      const row = this.engine.listPushSubscriptions().find(subscription => subscription.endpoint === endpoint);
      return { enrolled: row !== undefined && row.disabled_at === null, disabled_reason: row?.disabled_reason ?? null };
    });
  }

  async rpcPushTest(endpoint: string): Promise<string> {
    return captureRpcJson(async () => {
      const config = readPushConfig(this.env);
      if (config === null) return { result: 'failed', status: null, error: 'Push is not configured on the server.' };
      return this.engine.sendTestPush(config, fetchPushSender, endpoint);
    });
  }

  async rpcUpcomingReminders(horizonHours: number): Promise<string> {
    return captureRpcJson(() => ({ generatedAt: new Date().toISOString(), items: this.engine.listUpcomingReminders(new Date(), horizonHours) }));
  }

  async rpcReminderAction(reminderId: string, dueAt: string, action: 'done' | 'snooze'): Promise<string> {
    return captureRpcJson(async () => {
      const result = await this.engine.runReminderAction(reminderId, dueAt, action);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  async rpcPushAction(firingId: number, action: 'done' | 'snooze'): Promise<string> {
    return captureRpcJson(async () => {
      const result = await this.engine.runPushAction(firingId, action);
      await this.scheduleNextAlarm();
      return result;
    });
  }

  override async alarm(): Promise<void> {
    if (!this.isActiveDoBackend()) {
      await this.scheduleNextAlarm();
      return;
    }
    let failed = false;
    let madeProgress = false;
    try {
      const summary = await this.engine.materializeDueDuties();
      failed = summary.failed > 0;
      madeProgress = summary.duties > 0 || summary.instances > 0 || summary.adopted > 0;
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
    }
    try {
      if (await this.deliverPushes() > 0) madeProgress = true;
    } catch (cause) {
      failed = true;
      console.error('WorkspaceDO alarm push delivery failed', cause);
    } finally {
      const nextMs = this.engine.computeNextAlarmMs();
      if (failed || (!madeProgress && nextMs !== null && nextMs <= Date.now())) {
        await this.scheduleNextAlarm({ backoffMs: ALARM_BACKOFF_MS });
      } else {
        await this.scheduleNextAlarm();
      }
    }
  }

  override async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  }
}
