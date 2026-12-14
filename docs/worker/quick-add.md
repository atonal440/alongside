# Quick-add interpretation (`worker/src/quickAdd.ts`)

`POST /api/v2/quick-add/interpret` turns the leftover text that a client's quick-add parser did not claim into `{ title, notes, task_type, model, millis }` via Workers AI. Dates, times, and recurrence stay on the client (`shared/quickadd/parser.ts` in the PWA, `QuickAddParser.kt` on Android); the model never sees them.

- **Request:** `{ "rest": "..." }` (trimmed non-empty string, up to `500` characters).
- **Model:** `@cf/google/gemma-4-26b-a4b-it` with `chat_template_kwargs: { enable_thinking: false }`. The prompt and lenient outermost-brace JSON reader (`parseReply`) mirror Android's `OnDeviceQuickAdd.kt`. Retries once at `temperature: 0.3` if temperature `0` returns unparseable output.
- **Daily cap:** Counted per UTC day in `WorkspaceDO`'s `quick_add_quota` SQLite table (`takeQuickAddQuotaSync`, returning `429 quick_add_daily_cap` with `Retry-After` once spent; configured via `QUICK_ADD_DAILY_LIMIT`, default `300`, well inside Workers AI's 10,000-neuron daily free tier). Historical migration `v3` removed the old separate `QuickAddQuotaDO`.
- **Degradation:** Any missing binding, model error, or quota block returns a structured non-2xx (`400`, `429`, `503`) so clients fall back cleanly to their local parsed title/date.
- **Bindings & testing:** Uses `[ai]` (`AI`) from `wrangler.toml`; the Workers-pool test suite runs with `remoteBindings: false` and injects a mock `env.AI`.
