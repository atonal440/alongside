import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker, { type Env } from '../../src/index';
import { pushActionToken, readPushConfig } from '../../src/workspace/pushDelivery';

const AUTH_TOKEN = 'workers-test-token';
const owner = { Authorization: `Bearer ${AUTH_TOKEN}` };

async function vapidEnv(): Promise<Partial<Env>> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey) as JsonWebKey;
  return { VAPID_PRIVATE_KEY: JSON.stringify(jwk), VAPID_SUBJECT: 'https://alongside.invalid' };
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return { ...(env as unknown as Env), AUTH_TOKEN, STORAGE_BACKEND: 'do', MAINTENANCE_READ_ONLY: 'false', ...overrides };
}

function call(e: Env, method: string, path: string, body?: unknown, headers: Record<string, string> = owner): Promise<Response> {
  return worker.fetch(
    new Request(`https://alongside.test${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    e,
  );
}

const subscription = {
  endpoint: 'https://push.example.test/send/abc',
  keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
};

describe('push routes', () => {
  it('reports whether push is set up, and the public key when it is', async () => {
    expect(await (await call(makeEnv(), 'GET', '/api/v2/push/config')).json()).toEqual({ enabled: false, publicKey: null });
    const withKeys = makeEnv(await vapidEnv());
    const config = await (await call(withKeys, 'GET', '/api/v2/push/config')).json() as { enabled: boolean; publicKey: string };
    expect(config).toEqual({ enabled: true, publicKey: readPushConfig(withKeys)!.publicKey });
    expect((await call(withKeys, 'GET', '/api/v2/push/config', undefined, {})).status).toBe(401);
  });

  it('enrolls a browser and lists it without its keys', async () => {
    const e = makeEnv(await vapidEnv());
    const enrolled = await call(e, 'POST', '/api/v2/push/subscriptions', { subscription, label: 'Pixel' });
    expect(enrolled.status).toBe(200);
    expect(await enrolled.json()).toMatchObject({ id: expect.stringMatching(/^ps_/), label: 'Pixel' });
    const listed = await (await call(e, 'GET', '/api/v2/push/subscriptions')).json() as { subscriptions: Record<string, unknown>[] };
    const row = listed.subscriptions.find(item => item.label === 'Pixel')!;
    expect(row).toMatchObject({ endpoint_host: 'push.example.test', api_base: 'https://alongside.test', disabled_at: null });
    expect(row).not.toHaveProperty('auth');
    expect(row).not.toHaveProperty('p256dh');
    expect((await call(e, 'POST', '/api/v2/push/subscriptions', { subscription: { ...subscription, endpoint: 'http://insecure.test/x' } })).status).toBe(400);
    expect(await (await call(e, 'POST', '/api/v2/push/status', { endpoint: subscription.endpoint })).json()).toEqual({ enrolled: true, disabled_reason: null });
    expect(await (await call(e, 'DELETE', '/api/v2/push/subscriptions', { endpoint: subscription.endpoint })).json()).toEqual({ removed: true });
    expect(await (await call(e, 'POST', '/api/v2/push/status', { endpoint: subscription.endpoint })).json()).toEqual({ enrolled: false, disabled_reason: 'unsubscribed' });
  });

  it('refuses enrollment while push is not set up', async () => {
    expect((await call(makeEnv(), 'POST', '/api/v2/push/subscriptions', { subscription })).status).toBe(501);
  });

  it('takes notification actions only with the token for that firing, and without a bearer token', async () => {
    const e = makeEnv(await vapidEnv());
    const config = readPushConfig(e)!;
    const forbidden = await call(e, 'POST', '/api/v2/push/actions', { firingId: 41, action: 'done', token: await pushActionToken(config, 42) }, {});
    expect(forbidden.status).toBe(403);
    const allowed = await call(e, 'POST', '/api/v2/push/actions', { firingId: 41, action: 'done', token: await pushActionToken(config, 41) }, {});
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await allowed.json()).toEqual({ result: 'unchanged', reason: 'firing_missing' });
    expect((await call(makeEnv({ ...(await vapidEnv()), STORAGE_BACKEND: 'd1' }), 'POST', '/api/v2/push/actions', { firingId: 1, action: 'done', token: 'AAAA' }, {})).status).toBe(501);
  });

  it('serves upcoming reminders and takes Android notification actions with the owner token', async () => {
    const e = makeEnv();
    const upcoming = await call(e, 'GET', '/api/v2/reminders/upcoming?hours=24');
    expect(upcoming.status).toBe(200);
    expect(await upcoming.json()).toMatchObject({ items: [] });
    expect((await call(e, 'GET', '/api/v2/reminders/upcoming?hours=0')).status).toBe(400);
    expect((await call(e, 'GET', '/api/v2/reminders/upcoming', undefined, {})).status).toBe(401);
    const acted = await call(e, 'POST', '/api/v2/reminders/actions', { reminderId: 'r_missing1', dueAt: '2026-12-07T09:00:00Z', action: 'snooze' });
    expect(await acted.json()).toEqual({ result: 'unchanged', reason: 'reminder_missing' });
    expect((await call(e, 'POST', '/api/v2/reminders/actions', { reminderId: 'r_missing1', dueAt: 'soon', action: 'snooze' })).status).toBe(400);
  });
});
