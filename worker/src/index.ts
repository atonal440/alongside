import { checkClientGate, checkSyncReadGate } from './clientGate';
import { handleCommandRequest } from './commands';
import { CommandError } from './domain/commands';
import { handleInboundEmail } from './emailCapture';
import { handleFoundationRequest } from './foundation';
import { handleMcpRequest } from './mcp';
import { bearerChallenge, checkAccessToken, handleOAuthRequest, isOwnerToken, requiredScopeFor } from './oauth';
import { handleQuickAddInterpret, type QuickAddAi } from './quickAdd';
import { handleReminderRequest, isReminderPath } from './reminders';
import { handleRestorePointRequest, isRestorePointPath } from './restorePoints';
import { handleScheduled } from './scheduled';
import { DoWorkspaceBackend, resolveWorkspaceStub } from './workspace/doBackend';
import { WorkspaceDO } from './workspace/WorkspaceDO';

export { WorkspaceDO };

export interface Env {
  WORKSPACES: DurableObjectNamespace<WorkspaceDO>;
  MAINTENANCE_READ_ONLY?: string;
  AUTH_TOKEN: string;
  /** JSON list of pre-registered OAuth clients (see docs/worker/oauth.md). Optional. */
  OAUTH_CLIENTS?: string;
  /** Workers AI, for quick-add interpretation (src/quickAdd.ts). */
  AI?: QuickAddAi;
  /** Interpretations per UTC day; defaults to 300. */
  QUICK_ADD_DAILY_LIMIT?: string;
  /** The owner's own addresses, separated by commas; email capture is off without it (see docs/worker/email-capture.md). */
  EMAIL_CAPTURE_SENDERS?: string;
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

async function route(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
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

  const backend = new DoWorkspaceBackend(resolveWorkspaceStub(env));
  const oauthStore = backend.oauthStore();

  // OAuth routes bypass auth (they ARE the auth flow)
  const oauthResponse = await handleOAuthRequest(request, url, env, oauthStore);
  if (oauthResponse) return oauthResponse;

  // Auth check
  const authHeader = request.headers.get('Authorization');
  const token = authHeader?.replace('Bearer ', '');
  // AUTH_TOKEN opens everything. Tokens issued through OAuth only open /mcp, and /mcp/admin needs the admin scope.
  const isOwner = await isOwnerToken(env, token);
  let authorized = isOwner;
  let insufficientScope = false;
  if (!authorized && token && url.pathname.startsWith('/mcp')) {
    const check = await checkAccessToken(env, oauthStore, token, requiredScopeFor(url.pathname));
    authorized = check === 'ok';
    insufficientScope = check === 'insufficient_scope';
  }
  if (!authorized) {
    return new Response(JSON.stringify({ error: insufficientScope ? 'insufficient_scope' : 'Unauthorized' }), {
      status: insufficientScope ? 403 : 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': bearerChallenge(url, insufficientScope),
      },
    });
  }

  const readOnly = env.MAINTENANCE_READ_ONLY === 'true';
  let response: Response;

  if (url.pathname === '/api/v2/quick-add/interpret') {
    response = await handleQuickAddInterpret(request, env, backend.quickAddQuota());
  } else if (isReminderPath(url.pathname)) {
    response = (await handleReminderRequest(request, url, env, isOwner))!;
  } else if (isRestorePointPath(url.pathname)) {
    // Ahead of the client gates: rolling back is how to recover from a version the app cannot talk to.
    response = await handleRestorePointRequest(request, url, env, ctx);
  } else if (url.pathname.startsWith('/api/')) {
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
        (await handleFoundationRequest(request, url, backend)) ??
        (await handleCommandRequest(request, url, backend, { readOnly })) ??
        new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
    }
  } else if (url.pathname.startsWith('/mcp')) {
    response = await handleMcpRequest(
      request,
      backend,
      url.pathname.replace(/\/+$/, '') === '/mcp/admin' ? 'admin' : 'default',
      { readOnly },
    );
  } else {
    response = new Response(JSON.stringify({ name: 'alongside', version: '1.0.0' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  response.headers.set('Access-Control-Allow-Origin', '*');
  return response;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      // Most routes answer these themselves. Sign-in and token checks do not, and a rollback closes the workspace to them too.
      if (!(error instanceof CommandError)) throw error;
      return new Response(JSON.stringify({ contractVersion: 2, error: error.detail }), {
        status: error.status,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', ...(error.status === 503 ? { 'Retry-After': '5' } : {}) },
      });
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(handleScheduled(env));
  },

  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await handleInboundEmail(message, env, () => new DoWorkspaceBackend(resolveWorkspaceStub(env)));
  },
};
