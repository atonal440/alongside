import { buildPushHTTPRequest } from '@pushforge/builder';
import { resolveReminder } from '@shared/reminders';
import type { Reminder } from '@shared/types';
import { readReminderContextSync } from './readers';
import type { SqlDriver } from './sqlDriver';

/**
 * Web Push for reminder firings (docs/worker/reminders.md, stage 3).
 *
 * A `notify` firing gets one delivery row per enabled subscription. The alarm sends due
 * deliveries; a 404 or 410 from the push service disables the subscription, network errors,
 * 5xx and 429 retry with capped backoff, and nothing is sent after the firing's expiry.
 */

export interface PushConfig {
  privateJwk: JsonWebKey;
  /** The VAPID public key, base64url, as the browser's `applicationServerKey`. */
  publicKey: string;
  /** `mailto:` or `https:` contact for the push services. */
  subject: string;
}

export interface PushEnv {
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export type PushSubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string | null;
  api_base: string;
  created_at: string;
  updated_at: string;
  last_success_at: string | null;
  disabled_at: string | null;
  disabled_reason: string | null;
};

export type DeliveryStatus = 'pending' | 'sent' | 'gone' | 'failed' | 'expired' | 'skipped';

export interface PushDeliverySummary { sent: number; retrying: number; gone: number; failed: number; expired: number; skipped: number }

/** Sends one built push request. Tests pass a fake; the Worker uses fetch. */
export type PushSender = (request: { endpoint: string; headers: Headers | Record<string, string>; body: ArrayBuffer }) => Promise<{ status: number }>;

export const fetchPushSender: PushSender = async ({ endpoint, headers, body }) => {
  const response = await fetch(endpoint, { method: 'POST', headers, body });
  return { status: response.status };
};

export const PUSH_MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 30_000;
const RETRY_CAP_MS = 30 * 60_000;
/** How long a claimed delivery is held while its send is in flight; after a crash it is retried then. */
const CLAIM_MS = 2 * 60_000;
const BATCH = 50;
const SNOOZE_MINUTES = 10;
/** Push services hold a message at most a day; the library refuses a TTL of 24 hours or more. */
const MAX_TTL_SECONDS = 24 * 60 * 60 - 60;

function base64UrlToBytes(value: string): Uint8Array {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The uncompressed P-256 public point (0x04 || x || y) of a private JWK, base64url. */
export function vapidPublicKey(jwk: JsonWebKey): string {
  if (!jwk.x || !jwk.y) throw new Error('VAPID key has no public coordinates.');
  const x = base64UrlToBytes(jwk.x);
  const y = base64UrlToBytes(jwk.y);
  const point = new Uint8Array(1 + x.length + y.length);
  point[0] = 4;
  point.set(x, 1);
  point.set(y, 1 + x.length);
  return bytesToBase64Url(point);
}

/** The push configuration from Worker secrets, or null when push is not set up. */
export function readPushConfig(env: PushEnv): PushConfig | null {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  // The Durable Object's constructor calls this, so a bad secret must never throw.
  try {
    const jwk = JSON.parse(env.VAPID_PRIVATE_KEY) as JsonWebKey;
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y) {
      console.error('VAPID_PRIVATE_KEY is not a P-256 private key; push is off.');
      return null;
    }
    // A P-256 key has 32-byte coordinates and scalar; anything else cannot sign.
    if ([jwk.d, jwk.x, jwk.y].some(part => base64UrlToBytes(part!).length !== 32)) {
      console.error('VAPID_PRIVATE_KEY has the wrong key length; push is off.');
      return null;
    }
    return { privateJwk: jwk, publicKey: vapidPublicKey(jwk), subject: env.VAPID_SUBJECT };
  } catch {
    console.error('VAPID_PRIVATE_KEY is not a usable JSON Web Key; push is off.');
    return null;
  }
}

