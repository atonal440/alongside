// Prompt lab for on-device task entry. Starts llama-server (CPU, small context, greedy)
// to approximate what a phone's small local model can do, and scores three strategies
// on the non-date fields (dates are meant to be resolved in code, not by the model):
//   json   one prompt, grammar-constrained JSON       (llama.cpp only; not available on phones)
//   free   one prompt, schema in the prompt text, parse + one retry   (like the ML Kit Prompt API)
//   split  one short question per field, plain text answers
// Models and binaries live outside the repo: $ALONGSIDE_AI_DIR (default ~/ai).
//   node scripts/llm-lab/run.mjs [model-file] [cases.json]
// Env: LLM_MODES=json,free,split,app  LLM_CTX=2048  LLM_THREADS=6  LLM_NGL=0
//   Cloudflare Workers AI instead of llama.cpp (what a web quick-add would call; see README):
//   LLM_BACKEND=workers-ai CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/llm-lab/run.mjs @cf/google/gemma-4-26b-a4b-it cases-hard.json
//   GPU: LLM_BUILD=llama.cpp-cuda LLM_NGL=99 (timings then say nothing about a phone)
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// LLM_PREPASS=1 reads each entry's cut-out text and repeat from the parser's spec table (the Kotlin parser is the only
// implementation), so entries that are not in that table are sent to the model whole.
const specFile = join(here, '..', '..', 'app', 'app', 'src', 'test', 'resources', 'quickadd-parse-cases.json');
const spec = new Map(JSON.parse(readFileSync(specFile, 'utf8')).cases.map((c) => [c.in, c]));
const preParsed = (input) => { const c = spec.get(input); return c ? { rest: c.rest, recurrence: c.recurrence } : null; };
const root = process.env.ALONGSIDE_AI_DIR ?? join(homedir(), 'ai');
const workersAi = process.env.LLM_BACKEND === 'workers-ai';
const modelName = process.argv[2] ?? (workersAi ? '@cf/google/gemma-4-26b-a4b-it' : 'gemma-3n-E2B-it-Q4_0.gguf');
const model = join(root, 'models', modelName);
const cases = JSON.parse(readFileSync(process.argv[3] ?? join(here, 'cases.json'), 'utf8'));
const server = join(root, process.env.LLM_BUILD ?? 'llama.cpp', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
const port = 8099, threads = process.env.LLM_THREADS ?? '6', ctx = process.env.LLM_CTX ?? '2048';
const modes = (process.env.LLM_MODES ?? (workersAi ? 'app,free' : 'json,free,split')).split(',');
const prepass = process.env.LLM_PREPASS === '1';
if (!workersAi && (!existsSync(model) || !existsSync(server))) throw new Error(`missing ${model} or ${server}`);
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID, apiToken = process.env.CLOUDFLARE_API_TOKEN;
if (workersAi && (!accountId || !apiToken)) throw new Error('LLM_BACKEND=workers-ai needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Workers AI read/run permission)');
// Neurons per million tokens (input, output) from developers.cloudflare.com/workers-ai/platform/pricing, 2026-12-03.
// Override for a model not listed: LLM_NEURON_RATES=<input>,<output>. The free allowance is 10,000 neurons a day.
const NEURON_RATES = {
  '@cf/ibm-granite/granite-4.0-h-micro': [1542, 10158],
  '@cf/meta/llama-3.2-1b-instruct': [2457, 18252],
  '@cf/meta/llama-3.2-3b-instruct': [4625, 30475],
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': [4119, 34868],
  '@cf/google/gemma-4-26b-a4b-it': [9091, 27273],
  '@cf/openai/gpt-oss-20b': [18182, 27273],
  '@cf/google/gemma-3-12b-it': [31371, 50560],
};
const rates = process.env.LLM_NEURON_RATES ? process.env.LLM_NEURON_RATES.split(',').map(Number) : NEURON_RATES[modelName];
const usage = { prompt: 0, completion: 0, errors: 0 };
const delayMs = Number(process.env.LLM_DELAY_MS ?? 0);

const schema = {
  type: 'object', additionalProperties: false,
  required: ['title', 'recurrence', 'notes', 'task_type'],
  properties: {
    title: { type: 'string' },
    recurrence: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
    task_type: { enum: ['action', 'plan'] },
  },
};

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const header = readFileSync(join(here, 'prompt.txt'), 'utf8')
  .replace('{{now}}', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`)
  .replace('{{weekday}}', now.toLocaleDateString('en-US', { weekday: 'long' }))
  .replace('{{tz}}', Intl.DateTimeFormat().resolvedOptions().timeZone);
const fieldHelp = readFileSync(join(here, 'fields.txt'), 'utf8');

const questions = {
  title: 'Reply with only the short imperative task title, leaving out any date or time words.',
  recurrence: 'Does this task repeat? Reply with only an iCalendar RRULE such as FREQ=WEEKLY;BYDAY=MO, or the word none.',
  task_type: 'Is this one thing to do ("action") or a goal that needs breaking into steps ("plan")? Reply with only action or plan.',
  notes: 'Is there extra detail that does not belong in the title? Reply with only that detail, or the word none.',
};

const proc = workersAi ? null : spawn(server, ['-m', model, '--port', String(port), '-c', ctx, '-t', threads,
  '-ngl', process.env.LLM_NGL ?? '0', '--no-webui'], { stdio: 'ignore' });
const stop = () => proc?.kill();
process.on('exit', stop);

// Gemma 4 thinks by default, and the thinking uses up max_tokens before any reply text, so every answer comes back empty.
// A web quick-add calling it from the Worker needs the same switch.
const workersAiParams = modelName.includes('gemma-4') ? { chat_template_kwargs: { enable_thinking: false } } : {};

// Cloudflare's REST endpoint. Text models answer {result: {response, usage}}; the OpenAI-shaped ones {result: {choices}}.
async function chatWorkersAi(messages, extra) {
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const res = await fetch(`${process.env.CLOUDFLARE_API_BASE ?? 'https://api.cloudflare.com/client/v4'}/accounts/${accountId}/ai/run/${modelName}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ temperature: 0, max_tokens: 160, messages, ...workersAiParams, ...extra }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) { usage.errors++; throw new Error(`Workers AI ${res.status}: ${JSON.stringify(body.errors ?? body).slice(0, 200)}`); }
  const r = body.result ?? {};
  usage.prompt += r.usage?.prompt_tokens ?? 0; usage.completion += r.usage?.completion_tokens ?? 0;
  const out = r.response ?? r.choices?.[0]?.message?.content ?? '';
  return typeof out === 'string' ? out : JSON.stringify(out);
}

