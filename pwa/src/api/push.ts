import * as v from 'valibot';
import type { ApiConfig } from './client';
import { CLIENT_HEADER, CLIENT_PROTOCOL, formatClientAnnouncement } from '@shared/wire/clientVersion';

/**
 * Worker push routes (docs/worker/reminders.md, stage 3). Owner token; not part of sync. Every
 * response is parsed here, so the rest of the app never sees raw JSON.
 */

const PublicKeySchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{80,100}$/));

export const PushServerConfigSchema = v.union([
  v.object({ enabled: v.literal(true), publicKey: PublicKeySchema }),
  v.object({ enabled: v.literal(false), publicKey: v.null() }),
]);
export const PushStatusSchema = v.object({ enrolled: v.boolean(), disabled_reason: v.nullable(v.string()) });
export const PushEnrollResultSchema = v.object({ id: v.string() });
export const PushRemoveResultSchema = v.object({ removed: v.boolean() });
export const PushTestResultSchema = v.object({
  result: v.picklist(['sent', 'gone', 'failed']),
  status: v.nullable(v.number()),
  error: v.optional(v.string()),
});

export type PushServerConfig = v.InferOutput<typeof PushServerConfigSchema>;
export type PushTestResult = v.InferOutput<typeof PushTestResultSchema>;

/** The message in a worker error body (`{ error: string }` or `{ error: { message } }`), if any. */
function errorMessage(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object') return null;
  const error = (raw as { error?: unknown }).error;
  if (typeof error === 'string') return error;
  if (error !== null && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return null;
}

async function call<S extends v.GenericSchema>(config: ApiConfig, schema: S, method: string, path: string, body?: unknown): Promise<v.InferOutput<S>> {
  const response = await fetch(`${config.apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.authToken}`,
      [CLIENT_HEADER]: formatClientAnnouncement('pwa', CLIENT_PROTOCOL),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const raw: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(errorMessage(raw) ?? `The worker answered ${response.status}.`);
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) throw new Error('The worker sent an unexpected answer.');
  return parsed.output;
}

export const getPushServerConfig = (config: ApiConfig) => call(config, PushServerConfigSchema, 'GET', '/api/v2/push/config');

export const getPushStatus = (config: ApiConfig, endpoint: string) => call(config, PushStatusSchema, 'POST', '/api/v2/push/status', { endpoint });

export const enrollPushSubscription = (config: ApiConfig, subscription: PushSubscriptionJSON, label: string | null) =>
  call(config, PushEnrollResultSchema, 'POST', '/api/v2/push/subscriptions', { subscription: { endpoint: subscription.endpoint, keys: subscription.keys }, label });

export const removePushSubscription = (config: ApiConfig, endpoint: string) =>
  call(config, PushRemoveResultSchema, 'DELETE', '/api/v2/push/subscriptions', { endpoint });

export const sendTestPush = (config: ApiConfig, endpoint: string) =>
  call(config, PushTestResultSchema, 'POST', '/api/v2/push/test', { endpoint });
