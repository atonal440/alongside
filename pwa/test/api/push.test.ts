import { afterEach, describe, expect, it } from 'vitest';
import { enrollPushSubscription, getPushServerConfig, getPushStatus, sendTestPush } from '../../src/api/push';
import { keyBytes, sameKey } from '../../src/domain/pushEnrollment';

const config = { apiBase: 'https://worker.test', authToken: 'tok' };
const original = globalThis.fetch;
const key = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';

function answer(body: unknown, status = 200): void {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => { globalThis.fetch = original; });

describe('push API parsing', () => {
  it('accepts the two config shapes and rejects anything else', async () => {
    answer({ enabled: true, publicKey: key });
    expect(await getPushServerConfig(config)).toEqual({ enabled: true, publicKey: key });
    answer({ enabled: false, publicKey: null });
    expect(await getPushServerConfig(config)).toEqual({ enabled: false, publicKey: null });
    answer({ enabled: true, publicKey: 42 });
    await expect(getPushServerConfig(config)).rejects.toThrow('unexpected answer');
    answer({ enabled: true, publicKey: null });
    await expect(getPushServerConfig(config)).rejects.toThrow('unexpected answer');
  });

  it('parses status, enroll and test answers', async () => {
    answer({ enrolled: false, disabled_reason: 'push service answered 410' });
    expect(await getPushStatus(config, 'https://push.test/x')).toEqual({ enrolled: false, disabled_reason: 'push service answered 410' });
    answer({ id: 'ps_abc', label: 'Android Chrome', created_at: '2026-12-07T00:00:00Z' });
    expect(await enrollPushSubscription(config, { endpoint: 'https://push.test/x', keys: { p256dh: key, auth: 'abc' } }, 'Android Chrome')).toMatchObject({ id: 'ps_abc' });
    answer({ result: 'gone', status: 410 });
    expect(await sendTestPush(config, 'https://push.test/x')).toEqual({ result: 'gone', status: 410 });
    answer({ result: 'maybe', status: 200 });
    await expect(sendTestPush(config, 'https://push.test/x')).rejects.toThrow('unexpected answer');
  });

  it('turns a worker error body into its message', async () => {
    answer({ contractVersion: 2, error: { code: 'unsupported', message: 'Push is not configured on this server.' } }, 501);
    await expect(getPushServerConfig(config)).rejects.toThrow('Push is not configured on this server.');
    answer({ error: 'Unauthorized' }, 401);
    await expect(getPushServerConfig(config)).rejects.toThrow('Unauthorized');
  });
});

describe('subscription key comparison', () => {
  it('matches a subscription made with the same key only', () => {
    const bytes = keyBytes(key);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
    expect(sameKey(bytes.buffer, key)).toBe(true);
    expect(sameKey(keyBytes(key.replace(/^BN/, 'BO')).buffer, key)).toBe(false);
    expect(sameKey(null, key)).toBe(false);
  });
});
