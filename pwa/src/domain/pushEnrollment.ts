import type { ApiConfig } from '../api/client';
import { enrollPushSubscription, getPushServerConfig, getPushStatus, removePushSubscription, sendTestPush, type PushTestResult } from '../api/push';

/**
 * Whether this browser gets reminder notifications, and turning that on and off.
 * A browser is "on" when it holds a push subscription made with the server's current key and the
 * server still has that subscription enrolled and enabled.
 */
export type PushState =
  | { kind: 'unsupported' }
  | { kind: 'unconfigured' }
  | { kind: 'denied' }
  | { kind: 'off'; publicKey: string }
  | { kind: 'on'; publicKey: string; endpoint: string }
  | { kind: 'error'; message: string };

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const normal = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normal + '='.repeat((4 - (normal.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function sameKey(held: ArrayBuffer | null, publicKey: string): boolean {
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
    if (!server.enabled) return { kind: 'unconfigured' };
    const { publicKey } = server;
    if (Notification.permission === 'denied') return { kind: 'denied' };
    const subscription = await (await registration()).pushManager.getSubscription();
    if (subscription === null || Notification.permission !== 'granted' || !sameKey(subscription.options.applicationServerKey, publicKey)) return { kind: 'off', publicKey };
    // The server turns a browser off when its push service says it is gone.
    const status = await getPushStatus(config, subscription.endpoint);
    return status.enrolled ? { kind: 'on', publicKey, endpoint: subscription.endpoint } : { kind: 'off', publicKey };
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

/**
 * Turn notifications on. Call it straight from the tap, with the key read beforehand: Safari only
 * shows the permission prompt and subscribes when nothing was awaited since the tap. The browser
 * always gets a fresh subscription, so one the push service dropped (or made with an old key) is
 * replaced rather than enrolled again; the old one is removed from the server afterwards.
 */
export async function enablePush(config: ApiConfig, publicKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return { kind: 'denied' };
  if (permission !== 'granted') return { kind: 'off', publicKey };
  const reg = await registration();
  const existing = await reg.pushManager.getSubscription();
  if (existing !== null) await existing.unsubscribe();
  const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  if (existing !== null && existing.endpoint !== subscription.endpoint) {
    await removePushSubscription(config, existing.endpoint).catch(() => undefined);
  }
  await enrollPushSubscription(config, subscription.toJSON(), deviceLabel());
  return { kind: 'on', publicKey, endpoint: subscription.endpoint };
}

export async function disablePush(config: ApiConfig, publicKey: string): Promise<PushState> {
  const subscription = await (await registration()).pushManager.getSubscription();
  if (subscription !== null) {
    await removePushSubscription(config, subscription.endpoint);
    await subscription.unsubscribe();
  }
  return { kind: 'off', publicKey };
}

export function testPush(config: ApiConfig, endpoint: string): Promise<PushTestResult> {
  return sendTestPush(config, endpoint);
}
