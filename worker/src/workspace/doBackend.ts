import type { IsoDateTime } from '@shared/parse';
import type { Env } from '../index';
import type { QuickAddQuota } from '../quickAdd';
import type { MaterializeSummary } from './dutyScheduler';
import type {
  OAuthAccessCheckRow,
  OAuthClientRow,
  OAuthCodeRow,
  OAuthRefreshRow,
  OAuthStore,
} from './oauthStore';
import { unwrapRpc } from './rpc';
import type { WorkspaceDO } from './WorkspaceDO';

export const DEFAULT_WORKSPACE_NAME = 'owner:default';
/** The object that remembers a rollback while the workspace restarts. */
export const ROLLBACK_JOURNAL_NAME = 'owner:default:rollback';
export const DEFAULT_LOCATION_HINT = 'wnam' as const;

export interface WorkspaceClient {
  callFoundationTool(name: string, args: unknown, now?: string): Promise<unknown>;
  callCommandTool(name: string, args: unknown, options?: { readOnly?: boolean }): Promise<unknown>;
  callMcpTool(name: string, args: Record<string, unknown>, options?: { readOnly?: boolean }): Promise<unknown>;
  materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary>;
}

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

export class DoWorkspaceBackend implements WorkspaceClient {
  constructor(readonly stub: DurableObjectStub<WorkspaceDO>) {}

  async callFoundationTool(name: string, args: unknown, now?: string): Promise<unknown> {
    return unwrapRpc(await this.stub.rpcFoundationTool(name, args, now));
  }

  async callCommandTool(
    name: string,
    args: unknown,
    options: { readOnly?: boolean } = {},
  ): Promise<unknown> {
    return unwrapRpc(await this.stub.rpcCommandTool(name, args, options.readOnly ?? false));
  }

  async callMcpTool(
    name: string,
    args: Record<string, unknown>,
    options: { readOnly?: boolean } = {},
  ): Promise<unknown> {
    return unwrapRpc(await this.stub.rpcMcpTool(name, args, options.readOnly ?? false));
  }

  async materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary> {
    return unwrapRpc(await this.stub.rpcMaterializeDueDuties(at)) as MaterializeSummary;
  }

  oauthStore(): OAuthStore {
    const call = async <T>(req: Parameters<WorkspaceDO['rpcOAuth']>[0]): Promise<T> =>
      unwrapRpc(await this.stub.rpcOAuth(req)) as T;
    return {
      getClient: clientId => call<OAuthClientRow | null>({ op: 'getClient', clientId }),
      registerClient: input => call<boolean>({ op: 'registerClient', input }),
      insertCode: async input => { await call({ op: 'insertCode', input }); },
      consumeCode: code => call<OAuthCodeRow | null>({ op: 'consumeCode', code }),
      issueTokens: input => call<boolean>({ op: 'issueTokens', input }),
      getRefreshToken: tokenHash => call<OAuthRefreshRow | null>({ op: 'getRefreshToken', tokenHash }),
      revokeFamily: async familyId => { await call({ op: 'revokeFamily', familyId }); },
      revokeToken: async (tokenHash, clientId) => { await call({ op: 'revokeToken', tokenHash, clientId }); },
      checkAccessToken: (tokenHash, now) => call<OAuthAccessCheckRow | null>({ op: 'checkAccessToken', tokenHash, now }),
      purgeExpired: async (now, usedRefreshRetentionMs) => { await call({ op: 'purgeExpired', now, usedRefreshRetentionMs }); },
    };
  }

  quickAddQuota(): QuickAddQuota {
    return {
      take: async (day, limit) => unwrapRpc(await this.stub.rpcTakeQuickAddQuota(day, limit)),
    };
  }
}
