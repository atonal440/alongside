import * as v from 'valibot';
import type { Env } from '../index';
import { resolveWorkspaceStub } from '../workspace/doBackend';
import { unwrapRpc } from '../workspace/rpc';
import type { CalendarOp, CallbackResult } from './service';

/**
 * Google Calendar over HTTP: the copied events and the connection's settings for both apps (owner token only, like all
 * of /api), and the page Google sends the browser back to.
 */

const CALLBACK_PATH = '/google/callback';
const PATHS = ['/api/v2/calendar', '/api/v2/calendar/connect', '/api/v2/calendar/settings', '/api/v2/calendar/disconnect'];
export const isCalendarPath = (pathname: string): boolean => PATHS.includes(pathname);

const redirectUriOf = (url: URL) => `${url.origin}${CALLBACK_PATH}`;
const run = async (env: Env, op: CalendarOp): Promise<unknown> => unwrapRpc(await resolveWorkspaceStub(env).rpcCalendar(op));

const ConnectSchema = v.strictObject({
  returnTo: v.pipe(v.string(), v.maxLength(2000), v.check(value => {
    try {
      const { protocol, hostname } = new URL(value);
      return protocol === 'https:' || (protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1'));
    } catch { return false; }
  }, 'returnTo must be an https address.')),
});
const SettingsSchema = v.strictObject({
  calendars: v.optional(v.pipe(v.array(v.string()), v.maxLength(500))),
  assistants: v.optional(v.boolean()),
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const error = (code: string, message: string, status: number, retryable = false) =>
  json({ contractVersion: 2, error: { code, path: [], message, retryable, recoveryHint: message } }, status);

async function readBody<T extends v.GenericSchema>(request: Request, schema: T): Promise<v.InferOutput<T> | Response> {
  let raw: unknown;
  try { raw = await request.json(); } catch { return error('invalid_input', 'The body must be JSON.', 400); }
  const parsed = v.safeParse(schema, raw);
  return parsed.success ? parsed.output : error('invalid_input', parsed.issues.map(issue => issue.message).join('; '), 400);
}

export async function handleCalendarRequest(request: Request, url: URL, env: Env): Promise<Response> {
  const redirectUri = redirectUriOf(url);
  const action = url.pathname.slice('/api/v2/calendar'.length);
  if (request.method !== (action === '' ? 'GET' : 'POST')) return error('method_not_allowed', `Use ${action === '' ? 'GET' : 'POST'}.`, 405);
  if (action === '') return json(await run(env, { op: 'view', redirectUri }));
  if (env.MAINTENANCE_READ_ONLY === 'true') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503, true);
  if (action === '/connect') {
    const body = await readBody(request, ConnectSchema);
    if (body instanceof Response) return body;
    const started = await run(env, { op: 'connect', redirectUri, returnTo: body.returnTo });
    return started === null ? error('not_set_up', 'The server has no Google client ID and secret yet.', 409) : json(started);
  }
  if (action === '/settings') {
    const body = await readBody(request, SettingsSchema);
    return body instanceof Response ? body : json(await run(env, { op: 'settings', redirectUri, ...body }));
  }
  return json(await run(env, { op: 'disconnect', redirectUri }));
}

const expired = () => new Response('This sign-in link has expired or was already used. Go back to Alongside and connect Google Calendar again.', {
  status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
});

/** Finishes a sign-in and sends the browser back to the app with `?calendar=<outcome>`. */
export async function handleGoogleCallback(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (url.pathname !== CALLBACK_PATH) return null;
  if (request.method !== 'GET') return error('method_not_allowed', 'Use GET.', 405);
  if (env.MAINTENANCE_READ_ONLY === 'true') return error('maintenance_read_only', 'The workspace is read-only for maintenance.', 503, true);
  const state = url.searchParams.get('state');
  if (!state) return expired();
  const { returnTo, outcome } = await run(env, { op: 'callback', state, code: url.searchParams.get('code') }) as CallbackResult;
  if (returnTo === null) return expired();
  const back = new URL(returnTo);
  back.searchParams.set('calendar', outcome);
  return new Response(null, { status: 302, headers: { Location: back.toString(), 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } });
}
