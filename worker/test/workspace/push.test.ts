import { describe, expect, it } from 'vitest';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import {
  PUSH_MAX_ATTEMPTS,
  pushActionToken,
  readPushConfig,
  verifyPushActionToken,
  vapidPublicKey,
  type PushConfig,
  type PushSender,
} from '../../src/workspace/pushDelivery';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';

type Json = Record<string, any>;

const minute = 60_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + ':00Z';
const base = Math.ceil(Date.now() / minute) * minute + 60 * minute;

const b64url = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');

async function makeConfig(): Promise<PushConfig> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return readPushConfig({ VAPID_PRIVATE_KEY: JSON.stringify(jwk), VAPID_SUBJECT: 'https://alongside.invalid' })!;
}

/** A browser-side subscription: a real P-256 ECDH key and auth secret, so payload encryption runs. */
async function browserKeys(): Promise<{ p256dh: string; auth: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { p256dh: b64url(raw), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

function recordingSender(statuses: number[] = []): PushSender & { calls: { endpoint: string; headers: Record<string, string> }[] } {
  const calls: { endpoint: string; headers: Record<string, string> }[] = [];
  const sender = (async ({ endpoint, headers }) => {
    const plain = headers instanceof Headers ? Object.fromEntries(headers.entries()) : headers;
    calls.push({ endpoint, headers: plain });
    return { status: statuses.length > 0 ? statuses.shift()! : 201 };
  }) as PushSender & { calls: typeof calls };
  sender.calls = calls;
  return sender;
}

async function setup(subscriptions = 1) {
  const driver = new NodeSqlDriver();
  applyWorkspaceMigrations(driver);
  const engine = new WorkspaceEngine(driver);
  let n = 0;
  const structural = async () => ((await engine.callCommandTool('get_workspace_snapshot', {})) as Json).structuralRevision as number;
  const apply = async (command: Json) => engine.callMcpTool('apply_changes', { contractVersion: 2, commandId: `c_push${String(++n).padStart(4, '0')}`, actor: 'llm', commands: [command] }) as Promise<Json>;
  const revision = async (id: string) => ((await engine.callMcpTool('get_context', { entity: 'reminder', id, depth: 0 })) as Json).version.revision as number;
  const endpoints: string[] = [];
  for (let i = 0; i < subscriptions; i += 1) {
    const endpoint = `https://push.example.test/send/${i}`;
    endpoints.push(endpoint);
    engine.upsertPushSubscription({ endpoint, ...(await browserKeys()), label: `Device ${i}`, apiBase: 'https://alongside.invalid' });
  }
  const config = await makeConfig();
  // Every reminder belongs to a task.
  await apply({ kind: 'task.create', id: 't_push0001', expectedRevision: null, expectedStructuralRevision: await structural(),
    values: { title: 'Bank errands', notes: null, kickoffNote: null, taskType: 'action', project: null } });
  await apply({ kind: 'reminder.create', id: 'r_push0001', expectedRevision: null, expectedStructuralRevision: await structural(),
    values: { title: 'Call the bank', notes: 'Before noon', taskId: 't_push0001', trigger: { kind: 'at', at: iso(base) }, pastDue: 'send_now', expiresAfterMinutes: 60 } });
  return { driver, engine, apply, revision, endpoints, config };
}

const deliveries = (driver: NodeSqlDriver) => driver.exec<Json>('SELECT * FROM push_deliveries ORDER BY subscription_id');

describe('Web Push delivery', () => {
  it('derives the public key from the private key', async () => {
    const config = await makeConfig();
    expect(config.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(Buffer.from(config.publicKey, 'base64url')[0]).toBe(4);
    expect(vapidPublicKey(config.privateJwk)).toBe(config.publicKey);
    expect(readPushConfig({ VAPID_PRIVATE_KEY: 'not json', VAPID_SUBJECT: 'https://x.invalid' })).toBeNull();
    expect(readPushConfig({ VAPID_SUBJECT: 'https://x.invalid' })).toBeNull();
    const { x: _x, y: _y, ...noPublic } = config.privateJwk;
    expect(readPushConfig({ VAPID_PRIVATE_KEY: JSON.stringify(noPublic), VAPID_SUBJECT: 'https://x.invalid' })).toBeNull();
  });

  it('queues a notify firing for each enabled browser and sends it once', async () => {
    const { driver, engine, endpoints, config } = await setup(2);
    engine.disablePushSubscription(endpoints[1], 'unsubscribed');
    expect(engine.dispatchDueReminders(new Date(base)).notify).toBe(1);
    expect(deliveries(driver)).toHaveLength(1);
    expect(engine.computeNextAlarmMs()).toBe(base);

    const send = recordingSender();
    expect(await engine.deliverDuePushes(config, send, new Date(base))).toMatchObject({ sent: 1, retrying: 0 });
    expect(send.calls).toHaveLength(1);
    expect(send.calls[0].endpoint).toBe(endpoints[0]);
    expect(send.calls[0].headers).toMatchObject({ urgency: 'high', topic: 'r_push0001' });
    expect(Number(send.calls[0].headers.ttl)).toBeGreaterThan(3500);
    expect(deliveries(driver)[0]).toMatchObject({ status: 'sent', attempts: 1, last_status: 201 });
    expect(await engine.deliverDuePushes(config, send, new Date(base + minute))).toMatchObject({ sent: 0 });
    expect(engine.computeNextAlarmMs()).toBeNull();
  });

  it('turns a browser off when the push service says it is gone', async () => {
    const { driver, engine, config } = await setup();
    engine.dispatchDueReminders(new Date(base));
    expect(await engine.deliverDuePushes(config, recordingSender([410]), new Date(base))).toMatchObject({ gone: 1 });
    expect(deliveries(driver)[0]).toMatchObject({ status: 'gone', last_status: 410 });
    expect(engine.listPushSubscriptions()[0]).toMatchObject({ disabled_reason: 'push service answered 410' });
  });

  it('retries server errors with backoff and gives up after the last attempt', async () => {
    const { driver, engine, config } = await setup();
    await (async () => {
      // A long expiry so the attempts, not the expiry, run out.
      driver.run('UPDATE reminders SET expires_after_minutes = 10080');
    })();
    engine.dispatchDueReminders(new Date(base));
    const send = recordingSender(Array(PUSH_MAX_ATTEMPTS).fill(503));
    let now = base;
    for (let attempt = 1; attempt < PUSH_MAX_ATTEMPTS; attempt += 1) {
      expect(await engine.deliverDuePushes(config, send, new Date(now))).toMatchObject({ retrying: 1 });
      const next = Date.parse(deliveries(driver)[0].next_attempt_at);
      expect(next - now).toBe(Math.min(30_000 * 2 ** (attempt - 1), 30 * minute));
      expect(engine.computeNextAlarmMs()).toBe(next);
      expect(await engine.deliverDuePushes(config, send, new Date(next - 1000))).toMatchObject({ retrying: 0 });
      now = next;
    }
    expect(await engine.deliverDuePushes(config, send, new Date(now))).toMatchObject({ failed: 1 });
    expect(deliveries(driver)[0]).toMatchObject({ status: 'failed', attempts: PUSH_MAX_ATTEMPTS, last_status: 503 });
  });

  it('does not send after the firing expires', async () => {
    const { driver, engine, config } = await setup();
    engine.dispatchDueReminders(new Date(base));
    const send = recordingSender([500]);
    await engine.deliverDuePushes(config, send, new Date(base));
    expect(await engine.deliverDuePushes(config, send, new Date(base + 61 * minute))).toMatchObject({ expired: 1 });
    expect(send.calls).toHaveLength(1);
    expect(deliveries(driver)[0]).toMatchObject({ status: 'expired' });
  });

  it('does not send twice when two runs overlap while a send is in flight', async () => {
    const { driver, engine, config } = await setup(2);
    engine.dispatchDueReminders(new Date(base));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    const slow: PushSender = async ({ endpoint }) => { calls.push(endpoint); await gate; return { status: 201 }; };
    const first = engine.deliverDuePushes(config, slow, new Date(base));
    await new Promise(resolve => setTimeout(resolve, 10));
    const second = await engine.deliverDuePushes(config, slow, new Date(base));
    expect(second).toMatchObject({ sent: 0, retrying: 0 });
    release();
    expect(await first).toMatchObject({ sent: 2 });
    expect(calls).toHaveLength(2);
    expect(deliveries(driver).map(row => row.status)).toEqual(['sent', 'sent']);
  });

  it('skips a delivery whose reminder was re-timed or removed before it went out', async () => {
    const { driver, engine, apply, revision, config } = await setup();
    engine.dispatchDueReminders(new Date(base));
    await apply({ kind: 'reminder.trigger.set', id: 'r_push0001', expectedRevision: await revision('r_push0001'),
      values: { trigger: { kind: 'at', at: iso(base + 120 * minute) }, pastDue: 'send_now', expiresAfterMinutes: 60 } });
    const send = recordingSender();
    expect(await engine.deliverDuePushes(config, send, new Date(base))).toMatchObject({ sent: 0, skipped: 1 });
    expect(send.calls).toHaveLength(0);
    expect(deliveries(driver)[0]).toMatchObject({ status: 'skipped' });
  });

  it('keeps a delivery turned off mid-batch turned off', async () => {
    const { driver, engine, endpoints, config } = await setup();
    engine.dispatchDueReminders(new Date(base));
    const send: PushSender = async () => { engine.disablePushSubscription(endpoints[0], 'unsubscribed'); return { status: 201 }; };
    expect(await engine.deliverDuePushes(config, send, new Date(base))).toMatchObject({ sent: 0 });
    expect(deliveries(driver)[0]).toMatchObject({ status: 'gone' });
  });

  it('fails a delivery when push is not configured', async () => {
    const { driver, engine } = await setup();
    engine.dispatchDueReminders(new Date(base));
    expect(await engine.deliverDuePushes(null, recordingSender(), new Date(base))).toMatchObject({ failed: 1 });
    expect(deliveries(driver)[0]).toMatchObject({ status: 'failed', last_error: 'push is not configured' });
  });

  it('re-enrolling a browser turns it back on and keeps its id', async () => {
    const { engine, endpoints } = await setup();
    const before = engine.listPushSubscriptions()[0];
    engine.disablePushSubscription(endpoints[0], 'unsubscribed');
    const again = engine.upsertPushSubscription({ endpoint: endpoints[0], ...(await browserKeys()), label: 'Pixel', apiBase: 'https://alongside.invalid' });
    expect(again).toMatchObject({ id: before.id, label: 'Pixel', disabled_at: null });
  });

  it('sends a test push and reports the answer', async () => {
    const { engine, endpoints, config } = await setup();
    expect(await engine.sendTestPush(config, recordingSender([201]), endpoints[0])).toMatchObject({ result: 'sent' });
    expect(await engine.sendTestPush(config, recordingSender([404]), endpoints[0])).toMatchObject({ result: 'gone' });
    expect(await engine.sendTestPush(config, recordingSender(), endpoints[0])).toMatchObject({ result: 'failed' });
  });
});

describe('notification actions', () => {
  it('signs action tokens per firing', async () => {
    const config = await makeConfig();
    const token = await pushActionToken(config, 7);
    expect(await verifyPushActionToken(config, 7, token)).toBe(true);
    expect(await verifyPushActionToken(config, 8, token)).toBe(false);
    expect(await verifyPushActionToken(await makeConfig(), 7, token)).toBe(false);
    expect(await verifyPushActionToken(config, 7, 'AAAA')).toBe(false);
  });

  it('Done acknowledges the reminder, once', async () => {
    const { engine } = await setup();
    engine.dispatchDueReminders(new Date(base));
    expect(await engine.runPushAction(1, 'done', new Date(base))).toEqual({ result: 'acknowledged' });
    expect(await engine.runPushAction(1, 'done', new Date(base))).toEqual({ result: 'acknowledged' });
    const context = await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_push0001' }) as Json;
    expect(context.row.status).toBe('acknowledged');
    expect(await engine.runPushAction(1, 'snooze', new Date(base))).toMatchObject({ result: 'unchanged', reason: 'reminder_acknowledged' });
  });

  it('does not send a push for a reminder handled before it went out', async () => {
    const { driver, engine, config } = await setup();
    engine.dispatchDueReminders(new Date(base));
    await engine.runPushAction(1, 'done', new Date(base));
    const send = recordingSender();
    expect(await engine.deliverDuePushes(config, send, new Date(base))).toMatchObject({ sent: 0, skipped: 1 });
    expect(send.calls).toHaveLength(0);
    expect(deliveries(driver)[0]).toMatchObject({ status: 'skipped' });
  });

  it('Snooze delays the reminder ten minutes, once', async () => {
    const { engine, apply, revision } = await setup();
    // A firing that came due a few minutes ago by the real clock, as a tapped notification has.
    const past = Math.floor(Date.now() / minute) * minute - 5 * minute;
    await apply({ kind: 'reminder.trigger.set', id: 'r_push0001', expectedRevision: await revision('r_push0001'),
      values: { trigger: { kind: 'at', at: iso(past) }, pastDue: 'send_now', expiresAfterMinutes: 60 } });
    engine.dispatchDueReminders(new Date(past));
    const tap = new Date();
    expect(await engine.runPushAction(1, 'snooze', tap)).toEqual({ result: 'snoozed' });
    const snoozedUntil = async () => Date.parse(((await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_push0001' })) as Json).row.snoozed_until);
    const until = await snoozedUntil();
    expect(until).toBe(Math.ceil((tap.getTime() + 10 * minute) / minute) * minute);
    expect(engine.nextAlarmParts().reminder).toBe(until);
    // The app's route answers with the snoozed firing, so the Android app can set its alarm without
    // another fetch; a repeat (the same firing) replays. The token-only push route leaves it out.
    expect(await engine.runReminderAction('r_push0001', iso(past), 'snooze', new Date(tap.getTime() + minute)))
      .toMatchObject({ result: 'snoozed', next: { reminderId: 'r_push0001', dueAt: iso(until), expiresAt: iso(until + 60 * minute) } });
    // A second tap on the same notification changes nothing.
    expect(await engine.runPushAction(1, 'snooze', new Date(tap.getTime() + minute))).toEqual({ result: 'snoozed' });
    expect(await snoozedUntil()).toBe(until);
  });

  it('leaves a reminder alone when its firing was superseded', async () => {
    const { engine, apply, revision } = await setup();
    engine.dispatchDueReminders(new Date(base));
    await apply({ kind: 'reminder.trigger.set', id: 'r_push0001', expectedRevision: await revision('r_push0001'),
      values: { trigger: { kind: 'at', at: iso(base + 120 * minute) }, pastDue: 'send_now', expiresAfterMinutes: 60 } });
    expect(await engine.runPushAction(1, 'done', new Date(base))).toMatchObject({ result: 'unchanged', reason: 'superseded' });
    expect(await engine.runPushAction(99, 'done', new Date(base))).toMatchObject({ result: 'unchanged', reason: 'firing_missing' });
  });
});

describe('Android alarms', () => {
  it('lists upcoming firings within the horizon, soonest first', async () => {
    const { engine, apply } = await setup(0);
    const structural = async () => ((await engine.callCommandTool('get_workspace_snapshot', {})) as Json).structuralRevision as number;
    await apply({ kind: 'reminder.create', id: 'r_push0002', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Later', notes: null, taskId: 't_push0001', trigger: { kind: 'at', at: iso(base + 200 * 3_600_000) }, pastDue: 'send_now' } });
    await apply({ kind: 'reminder.create', id: 'r_push0003', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Sooner', notes: null, taskId: 't_push0001', trigger: { kind: 'at', at: iso(base - 30 * minute) }, pastDue: 'send_now' } });
    const upcoming = engine.listUpcomingReminders(new Date(base - 60 * minute), 168);
    expect(upcoming.map(item => item.reminderId)).toEqual(['r_push0003', 'r_push0001']);
    expect(upcoming[1]).toMatchObject({ title: 'Call the bank', body: 'Before noon', dueAt: iso(base), expiresAt: iso(base + 60 * minute), taskId: 't_push0001' });
    // Due but not yet expired still rings (a late alarm, a reboot past the due time); expired drops out.
    expect(engine.listUpcomingReminders(new Date(base), 168).map(item => item.reminderId)).toEqual(['r_push0003', 'r_push0001']);
    const expiry = Date.parse(upcoming[0]!.expiresAt);
    expect(engine.listUpcomingReminders(new Date(expiry), 168).map(item => item.reminderId)).not.toContain('r_push0003');
  });

  it('leaves out a past firing that was skipped or sent to the inbox only', async () => {
    const { engine, apply, revision } = await setup(0);
    // Set after its time with pastDue skip: the dispatcher skips it, so the phone must not ring.
    await apply({ kind: 'reminder.trigger.set', id: 'r_push0001', expectedRevision: await revision('r_push0001'),
      values: { trigger: { kind: 'at', at: iso(Date.now() - 5 * minute) }, pastDue: 'skip', expiresAfterMinutes: 60 } });
    expect(engine.listUpcomingReminders(new Date(), 168)).toEqual([]);
    engine.dispatchDueReminders(new Date());
    expect(engine.listUpcomingReminders(new Date(), 168)).toEqual([]);
  });

  it('a button on one device replays on another for the same firing', async () => {
    const { engine } = await setup();
    engine.dispatchDueReminders(new Date(base));
    expect(await engine.runReminderAction('r_push0001', iso(base), 'done', new Date(base))).toEqual({ result: 'acknowledged' });
    expect(await engine.runPushAction(1, 'done', new Date(base))).toEqual({ result: 'acknowledged' });
    expect(await engine.runReminderAction('r_push0001', iso(base + minute), 'done', new Date(base))).toMatchObject({ result: 'unchanged', reason: 'reminder_acknowledged' });
    expect(await engine.runReminderAction('r_nothere1', iso(base), 'done', new Date(base))).toMatchObject({ result: 'unchanged', reason: 'reminder_missing' });
  });
});

describe('capabilities report on the Durable Object backend', () => {
  it.each([
    [true, 'configured'],
    [false, 'unconfigured'],
  ])('reports reminders on and, with keys=%s, Web Push %s', async (webPushConfigured, webPush) => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    const engine = new WorkspaceEngine(driver, { webPushConfigured });
    expect(await engine.callFoundationTool('get_capabilities', {})).toMatchObject({
      features: { reminders: true },
      delivery: { inbox: 'available', webPush, backgroundEnabled: true },
    });
  });

  it('reports background delivery off during maintenance', async () => {
    const driver = new NodeSqlDriver();
    applyWorkspaceMigrations(driver);
    const engine = new WorkspaceEngine(driver, { maintenance: true });
    expect(await engine.callFoundationTool('get_capabilities', {})).toMatchObject({ delivery: { backgroundEnabled: false } });
  });

  it('treats a key that cannot be decoded as no push, without throwing', () => {
    const bad = { kty: 'EC', crv: 'P-256', d: 'AA', x: '!!', y: '!!' };
    expect(readPushConfig({ VAPID_PRIVATE_KEY: JSON.stringify(bad), VAPID_SUBJECT: 'https://alongside.invalid' })).toBeNull();
    const short = { kty: 'EC', crv: 'P-256', d: 'AA', x: 'AA', y: 'AA' };
    expect(readPushConfig({ VAPID_PRIVATE_KEY: JSON.stringify(short), VAPID_SUBJECT: 'https://alongside.invalid' })).toBeNull();
    expect(readPushConfig({ VAPID_PRIVATE_KEY: 'null', VAPID_SUBJECT: 'https://alongside.invalid' })).toBeNull();
  });
});
