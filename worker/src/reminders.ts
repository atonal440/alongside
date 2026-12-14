import * as v from 'valibot';
import { CommandError } from './domain/commands';
import type { Env } from './index';
import { resolveWorkspaceStub } from './workspace/doBackend';
import { unwrapRpc } from './workspace/rpc';

/**
 * Android native reminder alarm endpoints: upcoming firings to schedule alarms for, and
 * Done/Snooze notification actions. Both require the owner token.
 */

const REMINDER_PATHS = new Set(['/api/v2/reminders/upcoming', '/api/v2/reminders/actions']);

const MinuteInstantSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/));
const ReminderActionSchema = v.strictObject({
  reminderId: v.pipe(v.string(), v.regex(/^r_[0-9A-Za-z_-]{5,64}$/)),
  dueAt: MinuteInstantSchema,
  action: v.picklist(['done', 'snooze']),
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

export function isReminderPath(pathname: string): boolean {
  return REMINDER_PATHS.has(pathname);
}

export async function handleReminderRequest(
  request: Request,
  url: URL,
  env: Env,
  isOwner: boolean,
): Promise<Response | null> {
  if (!isReminderPath(url.pathname)) return null;
  if (!isOwner) return error('forbidden', 'Owner token required.', 403);
  const stub = resolveWorkspaceStub(env);
  if (url.pathname === '/api/v2/reminders/upcoming') {
    if (request.method !== 'GET') return error('method_not_allowed', 'Use GET.', 405);
    const hours = Number(url.searchParams.get('hours') ?? '168');
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 31) {
      return error('invalid_input', 'hours must be a whole number from 1 to 744.', 400);
    }
    return json(unwrapRpc(await stub.rpcUpcomingReminders(hours)));
  }
  if (request.method !== 'POST') return error('method_not_allowed', 'Use POST.', 405);
  if (env.MAINTENANCE_READ_ONLY === 'true') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503);
  const body = await readBody(request, ReminderActionSchema);
  if (body instanceof Response) return body;
  try {
    return json(unwrapRpc(await stub.rpcReminderAction(body.reminderId, body.dueAt, body.action)));
  } catch (cause) {
    if (cause instanceof CommandError) return json({ contractVersion: 2, error: cause.detail }, cause.status);
    throw cause;
  }
}