// ── Action tokens ──────────────────────────────────────────────────────────────
// A notification's Done and Snooze buttons run in the service worker, which has no access to the
// app's bearer token. Each push carries a token that allows only those two actions on that one
// firing: an HMAC of the firing id, keyed from the VAPID private key.

async function actionKey(config: PushConfig): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`alongside-push-action:${config.privateJwk.d}`);
  const digest = await crypto.subtle.digest('SHA-256', material);
  return crypto.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function pushActionToken(config: PushConfig, firingId: number): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', await actionKey(config), new TextEncoder().encode(`firing:${firingId}`));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function verifyPushActionToken(config: PushConfig, firingId: number, token: string): Promise<boolean> {
  let signature: Uint8Array;
  try {
    signature = base64UrlToBytes(token);
  } catch {
    return false;
  }
  return crypto.subtle.verify('HMAC', await actionKey(config), signature, new TextEncoder().encode(`firing:${firingId}`));
}

// ── Subscriptions ──────────────────────────────────────────────────────────────

function newSubscriptionId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `ps_${bytesToBase64Url(bytes)}`;
}

/** Enroll a browser, or refresh it (keys, label, server address) and turn it back on. */
export function upsertPushSubscriptionSync(
  driver: SqlDriver,
  input: { endpoint: string; p256dh: string; auth: string; label: string | null; apiBase: string },
  now: string,
): PushSubscriptionRow {
  driver.run(
    `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, api_base, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label,
       api_base = excluded.api_base, updated_at = excluded.updated_at, disabled_at = NULL, disabled_reason = NULL`,
    newSubscriptionId(), input.endpoint, input.p256dh, input.auth, input.label, input.apiBase, now, now,
  );
  const row = driver.first<PushSubscriptionRow>('SELECT * FROM push_subscriptions WHERE endpoint = ?', input.endpoint);
  if (row === null) throw new Error('Push subscription was not stored.');
  return row;
}

/** Turn a subscription off. Its row stays so past deliveries keep their reference. */
export function disablePushSubscriptionSync(driver: SqlDriver, endpoint: string, reason: string, now: string): boolean {
  const { rowsWritten } = driver.run(
    `UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = ?, updated_at = ? WHERE endpoint = ? AND disabled_at IS NULL`,
    now, reason, now, endpoint,
  );
  if (rowsWritten > 0) {
    driver.run(
      `UPDATE push_deliveries SET status = 'gone', next_attempt_at = NULL, updated_at = ?
       WHERE status = 'pending' AND subscription_id = (SELECT id FROM push_subscriptions WHERE endpoint = ?)`,
      now, endpoint,
    );
  }
  return rowsWritten > 0;
}

export function listPushSubscriptionsSync(driver: SqlDriver): PushSubscriptionRow[] {
  return driver.exec<PushSubscriptionRow>('SELECT * FROM push_subscriptions ORDER BY created_at, id');
}

// ── Deliveries ─────────────────────────────────────────────────────────────────

/** Queue a notify firing for every enabled subscription. Called inside the dispatch transaction. */
export function enqueuePushDeliveriesSync(driver: SqlDriver, firingId: number, expiresAt: string, now: string): number {
  return driver.run(
    `INSERT INTO push_deliveries (firing_id, subscription_id, status, attempts, next_attempt_at, expires_at, updated_at)
     SELECT ?, id, 'pending', 0, ?, ?, ? FROM push_subscriptions WHERE disabled_at IS NULL
     ON CONFLICT (firing_id, subscription_id) DO NOTHING`,
    firingId, now, expiresAt, now,
  ).rowsWritten;
}

/** When the next pending delivery may be attempted, or null. */
export function nextPushAttemptMs(driver: SqlDriver): number | null {
  const row = driver.first<{ at: string | null }>(
    `SELECT MIN(next_attempt_at) AS at FROM push_deliveries WHERE status = 'pending'`,
  );
  if (!row?.at) return null;
  const ms = Date.parse(row.at);
  return Number.isFinite(ms) ? ms : null;
}

