import { DurableObject } from 'cloudflare:workers';

/**
 * Quick-add interpretation: the parser (shared Kotlin, run on the client) has already cut the dates, times and
 * repeats out of the text; this turns what is left into a title, notes and a task type with Workers AI. The
 * prompt and the lenient reply reader are the Android app's (QuickAddPrompt and ModelReply in OnDeviceQuickAdd.kt),
 * so the same entry reads the same way on either client.
 */

export const QUICK_ADD_MODEL = '@cf/google/gemma-4-26b-a4b-it';
/** Interpretations per UTC day (Workers AI's free allowance also resets at 00:00 UTC). Each costs a few neurons. */
export const DEFAULT_DAILY_LIMIT = 300;
const MAX_INPUT_CHARS = 500;

export interface QuickAddAi {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface QuickAddQuota {
  take(day: string, limit: number): Promise<{ allowed: boolean; used: number }>;
}

export interface QuickAddEnv {
  AI?: QuickAddAi;
  QUICK_ADD_QUOTA?: DurableObjectNamespace<QuickAddQuotaDO>;
  QUICK_ADD_DAILY_LIMIT?: string;
}

export interface QuickAddFields {
  title: string;
  notes: string | null;
  task_type: 'action' | 'plan';
}

export function buildPrompt(rest: string): string {
  return `You turn one line of casual speech into a task for a task manager.
Dates, times and repeats are handled elsewhere, so ignore them.

Fields:
- title: short imperative phrase.
- notes: extra detail that does not belong in the title, otherwise null.
- task_type: "plan" if the task is a goal that needs breaking down, otherwise "action".

Reply with a single JSON object and nothing else, like this:
Entry: return Sam's drill
{"title":"Return Sam's drill","notes":null,"task_type":"action"}

Entry: ${rest}`;
}

/** Mirrors ModelReply.parse: outermost braces (prose or a code fence around the JSON is fine), a missing task_type means action. */
export function parseReply(text: string): QuickAddFields | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (obj === null || typeof obj !== 'object') return null;
  const str = (key: string): string | null => {
    const v = (obj as Record<string, unknown>)[key];
    return typeof v === 'string' ? v.trim() : null;
  };
  const title = str('title');
  if (!title) return null;
  const notes = str('notes');
  return {
    title,
    notes: notes && !/^(none|null)$/i.test(notes) ? notes : null,
    task_type: /^plan$/i.test(str('task_type') ?? '') ? 'plan' : 'action',
  };
}

function replyText(result: unknown): string {
  if (typeof result === 'string') return result;
  const r = result as { response?: unknown; choices?: Array<{ message?: { content?: unknown } }> } | null;
  const out = r?.response ?? r?.choices?.[0]?.message?.content ?? '';
  return typeof out === 'string' ? out : JSON.stringify(out);
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function failure(status: number, code: string, message: string, headers?: Record<string, string>): Response {
  return json(status, { error: { code, message, retryable: status !== 400 } }, headers);
}

export function resolveQuota(env: QuickAddEnv): QuickAddQuota | null {
  const ns = env.QUICK_ADD_QUOTA;
  if (!ns) return null;
  return ns.get(ns.idFromName('global'));
}

/**
 * POST /api/v2/quick-add/interpret  { "rest": "..." }
 * -> { title, notes, task_type, model, millis }. Any failure is meant to fall back to the parser's own result:
 * 503 when AI is not configured or errors, 429 once the day's cap is spent.
 */
export async function handleQuickAddInterpret(
  request: Request,
  env: QuickAddEnv,
  now: Date = new Date(),
): Promise<Response> {
  if (request.method !== 'POST') return failure(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failure(400, 'invalid_json', 'The body must be JSON like {"rest":"..."}.');
  }
  const rest = typeof (body as { rest?: unknown } | null)?.rest === 'string' ? (body as { rest: string }).rest.trim() : '';
  if (!rest) return failure(400, 'invalid_request', '"rest" must be a non-empty string.');
  if (rest.length > MAX_INPUT_CHARS) return failure(400, 'too_long', `"rest" is limited to ${MAX_INPUT_CHARS} characters.`);

  const quota = resolveQuota(env);
  if (!env.AI || !quota) return failure(503, 'quick_add_unavailable', 'Quick-add interpretation is not configured.');

  const limit = Number.parseInt(env.QUICK_ADD_DAILY_LIMIT ?? '', 10) || DEFAULT_DAILY_LIMIT;
  const day = now.toISOString().slice(0, 10);
  const taken = await quota.take(day, limit);
  if (!taken.allowed) {
    const tomorrow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return failure(429, 'quick_add_daily_cap', `Today's ${limit} interpretations are used up.`, {
      'Retry-After': String(Math.max(1, Math.ceil((tomorrow - now.getTime()) / 1000))),
    });
  }

  const started = Date.now();
  const prompt = buildPrompt(rest);
  try {
    // Like the app, one retry at a higher temperature when the first reply is not the JSON it asked for.
    for (const temperature of [0, 0.3]) {
      const result = await env.AI.run(QUICK_ADD_MODEL, {
        messages: [{ role: 'user', content: prompt }],
        temperature,
        max_tokens: 160,
        // Gemma 4 thinks by default, and the thinking uses up max_tokens before any reply text (see scripts/llm-lab).
        chat_template_kwargs: { enable_thinking: false },
      });
      const fields = parseReply(replyText(result));
      if (fields) return json(200, { ...fields, model: QUICK_ADD_MODEL, millis: Date.now() - started });
    }
  } catch (e) {
    console.error('quick-add interpret failed', e instanceof Error ? e.message : String(e));
    return failure(503, 'quick_add_model_error', 'The model call failed.');
  }
  return failure(503, 'quick_add_unparseable', 'The model did not reply with the expected JSON.');
}

/** Counts interpretations per UTC day. One instance, named "global"; old days are dropped as new ones arrive. */
export class QuickAddQuotaDO extends DurableObject {
  async take(day: string, limit: number): Promise<{ allowed: boolean; used: number }> {
    const stored = (await this.ctx.storage.get<{ day: string; used: number }>('usage')) ?? { day, used: 0 };
    const used = stored.day === day ? stored.used : 0;
    if (used >= limit) return { allowed: false, used };
    await this.ctx.storage.put('usage', { day, used: used + 1 });
    return { allowed: true, used: used + 1 };
  }
}
