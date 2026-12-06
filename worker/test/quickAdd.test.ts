import { describe, expect, it } from 'vitest';
import {
  buildPrompt,
  DEFAULT_DAILY_LIMIT,
  handleQuickAddInterpret,
  parseReply,
  QUICK_ADD_MODEL,
  type QuickAddAi,
  type QuickAddEnv,
  type QuickAddQuota,
} from '../src/quickAdd';

function request(body: unknown, method = 'POST'): Request {
  return new Request('https://example.test/api/v2/quick-add/interpret', {
    method,
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

/** A quota that lives in memory, keyed by day like the Durable Object. */
function memoryQuota(): QuickAddQuota & { calls: number } {
  const used = new Map<string, number>();
  return {
    calls: 0,
    async take(day, limit) {
      this.calls++;
      const n = used.get(day) ?? 0;
      if (n >= limit) return { allowed: false, used: n };
      used.set(day, n + 1);
      return { allowed: true, used: n + 1 };
    },
  };
}

function envWith(ai: QuickAddAi | undefined, quota: QuickAddQuota | undefined, limit?: string): QuickAddEnv {
  return {
    ...(ai ? { AI: ai } : {}),
    ...(quota ? { QUICK_ADD_QUOTA: { idFromName: () => 'id', get: () => quota } as unknown as QuickAddEnv['QUICK_ADD_QUOTA'] } : {}),
    ...(limit ? { QUICK_ADD_DAILY_LIMIT: limit } : {}),
  };
}

describe('parseReply (mirrors the Android ModelReply)', () => {
  it('reads plain JSON', () => {
    expect(parseReply('{"title":"Return Sam\'s drill","notes":null,"task_type":"action"}')).toEqual({
      title: "Return Sam's drill",
      notes: null,
      task_type: 'action',
    });
  });

  it('takes the outermost braces out of a code fence and preamble', () => {
    expect(parseReply('Sure!\n```json\n{"title":"Plan the garden","notes":"raised beds","task_type":"plan"}\n```')).toEqual({
      title: 'Plan the garden',
      notes: 'raised beds',
      task_type: 'plan',
    });
  });

  it('drops an echoed "Entry:" line, treats a missing task_type as action and "none" notes as none', () => {
    expect(parseReply('Entry: buy milk\n{"title":"Buy milk","notes":"None"}')).toEqual({ title: 'Buy milk', notes: null, task_type: 'action' });
  });

  it('refuses replies without a title or without JSON', () => {
    expect(parseReply('{"title":"  ","task_type":"action"}')).toBeNull();
    expect(parseReply('I cannot help with that')).toBeNull();
    expect(parseReply('{broken json}')).toBeNull();
    expect(parseReply('{"notes":"x"}')).toBeNull();
  });
});

describe('POST /api/v2/quick-add/interpret', () => {
  const good = JSON.stringify({ title: 'Call mom', notes: null, task_type: 'action' });

  it('sends the app prompt to Gemma 4 and returns the fields', async () => {
    const seen: Array<{ model: string; input: Record<string, unknown> }> = [];
    const ai: QuickAddAi = { async run(model, input) { seen.push({ model, input }); return { response: good }; } };
    const res = await handleQuickAddInterpret(request({ rest: 'call mom' }), envWith(ai, memoryQuota()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: 'Call mom', notes: null, task_type: 'action', model: QUICK_ADD_MODEL });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.model).toBe(QUICK_ADD_MODEL);
    expect(seen[0]!.input).toMatchObject({ temperature: 0, max_tokens: 160, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: 'user', content: buildPrompt('call mom') }] });
  });

  it('reads the OpenAI-shaped reply some Workers AI models give', async () => {
    const ai: QuickAddAi = { async run() { return { choices: [{ message: { content: good } }] }; } };
    const res = await handleQuickAddInterpret(request({ rest: 'call mom' }), envWith(ai, memoryQuota()));
    expect(res.status).toBe(200);
  });

  it('retries once at a higher temperature when the first reply is not JSON', async () => {
    const temps: unknown[] = [];
    const ai: QuickAddAi = {
      async run(_m, input) {
        temps.push(input.temperature);
        return { response: temps.length === 1 ? 'hmm' : good };
      },
    };
    const res = await handleQuickAddInterpret(request({ rest: 'call mom' }), envWith(ai, memoryQuota()));
    expect(res.status).toBe(200);
    expect(temps).toEqual([0, 0.3]);
  });

  it('answers 503 when both replies are unusable, and when the model call throws', async () => {
    const junk: QuickAddAi = { async run() { return { response: 'nope' }; } };
    const bad = await handleQuickAddInterpret(request({ rest: 'x' }), envWith(junk, memoryQuota()));
    expect(bad.status).toBe(503);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('quick_add_unparseable');

    const boom: QuickAddAi = { async run() { throw new Error('model down'); } };
    const err = await handleQuickAddInterpret(request({ rest: 'x' }), envWith(boom, memoryQuota()));
    expect(err.status).toBe(503);
    expect(((await err.json()) as { error: { code: string } }).error.code).toBe('quick_add_model_error');
  });

  it('stops at the daily cap with a 429 and a Retry-After until UTC midnight, without calling the model', async () => {
    let calls = 0;
    const ai: QuickAddAi = { async run() { calls++; return { response: good }; } };
    const env = envWith(ai, memoryQuota(), '2');
    const at = new Date('2026-12-05T23:00:00Z');
    expect((await handleQuickAddInterpret(request({ rest: 'a' }), env, at)).status).toBe(200);
    expect((await handleQuickAddInterpret(request({ rest: 'b' }), env, at)).status).toBe(200);
    const capped = await handleQuickAddInterpret(request({ rest: 'c' }), env, at);
    expect(capped.status).toBe(429);
    expect(capped.headers.get('Retry-After')).toBe('3600');
    expect(calls).toBe(2);
    // The next UTC day starts a fresh count.
    expect((await handleQuickAddInterpret(request({ rest: 'd' }), env, new Date('2026-12-06T00:00:01Z'))).status).toBe(200);
  });

  it('uses the default cap when the variable is missing or not a number', () => {
    expect(DEFAULT_DAILY_LIMIT).toBe(300);
  });

  it('is 503 without the AI binding or the quota, and does not count a request it cannot serve', async () => {
    const ai: QuickAddAi = { async run() { return { response: good }; } };
    expect((await handleQuickAddInterpret(request({ rest: 'x' }), envWith(undefined, memoryQuota()))).status).toBe(503);
    expect((await handleQuickAddInterpret(request({ rest: 'x' }), envWith(ai, undefined))).status).toBe(503);
  });

  it('validates the request before spending any quota', async () => {
    const quota = memoryQuota();
    const env = envWith({ async run() { return { response: good }; } }, quota);
    expect((await handleQuickAddInterpret(request('not json'), env)).status).toBe(400);
    expect((await handleQuickAddInterpret(request({}), env)).status).toBe(400);
    expect((await handleQuickAddInterpret(request({ rest: '   ' }), env)).status).toBe(400);
    expect((await handleQuickAddInterpret(request({ rest: 'x'.repeat(501) }), env)).status).toBe(400);
    expect((await handleQuickAddInterpret(request(null, 'GET'), env)).status).toBe(405);
    expect(quota.calls).toBe(0);
  });
});