type DueDelivery = {
  firing_id: number;
  subscription_id: string;
  attempts: number;
  expires_at: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  api_base: string;
  reminder_id: string;
  task_id: string | null;
  title: string;
  due_at: string;
};

export interface PushPayload {
  v: 1;
  kind: 'reminder' | 'test';
  title: string;
  body: string | null;
  tag: string;
  firingId?: number;
  reminderId?: string;
  taskId?: string | null;
  dueAt?: string;
  /** Where the service worker posts Done and Snooze, with the token that allows them. */
  action?: { url: string; token: string };
}

/** What a reminder's push says. The body is the task's title when the reminder has its own. */
function reminderPayload(driver: SqlDriver, delivery: DueDelivery, token: string): PushPayload {
  const task = delivery.task_id === null ? null : driver.first<{ title: string }>('SELECT title FROM tasks WHERE id = ?', delivery.task_id);
  const notes = driver.first<{ notes: string | null }>('SELECT notes FROM reminders WHERE id = ?', delivery.reminder_id)?.notes ?? null;
  const body = notes ?? (task !== null && task.title !== delivery.title ? task.title : null);
  return {
    v: 1,
    kind: 'reminder',
    title: delivery.title.slice(0, 200),
    body: body === null ? null : body.slice(0, 500),
    tag: `${delivery.reminder_id}@${delivery.due_at}`,
    firingId: delivery.firing_id,
    reminderId: delivery.reminder_id,
    taskId: delivery.task_id,
    dueAt: delivery.due_at,
    action: { url: `${delivery.api_base}/api/v2/push/actions`, token },
  };
}

async function sendOne(
  config: PushConfig,
  send: PushSender,
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: PushPayload,
  ttlSeconds: number,
  topic: string | undefined,
): Promise<{ status: number } | { error: string }> {
  try {
    const request = await buildPushHTTPRequest({
      privateJWK: config.privateJwk,
      subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      message: {
        payload: payload as unknown as Record<string, string>,
        adminContact: config.subject as `mailto:${string}`,
        options: { ttl: Math.min(MAX_TTL_SECONDS, Math.max(60, Math.floor(ttlSeconds))), urgency: 'high', ...(topic ? { topic } : {}) },
      },
    });
    return await send(request);
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message.slice(0, 200) : 'send failed' };
  }
}

/** A topic lets a newer push for the same reminder replace one still waiting at the push service. */
function topicFor(reminderId: string): string | undefined {
  const topic = reminderId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return topic.length > 0 ? topic : undefined;
}

function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_CAP_MS);
}

/** Whether the reminder still resolves to this firing's due time: active, not moved or snoozed past it. */
function firingStillCurrent(driver: SqlDriver, delivery: DueDelivery): boolean {
  const reminder = driver.first<Reminder>('SELECT * FROM reminders WHERE id = ?', delivery.reminder_id);
  if (reminder === null) return false;
  const { tasks, planningZone } = readReminderContextSync(driver, reminder.task_id);
  const resolution = resolveReminder(reminder, tasks, planningZone);
  return resolution.state === 'scheduled' && resolution.dueAt === delivery.due_at;
}

/**
 * Send every pending delivery whose attempt time has come. A batch is claimed (attempt
 * counted, next attempt pushed out) before anything is sent, so a crash mid-send retries it
 * later and an overlapping run does not send it twice.
 */
