import { DurableObject } from 'cloudflare:workers';
import type { IsoDateTime } from '@shared/parse';
import type { Env } from '../index';
import type { RawWorkspaceDump } from './exportRestore';
import { applyWorkspaceMigrations } from './migrations';
import { captureRpcJson } from './rpc';
import { DoSqlDriver } from './sqlDriver';
import { WorkspaceEngine } from './WorkspaceEngine';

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

export class WorkspaceDO extends DurableObject<Env> {
  private readonly driver: DoSqlDriver;
  private readonly engine: WorkspaceEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.driver = new DoSqlDriver(ctx.storage);
    this.engine = new WorkspaceEngine(this.driver);
    ctx.blockConcurrencyWhile(async () => {
      applyWorkspaceMigrations(this.driver);
      await this.scheduleNextAlarm();
    });
  }

  private async scheduleNextAlarm(): Promise<void> {
    const nextMs = this.engine.computeNextAlarmMs();
    const existing = await this.ctx.storage.getAlarm();
    if (nextMs === null) {
      if (existing !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const target = Math.max(nextMs, Date.now() + 1000);
    if (existing === null || Math.abs(existing - target) > 1000) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  async rpcFoundationTool(name: string, argsJson: string, now?: string): Promise<string> {
    return captureRpcJson(() => this.engine.callFoundationTool(name, JSON.parse(argsJson), now));
  }

  async rpcCommandTool(
    name: string,
    argsJson: string,
    source: 'mcp' | 'rest' = 'rest',
    readOnly = false,
  ): Promise<string> {
    return captureRpcJson(async () => {
      const result = await this.engine.callCommandTool(name, JSON.parse(argsJson), { source, readOnly });
      if (
        name === 'apply_changes' ||
        name === 'restore_workspace' ||
        (!readOnly && (name === 'get_workspace_snapshot' || name === 'get_workspace_delta'))
      ) {
        await this.scheduleNextAlarm();
      }
      return result;
    });
  }

  async rpcMcpTool(name: string, argsJson: string, readOnly = false): Promise<string> {
    return captureRpcJson(async () => {
      const result = await this.engine.callMcpTool(name, JSON.parse(argsJson) as Record<string, unknown>, { readOnly });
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

  override async alarm(): Promise<void> {
    try {
      const summary = await this.engine.materializeDueDuties();
      if (summary.duties > 0 || summary.failed > 0) {
        console.log(`duties: ${summary.instances} instance(s) for ${summary.duties} duty(ies), ${summary.failed} failed`);
      }
    } catch (cause) {
      console.error('WorkspaceDO alarm duty materialization failed', cause);
    } finally {
      await this.scheduleNextAlarm();
    }
  }

  override async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  }
}
