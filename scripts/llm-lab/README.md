# On-device quick-add lab

A desktop stand-in for what a phone can do offline, used to design natural-language task entry. It is a lab, not product code: the shipped pieces are the Kotlin parser and the Prompt API wrapper in `app/` (see `docs/android/overview.md`).

Models and binaries stay out of the repo. By default they live in `~/ai` (`ALONGSIDE_AI_DIR` overrides it): a llama.cpp build in `llama.cpp/` (CPU) or `llama.cpp-cuda/`, and GGUF files in `models/` (Gemma 3n E2B `Q4_0` as the Gemini Nano stand-in, Gemma 3 1B `Q4_K_M` as a pessimistic bound).

| File | What it is |
| --- | --- |
| `run.mjs` | Scores model strategies (one grammar-constrained JSON call, one unconstrained call with a retry, one question per field) on title, recurrence, kind and notes |
| `cases.json`, `cases-hard.json` | Inputs with expected non-date fields for `run.mjs` |
| `shared/quickadd/quickadd-parse-cases.json` | The quick-add parsers' shared spec table (TypeScript and Kotlin); `LLM_PREPASS=1` reads each entry's leftover text and repeat from it |
| `prompt.txt`, `fields.txt` | The prompt pieces `run.mjs` assembles |

```sh
# parser in front of the model, on the GPU (timings then say nothing about a phone)
LLM_PREPASS=1 LLM_BUILD=llama.cpp-cuda LLM_NGL=99 node scripts/llm-lab/run.mjs gemma-3n-E2B-it-Q4_0.gguf scripts/llm-lab/cases-hard.json
```

Other knobs: `LLM_MODES=json,free,split`, `LLM_CTX`, `LLM_THREADS`. Scores use a strict word-match for titles, so read the failures, not only the totals. The app's prompt (`QuickAddPrompt`) is a leaner variant of the lab's (no recurrence field, since the parser owns it) and has not been scored here.

## Scoring Workers AI models (for a web quick-add)

`run.mjs` can score models on Cloudflare Workers AI instead of llama.cpp, to choose the model a web quick-add would call from the Worker. It uses Cloudflare's REST API and needs no local binaries:

```sh
export CLOUDFLARE_ACCOUNT_ID=...   # dashboard > Workers & Pages > account ID
export CLOUDFLARE_API_TOKEN=...    # a token with the "Workers AI" read/run permission; never commit it
LLM_BACKEND=workers-ai LLM_PREPASS=1 node scripts/llm-lab/run.mjs @cf/google/gemma-4-26b-a4b-it scripts/llm-lab/cases-hard.json
```

In PowerShell, quote the model name, because a bare `@` means something else there:

```powershell
$env:CLOUDFLARE_ACCOUNT_ID = '...'
$env:CLOUDFLARE_API_TOKEN = Read-Host 'API token' -MaskInput   # PowerShell 7.1+; keeps the token out of history
$env:LLM_BACKEND = 'workers-ai'; $env:LLM_PREPASS = '1'
node scripts/llm-lab/run.mjs '@cf/google/gemma-4-26b-a4b-it' scripts/llm-lab/cases-hard.json
```

Gemma 4 is called with thinking turned off (`chat_template_kwargs: { enable_thinking: false }`). With it on, the thinking uses up the 160-token reply limit and every reply is empty, so anything else calling the model with a small limit needs the same setting. It also tends to repeat the example's `Entry:` line before its JSON in `free` mode; the script drops that before parsing.

Modes default to `app,free`. `app` sends the exact prompt the Android app sends (`QuickAddPrompt`), with the same single retry, and ignores recurrence (the parser owns it); `free` is the lab's own prompt. `LLM_PREPASS=1` feeds the model the parser's leftover text, as the app does. After the table it prints tokens used and an estimate of neurons for the run (the free allowance is 10,000 a day; a run of 30 cases is a few hundred at most). Candidates to compare:

```sh
for m in @cf/google/gemma-4-26b-a4b-it @cf/meta/llama-3.1-8b-instruct-fp8-fast @cf/meta/llama-3.2-3b-instruct @cf/openai/gpt-oss-20b; do
  LLM_BACKEND=workers-ai LLM_PREPASS=1 node scripts/llm-lab/run.mjs $m scripts/llm-lab/cases-hard.json
done
```

Other knobs: `LLM_DELAY_MS` between calls, `LLM_NEURON_RATES=<input>,<output>` (per million tokens) for a model not in the script's table. Timings include network time, so read them as web latency, not phone latency. Scores use the same strict title match as the local runs: read the failures, not only the totals.
