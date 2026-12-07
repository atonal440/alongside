import { DB } from './db';
import { handleApiRequest } from './api';
import { checkClientGate, checkSyncReadGate } from './clientGate';
import { handleMcpRequest } from './mcp';
import { handleUiRequest } from './ui';
import { verifySignature } from './sign';
import { bearerChallenge, checkAccessToken, handleOAuthRequest, isOwnerToken, requiredScopeFor } from './oauth';
import { getHarnessHtml } from './dev-harness';
import { getAppHtml } from './app-ui';
import { handleScheduled } from './scheduled';
import { resolveStorageBackend, type WorkspaceBackend } from './workspace/backend';
import { D1WorkspaceBackend } from './workspace/d1Backend';
import { DoWorkspaceBackend, resolveWorkspaceStub } from './workspace/doBackend';
import { handleMigrateD1ToDo } from './workspace/migrateD1ToDo';
import { WorkspaceDO } from './workspace/WorkspaceDO';
import { handlePushActionRequest, handlePushRequest, isPushPath } from './push';
import { handleQuickAddInterpret, QuickAddQuotaDO, type QuickAddAi } from './quickAdd';

export { WorkspaceDO, QuickAddQuotaDO };

export interface Env {
  DB: D1Database;
  WORKSPACES?: DurableObjectNamespace<WorkspaceDO>;
  STORAGE_BACKEND?: 'd1' | 'do';
  MAINTENANCE_READ_ONLY?: string;
  AUTH_TOKEN: string;
  /** JSON list of pre-registered OAuth clients (see docs/worker/oauth.md). Optional. */
  OAUTH_CLIENTS?: string;
  /** Workers AI, for quick-add interpretation (src/quickAdd.ts). */
  AI?: QuickAddAi;
  QUICK_ADD_QUOTA?: DurableObjectNamespace<QuickAddQuotaDO>;
  /** Interpretations per UTC day; defaults to 300. */
  QUICK_ADD_DAILY_LIMIT?: string;
  /** Web Push VAPID private key, a P-256 JWK as JSON (secret; `npm run push:keys`). */
  VAPID_PRIVATE_KEY?: string;
  /** Web Push contact, `mailto:` or `https:` (`npm run push:keys`). */
  VAPID_SUBJECT?: string;
}

function maintenanceReadOnlyResponse(): Response {
  return new Response(
    JSON.stringify({
      contractVersion: 2,
      error: {
        code: 'maintenance_read_only',
        path: [],
        message: 'Workspace is temporarily read-only for storage maintenance. Retry shortly.',
        retryable: true,
        recoveryHint: 'Wait a few seconds and retry the request.',
      },
    }),
    {
      status: 503,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': '5',
      },
    },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS headers for PWA
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Alongside-Client',
        },
      });
    }

    // OAuth routes bypass auth (they ARE the auth flow)
    const oauthResponse = await handleOAuthRequest(request, url, env);
    if (oauthResponse) return oauthResponse;

    // Notification buttons post from the service worker with a per-notification token, not a bearer token.
    const pushAction = await handlePushActionRequest(request, url, env);
    if (pushAction) {
      pushAction.headers.set('Access-Control-Allow-Origin', '*');
      return pushAction;
    }

    // Dev harness for testing MCP App widget locally
    if (url.pathname === '/dev/app') {
      return new Response(getHarnessHtml(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/dev/app-html') {
      return new Response(getAppHtml(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // Auth check
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.replace('Bearer ', '');
    // AUTH_TOKEN opens everything. Tokens issued through OAuth only open /mcp, and /mcp/admin needs the admin scope.
    const isOwner = await isOwnerToken(env, token);
    let authorized = isOwner;
    let insufficientScope = false;
    if (!authorized && token && url.pathname.startsWith('/mcp')) {
      const check = await checkAccessToken(env, token, requiredScopeFor(url.pathname));
      authorized = check === 'ok';
      insufficientScope = check === 'insufficient_scope';
    }
    if (!authorized) {
      if (url.pathname.startsWith('/ui')) {
        // UI routes use signature-based auth
        const valid = await verifySignature(url.pathname, url.searchParams, env.AUTH_TOKEN);
        if (!valid) {
          return new Response(JSON.stringify({ error: 'Invalid or missing signature' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      } else {
        return new Response(JSON.stringify({ error: insufficientScope ? 'insufficient_scope' : 'Unauthorized' }), {
          status: insufficientScope ? 403 : 401,
          headers: {
            'Content-Type': 'application/json',
            'WWW-Authenticate': bearerChallenge(url, insufficientScope),
          },
        });
      }
    }

    const readOnly = env.MAINTENANCE_READ_ONLY === 'true';

    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
    };

    let response: Response;

    if (url.pathname === '/api/admin/migrate-d1-to-do') {
      if (!isOwner) {
        response = new Response(JSON.stringify({ error: 'Owner token required' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleMigrateD1ToDo(request, env);
      }
    } else if (url.pathname === '/api/v2/quick-add/interpret') {
      response = await handleQuickAddInterpret(request, env);
    } else if (isPushPath(url.pathname)) {
      response = (await handlePushRequest(request, url, env, isOwner))!;
    } else {
      const storageBackend = resolveStorageBackend(env);
      const backend: WorkspaceBackend =
        storageBackend === 'do'
          ? new DoWorkspaceBackend(resolveWorkspaceStub(env))
          : new D1WorkspaceBackend(new DB(env.DB));

      if (url.pathname.startsWith('/api/')) {
        if (
          readOnly &&
          request.method === 'POST' &&
          (url.pathname === '/api/v2/changes' || url.pathname === '/api/v2/restore')
        ) {
          response = maintenanceReadOnlyResponse();
        } else {
          response =
            checkClientGate(request) ??
            checkSyncReadGate(request, url) ??
            (await handleApiRequest(request, url, backend, { readOnly }));
        }
      } else if (url.pathname.startsWith('/mcp')) {
        response = await handleMcpRequest(
          request,
          backend,
          env,
          url.pathname.replace(/\/+$/, '') === '/mcp/admin' ? 'admin' : 'default',
          { readOnly },
        );
      } else if (url.pathname.startsWith('/ui')) {
        if (readOnly && request.method === 'POST' && url.pathname.startsWith('/ui/complete/')) {
          response = maintenanceReadOnlyResponse();
        } else {
          response = await handleUiRequest(request, url, backend);
        }
      } else {
        response = new Response(JSON.stringify({ name: 'alongside', version: '1.0.0' }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // Add CORS headers to all responses
    for (const [key, value] of Object.entries(corsHeaders)) {
      response.headers.set(key, value);
    }

    return response;
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(handleScheduled(env));
  },
};
