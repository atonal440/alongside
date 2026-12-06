import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker, { type Env } from '../../src/index';

const AUTH_TOKEN = 'workers-test-token';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return { ...(env as unknown as Env), AUTH_TOKEN, STORAGE_BACKEND: 'do', MAINTENANCE_READ_ONLY: 'false', ...overrides };
}

function interpret(e: Env, headers: Record<string, string> = { Authorization: `Bearer ${AUTH_TOKEN}` }): Promise<Response> {
  return worker.fetch(
    new Request('https://example.test/api/v2/quick-add/interpret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ rest: 'call mom' }),
    }),
    e,
  );
}

describe('quick-add interpret route and its quota Durable Object', () => {
  it('needs the owner token', async () => {
    expect((await interpret(makeEnv(), {})).status).toBe(401);
  });

  it('counts per day in the Durable Object and refuses past the cap', async () => {
    const ai = { async run() { return { response: '{"title":"Call mom","notes":null,"task_type":"action"}' }; } };
    const e = makeEnv({ AI: ai, QUICK_ADD_DAILY_LIMIT: '2' });
    expect((await interpret(e)).status).toBe(200);
    expect((await interpret(e)).status).toBe(200);
    const third = await interpret(e);
    expect(third.status).toBe(429);
    expect(third.headers.get('Retry-After')).toMatch(/^\d+$/);
  });
});
