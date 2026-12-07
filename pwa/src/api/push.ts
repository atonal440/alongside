import type { ApiConfig } from './client';
import { CLIENT_HEADER, CLIENT_PROTOCOL, formatClientAnnouncement } from '@shared/wire/clientVersion';

/** Worker push routes (docs/worker/reminders.md, stage 3). Owner token; not part of sync. */

export interface PushServerConfig { enabled: boolean; publicKey: string | null }
export type PushTestResult = { result: 'sent' | 'gone' | 'failed'; status: number | null; error?: string };

async function call<T>(config: ApiConfig, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${config.apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.authToken}`,
      [CLIENT_HEADER]: formatClientAnnouncement('pwa', CLIENT_PROTOCOL),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const raw = await response.json().catch(() => null) as { error?: { message?: string } | string } | null;
  if (!response.ok) {
    const message = typeof raw?.error === 'string' ? raw.error : raw?.error?.message;
    throw new Error(message ?? `The worker answered ${response.status}.`);
  }
  return raw as T;
}

export const getPushServerConfig = (config: ApiConfig) => call<PushServerConfig>(config, 'GET', '/api/v2/push/config');

export const enrollPushSubscription = (config: ApiConfig, subscription: PushSubscriptionJSON, label: string | null) =>
  call<{ id: string }>(config, 'POST', '/api/v2/push/subscriptions', { subscription: { endpoint: subscription.endpoint, keys: subscription.keys }, label });

export const removePushSubscription = (config: ApiConfig, endpoint: string) =>
  call<{ removed: boolean }>(config, 'DELETE', '/api/v2/push/subscriptions', { endpoint });

export const sendTestPush = (config: ApiConfig, endpoint: string) =>
  call<PushTestResult>(config, 'POST', '/api/v2/push/test', { endpoint });