export async function deliverDuePushes(
  driver: SqlDriver,
  config: PushConfig | null,
  send: PushSender,
  now: Date = new Date(),
): Promise<PushDeliverySummary> {
  const summary: PushDeliverySummary = { sent: 0, retrying: 0, gone: 0, failed: 0, expired: 0, skipped: 0 };
  const nowIso = now.toISOString();
  const expired = driver.run(
    `UPDATE push_deliveries SET status = 'expired', next_attempt_at = NULL, updated_at = ? WHERE status = 'pending' AND expires_at <= ?`,
    nowIso, nowIso,
  ).rowsWritten;
  summary.expired += expired;
  // Claim a batch in one statement before any await, so a second run (the alarm and the cron
  // backstop can overlap while a send is in flight) neither sees nor sends the same rows.
  const claimUntil = new Date(now.getTime() + CLAIM_MS).toISOString();
  const claimed = driver.exec<{ firing_id: number; subscription_id: string }>(
    `UPDATE push_deliveries SET attempts = attempts + 1, next_attempt_at = ?, updated_at = ?
     WHERE rowid IN (SELECT rowid FROM push_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, firing_id LIMIT ${BATCH})
     RETURNING firing_id, subscription_id`,
    claimUntil, nowIso, nowIso,
  );
  const due = claimed.map(key => driver.first<DueDelivery>(
    `SELECT d.firing_id, d.subscription_id, d.attempts, d.expires_at,
            s.endpoint, s.p256dh, s.auth, s.api_base,
            f.reminder_id, f.task_id, f.title, f.due_at
     FROM push_deliveries d
     JOIN push_subscriptions s ON s.id = d.subscription_id
     JOIN reminder_firings f ON f.id = d.firing_id
     WHERE d.firing_id = ? AND d.subscription_id = ?`,
    key.firing_id, key.subscription_id,
  )).filter((row): row is DueDelivery => row !== null);
  // Every settling write is guarded on 'pending', so a row turned off meanwhile (its browser
  // answered 410 for another firing, or was unsubscribed) keeps that state.
  const settle = (delivery: DueDelivery, status: DeliveryStatus, fields: { nextAttemptAt?: string | null; lastStatus?: number | null; lastError?: string | null }) =>
    driver.run(
      `UPDATE push_deliveries SET status = ?, next_attempt_at = ?, last_status = COALESCE(?, last_status), last_error = ?, updated_at = ?
       WHERE firing_id = ? AND subscription_id = ? AND status = 'pending'`,
      status, fields.nextAttemptAt ?? null, fields.lastStatus ?? null, fields.lastError ?? null, nowIso, delivery.firing_id, delivery.subscription_id,
    ).rowsWritten > 0;
  for (const delivery of due) {
    const attempts = delivery.attempts;
    if (config === null) {
      if (settle(delivery, 'failed', { lastError: 'push is not configured' })) summary.failed += 1;
      continue;
    }
    // Acknowledged, snoozed, re-timed, paused, cancelled or gone (say, from another device or a
    // restore) since the firing: the push would show a reminder that no longer stands.
    if (!firingStillCurrent(driver, delivery)) {
      if (settle(delivery, 'skipped', { lastError: 'the reminder changed before sending' })) summary.skipped += 1;
      continue;
    }
    const payload = reminderPayload(driver, delivery, await pushActionToken(config, delivery.firing_id));
    const ttl = (Date.parse(delivery.expires_at) - now.getTime()) / 1000;
    // The row may have been turned off while the token was signed.
    if (driver.first("SELECT 1 AS found FROM push_deliveries WHERE firing_id = ? AND subscription_id = ? AND status = 'pending'", delivery.firing_id, delivery.subscription_id) === null) continue;
    const result = await sendOne(config, send, delivery, payload, ttl, topicFor(delivery.reminder_id));
    const status = 'status' in result ? result.status : null;
    if (status !== null && status >= 200 && status < 300) {
      if (settle(delivery, 'sent', { lastStatus: status })) summary.sent += 1;
      driver.run('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?', nowIso, delivery.subscription_id);
    } else if (status === 404 || status === 410) {
      if (settle(delivery, 'gone', { lastStatus: status })) summary.gone += 1;
      disablePushSubscriptionSync(driver, delivery.endpoint, `push service answered ${status}`, nowIso);
    } else {
      const retryable = status === null || status === 429 || status >= 500;
      const lastError = 'error' in result ? result.error : `push service answered ${status}`;
      const retryAt = new Date(now.getTime() + retryDelayMs(attempts)).toISOString();
      if (!retryable || attempts >= PUSH_MAX_ATTEMPTS) {
        if (settle(delivery, 'failed', { lastStatus: status, lastError })) summary.failed += 1;
      } else if (retryAt >= delivery.expires_at) {
        if (settle(delivery, 'expired', { lastStatus: status, lastError })) summary.expired += 1;
      } else if (settle(delivery, 'pending', { nextAttemptAt: retryAt, lastStatus: status, lastError })) {
        summary.retrying += 1;
      }
    }
  }
  return summary;
}

