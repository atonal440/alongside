import type { ApiConfig } from '../api/client';
import { enrollPushSubscription, getPushServerConfig, removePushSubscription, sendTestPush, type PushTestResult } from '../api/push';

/**
 * Whether this browser gets reminder notifications, and turning that on and off.
 * A browser is "on" when it holds a push subscription made with the server's current key.
 */
export type PushState =
  | { kind: 'unsupported' }
  | { kind: 'unconfigured' }
  | { kind: 'denied' }
  | { kind: 'off' }
  | { kind: 'on'; endpoint: string }
  | { kind: 'error'; message: string };

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const normal = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normal + '='.repeat((4 - (normal.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const held = subscription.options.applicationServerKey;
  if (held === null) return false;
  const want = keyBytes(publicKey);
  const have = new Uint8Array(held);
  return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready;
}

export async function readPushState(config: ApiConfig): Promise<PushState> {
  if (!pushSupported()) return { kind: 'unsupported' };
  try {
    const server = await getPushServerConfig(config);
    if (!server.enabled || server.publicKey === null) return { kind: 'unconfigured' };
    if (Notification.permission === 'denied') return { kind: 'denied' };
    const subscription = await (await registration()).pushManager.getSubscription();
    if (subscription === null || Notification.permission !== 'granted' || !sameKey(subscription, server.publicKey)) return { kind: 'off' };
    return { kind: 'on', endpoint: subscription.endpoint };
  } catch (cause) {
    return { kind: 'error', message: cause instanceof Error ? cause.message : 'Could not reach the worker.' };
  }
}

/** A short name for this device in the server's list, from the browser's own description. */
function deviceLabel(): string {
  const agent = navigator.userAgent;
  const platform = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Mac/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : 'Browser';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  return [platform, browser].filter(Boolean).join(' ');
}

export async function enablePush(config: ApiConfig): Promise<PushState> {
  const server = await getPushServerConfig(config);
  if (!server.enabled || server.publicKey === null) return { kind: 'unconfigured' };
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return { kind: 'denied' };
  if (permission !== 'granted') return { kind: 'off' };
  const reg = await registration();
  const existing = await reg.pushManager.getSubscription();
  // A subscription made with an older key cannot receive pushes signed with the new one.
  if (existing !== null && !sameKey(existing, server.publicKey)) await existing.unsubscribe();
  const subscription = (existing !== null && sameKey(existing, server.publicKey))
    ? existing
    : await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(server.publicKey) });
  await enrollPushSubscription(config, subscription.toJSON(), deviceLabel());
  return { kind: 'on', endpoint: subscription.endpoint };
}

export async function disablePush(config: ApiConfig): Promise<PushState> {
  const subscription = await (await registration()).pushManager.getSubscription();
  if (subscription !== null) {
    await removePushSubscription(config, subscription.endpoint);
    await subscription.unsubscribe();
  }
  return { kind: 'off' };
}

export function testPush(config: ApiConfig, endpoint: string): Promise<PushTestResult> {
  return sendTestPush(config, endpoint);
}
