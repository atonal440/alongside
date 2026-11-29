import type { IsoDateTime } from '@shared/parse';
import type { Task } from '@shared/types';
import type { WorkspaceSnapshot } from '@shared/wire/sync';
import type { MaterializeSummary } from '../duties';
import type { Env } from '../index';
import type { WorkspaceBackend } from './backend';
import type { MigrationVerification, RawWorkspaceDump } from './exportRestore';
import type { WorkspaceTableName } from './migrations';
import { unwrapRpcJson } from './rpc';
import type { WorkspaceDO } from './WorkspaceDO';

export const DEFAULT_WORKSPACE_NAME = 'owner:default';
export const DEFAULT_LOCATION_HINT = 'wnam' as const;

export function resolveWorkspaceStub(
  env: Pick<Env, 'WORKSPACES'>,
  workspaceKey = DEFAULT_WORKSPACE_NAME,
): DurableObjectStub<WorkspaceDO> {
  if (!env.WORKSPACES) {
    throw new Error('WORKSPACES Durable Object binding is not configured.');
  }
  const id = env.WORKSPACES.idFromName(workspaceKey);
  return env.WORKSPACES.get(id, { locationHint: DEFAULT_LOCATION_HINT });
}

export class DoWorkspaceBackend implements WorkspaceBackend {
  readonly kind = 'do' as const;

  constructor(readonly stub: DurableObjectStub<WorkspaceDO>) {}

  async callFoundationTool(name: string, args: unknown, now?: string): Promise<unknown> {
    return unwrapRpcJson(await this.stub.rpcFoundationTool(name, JSON.stringify({ args }), now));
  }

  async callCommandTool(
    name: string,
    args: unknown,
    options: { source?: 'mcp' | 'rest'; readOnly?: boolean } = {},
  ): Promise<unknown> {
    return unwrapRpcJson(
      await this.stub.rpcCommandTool(name, JSON.stringify({ args }), options.source ?? 'rest', options.readOnly ?? false),
    );
  }

  async callMcpTool(
    name: string,
    args: Record<string, unknown>,
    options: { readOnly?: boolean } = {},
  ): Promise<unknown> {
    return unwrapRpcJson(await this.stub.rpcMcpTool(name, JSON.stringify({ args }), options.readOnly ?? false));
  }

  async getUiFocusedTasks(): Promise<Task[]> {
    return unwrapRpcJson(await this.stub.rpcUiFocusedTasks());
  }

  async completeUiTask(id: string): Promise<{ completed: Task; next?: Task } | null> {
    return unwrapRpcJson(await this.stub.rpcUiCompleteTask(id));
  }

  async materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary> {
    return unwrapRpcJson(await this.stub.rpcMaterializeDueDuties(at));
  }

  async importRawD1Dump(
    dump: RawWorkspaceDump,
  ): Promise<{ snapshot: WorkspaceSnapshot; tableCounts: Record<WorkspaceTableName, number>; cursor: WorkspaceSnapshot['cursor'] }> {
    return unwrapRpcJson(await this.stub.rpcImportRawD1Dump(JSON.stringify(dump)));
  }

  async getMigrationVerification(): Promise<MigrationVerification> {
    return unwrapRpcJson(await this.stub.rpcGetMigrationVerification());
  }
}