/** Send a test notification to one enrolled browser now, outside the delivery queue. */
export async function sendTestPush(
  driver: SqlDriver,
  config: PushConfig,
  send: PushSender,
  endpoint: string,
  now: Date = new Date(),
): Promise<{ result: 'sent' | 'gone' | 'failed'; status: number | null; error?: string }> {
  const subscription = driver.first<PushSubscriptionRow>('SELECT * FROM push_subscriptions WHERE endpoint = ? AND disabled_at IS NULL', endpoint);
  if (!subscription) return { result: 'failed', status: null, error: 'This browser is not enrolled.' };
  const payload: PushPayload = { v: 1, kind: 'test', title: 'Alongside test notification', body: 'Notifications reach this device.', tag: 'alongside-test' };
  const result = await sendOne(config, send, subscription, payload, 300, undefined);
  const nowIso = now.toISOString();
  if ('error' in result) return { result: 'failed', status: null, error: result.error };
  if (result.status >= 200 && result.status < 300) {
    driver.run('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?', nowIso, subscription.id);
    return { result: 'sent', status: result.status };
  }
  if (result.status === 404 || result.status === 410) {
    disablePushSubscriptionSync(driver, endpoint, `push service answered ${result.status}`, nowIso);
    return { result: 'gone', status: result.status };
  }
  return { result: 'failed', status: result.status, error: `push service answered ${result.status}` };
}

export type FiringForAction = { id: number; reminder_id: string; due_at: string };

export function readFiringSync(driver: SqlDriver, firingId: number): FiringForAction | null {
  return driver.first<FiringForAction>('SELECT id, reminder_id, due_at FROM reminder_firings WHERE id = ?', firingId);
}

/**
 * The snooze time for a notification's Snooze button: ten minutes from now, on a whole minute,
 * and always after the firing's due time (a snooze only delays).
 */
export function snoozeUntil(now: Date, dueAt: string): string {
  const ms = Math.max(Math.ceil((now.getTime() + SNOOZE_MINUTES * 60_000) / 60_000) * 60_000, Date.parse(dueAt) + 60_000);
  return new Date(ms).toISOString().slice(0, 16) + ':00Z';
}

/** Recent deliveries of one firing, for the inbox. */
export function listDeliveriesForFiringsSync(driver: SqlDriver, firingIds: readonly number[]): Map<number, { status: DeliveryStatus; subscription_id: string; attempts: number }[]> {
  const result = new Map<number, { status: DeliveryStatus; subscription_id: string; attempts: number }[]>();
  if (firingIds.length === 0) return result;
  const rows = driver.exec<{ firing_id: number; status: DeliveryStatus; subscription_id: string; attempts: number }>(
    `SELECT firing_id, status, subscription_id, attempts FROM push_deliveries WHERE firing_id IN (${firingIds.map(() => '?').join(',')}) ORDER BY subscription_id`,
    ...firingIds,
  );
  for (const row of rows) {
    const list = result.get(row.firing_id) ?? [];
    list.push({ status: row.status, subscription_id: row.subscription_id, attempts: row.attempts });
    result.set(row.firing_id, list);
  }
  return result;
}
