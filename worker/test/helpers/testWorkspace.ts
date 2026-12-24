import type { DatabaseSync } from 'node:sqlite';
import type { IsoDateTime } from '@shared/parse';
import type { Fetcher } from '../../src/calendar/google';
import { CalendarService, type CalendarOp } from '../../src/calendar/service';
import type { Env } from '../../src/index';
import type { QuickAddQuota } from '../../src/quickAdd';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { createSqlOAuthStore, type OAuthRpcRequest, type OAuthStore } from '../../src/workspace/oauthStore';
import { captureRpc } from '../../src/workspace/rpc';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import type { WorkspaceDO } from '../../src/workspace/WorkspaceDO';
import { NodeSqlDriver } from './nodeSqlDriver';

export interface TestWorkspace {
  sql: DatabaseSync;
  driver: NodeSqlDriver;
  engine: WorkspaceEngine;
  oauth: OAuthStore;
  quickAddQuota: QuickAddQuota;
  env: Env;
  close(): void;
}

/**
 * Creates an in-memory SQLite workspace running the real `WorkspaceEngine` and
 * migrations, plus a mock `Env` whose `WORKSPACES` binding routes RPC calls
 * straight to this engine (so `worker.fetch` can be tested in Node).
 */
export function createTestWorkspace(options: { maintenance?: boolean; authToken?: string; extraEnv?: Partial<Env>; google?: Fetcher; now?: () => number } = {}): TestWorkspace {
  const driver = new NodeSqlDriver();
  applyWorkspaceMigrations(driver);
  const engine = new WorkspaceEngine(driver, { maintenance: options.maintenance });
  const oauth = createSqlOAuthStore(driver);
  const quickAddQuota: QuickAddQuota = {
    take: async (day, limit) => engine.takeQuickAddQuota(day, limit),
  };

  // The caller's own object, so a test can change it later, as a deploy would.
  const calendarEnv = options.extraEnv ?? {};
  if (options.maintenance) calendarEnv.MAINTENANCE_READ_ONLY = 'true';
  const calendar = new CalendarService(driver, calendarEnv, options.google ?? (() => Promise.reject(new Error('No Google in this test.'))), options.now);

  const stub = {
    rpcFoundationTool: (name: string, args: unknown, now?: string) =>
      captureRpc(() => engine.callFoundationTool(name, args, now)),
    rpcCommandTool: (name: string, args: unknown, readOnly = false) =>
      captureRpc(() => engine.callCommandTool(name, args, { readOnly })),
    rpcMcpTool: (name: string, args: Record<string, unknown>, readOnly = false) =>
      captureRpc(() => engine.callMcpTool(name, args, { readOnly })),
    rpcMaterializeDueDuties: (at?: string) =>
      captureRpc(() => engine.materializeDueDuties(at as IsoDateTime | undefined)),
    rpcUpcomingReminders: (horizonHours: number) =>
      captureRpc(() => ({
        generatedAt: new Date().toISOString(),
        items: engine.listUpcomingReminders(new Date(), horizonHours),
      })),
    rpcReminderAction: (reminderId: string, dueAt: string, action: 'done' | 'snooze') =>
      captureRpc(() => engine.runReminderAction(reminderId, dueAt, action)),
    rpcOAuth: (req: OAuthRpcRequest) =>
      captureRpc(() => engine.runOAuthOp(req)),
    rpcCalendar: (op: CalendarOp) =>
      captureRpc(() => calendar.run(op)),
    rpcTakeQuickAddQuota: (day: string, limit: number) =>
      captureRpc(() => engine.takeQuickAddQuota(day, limit)),
  } as unknown as DurableObjectStub<WorkspaceDO>;

  const workspaces = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: () => stub,
  } as unknown as DurableObjectNamespace<WorkspaceDO>;

  const env: Env = {
    WORKSPACES: workspaces,
    AUTH_TOKEN: options.authToken ?? 'owner-token',
    ...(options.maintenance ? { MAINTENANCE_READ_ONLY: 'true' } : {}),
    ...options.extraEnv,
  };

  return {
    sql: driver.db,
    driver,
    engine,
    oauth,
    quickAddQuota,
    env,
    close: () => driver.db.close(),
  };
}