const chat = async (messages, extra = {}) => workersAi ? chatWorkersAi(messages, extra) : (await (await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ temperature: 0, max_tokens: 160, messages, ...extra }),
})).json()).choices?.[0]?.message?.content ?? '';

const clean = (s) => s.trim().replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
const noneish = (s) => s == null || /^(none|null|n\/a|no|)\.?$/i.test(String(s).trim());

// Some Workers AI models (Gemma 4) copy the example's "Entry: ..." line in front of the JSON; drop it before parsing.
const dropEcho = (s) => (workersAi ? s.replace(/^Entry:[^{]*(?=\{)/, '') : s);

function parseJson(text) {
  let o; try { o = JSON.parse(dropEcho(clean(text))); } catch { return null; }
  if (!o || typeof o.title !== 'string' || !o.title || !['action', 'plan'].includes(o.task_type)) return null;
  return { title: o.title, recurrence: noneish(o.recurrence) ? null : o.recurrence, notes: noneish(o.notes) ? null : o.notes, task_type: o.task_type };
}

// Mirrors ModelReply.parse in OnDeviceQuickAdd.kt, so the app mode scores replies the way the app reads them: outermost
// braces (prose or a code fence around the JSON is fine), a missing task_type means action, "none"/"null" notes mean none.
function parseAppReply(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let o; try { o = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  const str = (k) => (typeof o?.[k] === 'string' ? o[k].trim() : null);
  const title = str('title');
  if (!title) return null;
  const notes = str('notes');
  return { title, recurrence: null, notes: notes && !/^(none|null)$/i.test(notes) ? notes : null, task_type: /^plan$/i.test(str('task_type') ?? '') ? 'plan' : 'action' };
}

const strategies = {
  async json(input) {
    const text = await chat([{ role: 'system', content: `${header}${fieldHelp}\nReply with JSON only.` }, { role: 'user', content: input }],
      { response_format: { type: 'json_schema', json_schema: { name: 'task', strict: true, schema } } });
    return { value: parseJson(text), calls: 1, raw: text };
  },
  // The exact prompt the Android app sends (QuickAddPrompt.build in OnDeviceQuickAdd.kt), as one user turn, retried once
  // like the app, and reads the reply with the app's lenient parser (parseAppReply). It has no recurrence field: the parser owns that, so scoring ignores recurrence for this mode.
  async app(input) {
    const prompt = `You turn one line of casual speech into a task for a task manager.
Dates, times and repeats are handled elsewhere, so ignore them.

Fields:
- title: short imperative phrase.
- notes: extra detail that does not belong in the title, otherwise null.
- task_type: "plan" if the task is a goal that needs breaking down, otherwise "action".

Reply with a single JSON object and nothing else, like this:
Entry: return Sam's drill
{"title":"Return Sam's drill","notes":null,"task_type":"action"}

Entry: ${input}`;
    let text = await chat([{ role: 'user', content: prompt }]), v = parseAppReply(text), calls = 1;
    if (!v) { text = await chat([{ role: 'user', content: prompt }], { temperature: 0.3 }); v = parseAppReply(text); calls++; }
    return { value: v, calls, raw: text };
  },
  async free(input) {
    // An example, not the raw schema: small models tend to echo a schema back instead of filling it in.
    const sys = `${header}${fieldHelp}\nReply with a single JSON object and nothing else, like this:\n`
      + `Entry: return Sam's drill\n{"title":"Return Sam's drill","recurrence":null,"notes":null,"task_type":"action"}`;
    let text = await chat([{ role: 'system', content: sys }, { role: 'user', content: input }]), v = parseJson(text), calls = 1;
    if (!v) { text = await chat([{ role: 'system', content: sys }, { role: 'user', content: input }]); v = parseJson(text); calls++; }
    return { value: v, calls, raw: text };
  },
  async split(input) {
    const out = {}; let raw = '';
    for (const [k, q] of Object.entries(questions)) {
      // Same system + entry first so the server's prompt cache covers the shared prefix.
      const a = clean(await chat([{ role: 'system', content: header + fieldHelp },
        { role: 'user', content: `Task entry: ${input}\n\n${q}` }], { max_tokens: 40 })).split('\n')[0].replace(/^"|"$/g, '');
      out[k] = a; raw += `${k}=${a} | `;
    }
    const tt = /plan/i.test(out.task_type) ? 'plan' : 'action';
    return { value: out.title ? { title: out.title, recurrence: noneish(out.recurrence) ? null : out.recurrence.replace(/^RRULE:/i, ''), notes: noneish(out.notes) ? null : out.notes, task_type: tt } : null, calls: 4, raw };
  },
};

const canonRule = (r) => r == null ? null : r.replace(/^RRULE:/i, '').toUpperCase().split(';').filter(Boolean)
  .map((p) => { const [k, v = ''] = p.split('='); return k === 'BYDAY' ? `${k}=${v.split(',').sort()}` : p; }).sort().join(';');
const words = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);

function score(v, c, mode) {
  if (!v) return { title: 0, recurrence: 0, task_type: 0, notes: 0 };
  const tw = words(v.title);
  return {
    title: c.title.every((w) => tw.includes(w)) && tw.length <= c.title.length + 2 ? 1 : 0,
    recurrence: mode === 'app' /* not scored: the parser owns recurrence */ || canonRule(v.recurrence) === canonRule(c.recurrence) ? 1 : 0,
    task_type: v.task_type === c.task_type ? 1 : 0,
    notes: (v.notes != null) === c.notes ? 1 : 0,
  };
}

try {
  for (let i = 0; !workersAi && i < 300; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(workersAi ? `workers-ai model=${modelName} cases=${cases.length}\n` : `model=${modelName} ctx=${ctx} threads=${threads} ngl=${process.env.LLM_NGL ?? 0} cases=${cases.length}\n`);
  const summary = [];
  for (const mode of modes) {
    const tot = { title: 0, recurrence: 0, task_type: 0, notes: 0 }; let unparsed = 0, ms = 0, calls = 0;
    console.log(`=== ${mode}`);
    for (const c of cases) {
      const t0 = performance.now();
      // LLM_PREPASS=1: the deterministic parser takes dates and recurrence out first; the model sees the rest.
      const pre = prepass ? preParsed(c.in) : null;
      const r = await strategies[mode](pre ? pre.rest : c.in);
      if (pre && r.value) r.value.recurrence = pre.recurrence;
      ms += performance.now() - t0; calls += r.calls;
      const s = score(r.value, c, mode);
      if (!r.value) unparsed++;
      for (const k in s) tot[k] += s[k];
      const bad = Object.keys(s).filter((k) => !s[k]);
      if (bad.length) console.log(`  ${c.in}\n    wrong: ${bad.join(',')}  got ${r.value ? JSON.stringify(r.value) : 'UNPARSEABLE ' + r.raw.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
    const n = cases.length;
    summary.push({ mode, ...Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, mode === 'app' && k === 'recurrence' ? 'n/a' : `${v}/${n}`])), unparsed, 'ms/entry': Math.round(ms / n), 'calls/entry': +(calls / n).toFixed(1) });
    console.log();
  }
  console.table(summary);
  if (workersAi) {
    const neurons = rates ? (usage.prompt * rates[0] + usage.completion * rates[1]) / 1e6 : null;
    console.log(`tokens in=${usage.prompt} out=${usage.completion} errors=${usage.errors}`
      + (neurons == null ? ' (no neuron rates for this model: set LLM_NEURON_RATES=<in>,<out> per million tokens)' : `; about ${neurons.toFixed(1)} neurons this run, ${(neurons / Math.max(1, summary.reduce((n, x) => n + x['calls/entry'] * cases.length, 0))).toFixed(2)} per call (free allowance: 10,000 a day)`));
  }
} finally { stop(); }
