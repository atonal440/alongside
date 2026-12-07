import * as v from 'valibot';
import type { Env } from './index';
import { CommandError } from './domain/commands';
import { resolveStorageBackend } from './workspace/backend';
import { resolveWorkspaceStub } from './workspace/doBackend';
import { readPushConfig, verifyPushActionToken } from './workspace/pushDelivery';
import { unwrapRpcJson } from './workspace/rpc';

/**
 * Web Push routes (docs/worker/reminders.md, stage 3). Enrollment, the test button and the
 * subscription list need the owner token. `/api/v2/push/actions` is what a notification's Done
 * and Snooze buttons call from the service worker, which has no bearer token: it is allowed by
 * the per-firing token the push carried instead.
 */

const PUSH_PREFIX = '/api/v2/push/';
const REMINDER_DELIVERY_PATHS = new Set(['/api/v2/reminders/upcoming', '/api/v2/reminders/actions']);
export const PUSH_ACTIONS_PATH = '/api/v2/push/actions';

const Base64UrlSchema = (max: number) => v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]+=*$/), v.maxLength(max));
const EndpointSchema = v.pipe(v.string(), v.url(), v.startsWith('https://'), v.maxLength(2048));

const SubscribeSchema = v.strictObject({
  subscription: v.object({
    endpoint: EndpointSchema,
    keys: v.object({ p256dh: Base64UrlSchema(200), auth: Base64UrlSchema(100) }),
  }),
  label: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(80))), null),
});
const EndpointBodySchema = v.strictObject({ endpoint: EndpointSchema });
const MinuteInstantSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/));
const ReminderActionSchema = v.strictObject({
  reminderId: v.pipe(v.string(), v.regex(/^r_[0-9A-Za-z_-]{5,64}$/)),
  dueAt: MinuteInstantSchema,
  action: v.picklist(['done', 'snooze']),
});
const ActionSchema = v.strictObject({
  firingId: v.pipe(v.number(), v.integer(), v.minValue(1)),
  action: v.picklist(['done', 'snooze']),
  token: Base64UrlSchema(100),
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function error(code: string, message: string, status: number): Response {
  return json({ contractVersion: 2, error: { code, path: [], message, retryable: false } }, status);
}

async function readBody<T extends v.GenericSchema>(request: Request, schema: T): Promise<v.InferOutput<T> | Response> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return error('invalid_input', 'The body must be JSON.', 400);
  }
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) return error('invalid_input', parsed.issues.map(issue => issue.message).join('; '), 400);
  return parsed.output;
}

export function isPushPath(pathname: string): boolean {
  return pathname.startsWith(PUSH_PREFIX) || REMINDER_DELIVERY_PATHS.has(pathname);
}

/** The notification action route, before the bearer check. Null for any other path. */
export async function handlePushActionRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (url.pathname !== PUSH_ACTIONS_PATH) return null;
  if (request.method !== 'POST') return error('method_not_allowed', 'Use POST.', 405);
  if (env.MAINTENANCE_READ_ONLY === 'true') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503);
  const config = readPushConfig(env);
  if (config === null || resolveStorageBackend(env) !== 'do') return error('unsupported', 'Push is not configured on this server.', 501);
  const body = await readBody(request, ActionSchema);
  if (body instanceof Response) return body;
  if (!(await verifyPushActionToken(config, body.firingId, body.token))) return error('forbidden', 'The action token does not match this notification.', 403);
  try {
    return json(unwrapRpcJson(await resolveWorkspaceStub(env).rpcPushAction(body.firingId, body.action)));
  } catch (cause) {
    if (cause instanceof CommandError) return json({ contractVersion: 2, error: cause.detail }, cause.status);
    throw cause;
  }
}

/** Owner routes: config, subscriptions, test. Null for any other path. */
export async function handlePushRequest(request: Request, url: URL, env: Env, isOwner: boolean): Promise<Response | null> {
  if (!isPushPath(url.pathname)) return null;
  if (!isOwner) return error('forbidden', 'Owner token required.', 403);
  if (REMINDER_DELIVERY_PATHS.has(url.pathname)) return handleReminderDeliveryRequest(request, url, env);
  const config = readPushConfig(env);
  const route = `${request.method} ${url.pathname.slice(PUSH_PREFIX.length)}`;
  if (route === 'GET config') {
    return json({ enabled: config !== null && resolveStorageBackend(env) === 'do', publicKey: config?.publicKey ?? null });
  }
  if (resolveStorageBackend(env) !== 'do') return error('unsupported', 'Push needs the Durable Object backend.', 501);
  if (env.MAINTENANCE_READ_ONLY === 'true' && request.method !== 'GET') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503);
  const stub = resolveWorkspaceStub(env);
  switch (route) {
    case 'GET subscriptions':
      return json(unwrapRpcJson(await stub.rpcPushSubscriptions()));
    case 'POST subscriptions': {
      if (config === null) return error('unsupported', 'Push is not configured on this server.', 501);
      const body = await readBody(request, SubscribeSchema);
      if (body instanceof Response) return body;
      const input = { endpoint: body.subscription.endpoint, p256dh: body.subscription.keys.p256dh, auth: body.subscription.keys.auth, label: body.label, apiBase: url.origin };
      return json(unwrapRpcJson(await stub.rpcPushSubscribe(JSON.stringify(input))));
    }
    case 'DELETE subscriptions': {
      const body = await readBody(request, EndpointBodySchema);
      if (body instanceof Response) return body;
      return json(unwrapRpcJson(await stub.rpcPushUnsubscribe(body.endpoint)));
    }
    case 'POST status': {
      const body = await readBody(request, EndpointBodySchema);
      if (body instanceof Response) return body;
      return json(unwrapRpcJson(await stub.rpcPushStatus(body.endpoint)));
    }
    case 'POST test': {
      const body = await readBody(request, EndpointBodySchema);
      if (body instanceof Response) return body;
      return json(unwrapRpcJson(await stub.rpcPushTest(body.endpoint)));
    }
    default:
      return error('not_found', 'No such push route.', 404);
  }
}

/**
 * The Android app's own alarms (stage 4): the upcoming firings it should set alarms for, and the
 * Done and Snooze buttons on the notifications it posts. Owner token.
 */
async function handleReminderDeliveryRequest(request: Request, url: URL, env: Env): Promise<Response> {
  if (resolveStorageBackend(env) !== 'do') return error('unsupported', 'Reminders need the Durable Object backend.', 501);
  const stub = resolveWorkspaceStub(env);
  if (url.pathname === '/api/v2/reminders/upcoming') {
    if (request.method !== 'GET') return error('method_not_allowed', 'Use GET.', 405);
    const hours = Number(url.searchParams.get('hours') ?? '168');
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 31) return error('invalid_input', 'hours must be a whole number from 1 to 744.', 400);
    return json(unwrapRpcJson(await stub.rpcUpcomingReminders(hours)));
  }
  if (request.method !== 'POST') return error('method_not_allowed', 'Use POST.', 405);
  if (env.MAINTENANCE_READ_ONLY === 'true') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503);
  const body = await readBody(request, ReminderActionSchema);
  if (body instanceof Response) return body;
  try {
    return json(unwrapRpcJson(await stub.rpcReminderAction(body.reminderId, body.dueAt, body.action)));
  } catch (cause) {
    if (cause instanceof CommandError) return json({ contractVersion: 2, error: cause.detail }, cause.status);
    throw cause;
  }
}
