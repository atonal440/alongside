# Quick-add interpretation (`worker/src/quickAdd.ts`)

`POST /api/v2/quick-add/interpret` turns the part of a quick-add entry that the parser did not claim into a title, notes
and task type with Workers AI. Dates, times and recurrence stay with the shared parser (`quickadd/`, run on the client);
the model never sees them.

- Request: `{ "rest": "..." }`, non-empty, at most 500 characters. Owner token required, like the rest of `/api/`.
- Response `200`: `{ "title", "notes" (string or null), "task_type" ("action" or "plan"), "model", "millis" }`.
- Model: `@cf/google/gemma-4-26b-a4b-it`, called with thinking off (`chat_template_kwargs.enable_thinking: false`; with it on, thinking uses up the 160-token limit and no reply comes back) (chosen from the scoring in `scripts/llm-lab`; Gemma 4 led on title, task type
  and notes). The prompt is the Android app's `QuickAddPrompt`, and `parseReply` mirrors its lenient `ModelReply.parse`,
  so one entry reads the same on both clients. A reply that is not usable JSON is retried once at temperature 0.3.
- Failures are meant to fall back to the parser's own result, never to block capture: `503` (`quick_add_unavailable`
  when the `AI` binding or quota object is missing, `quick_add_model_error`, `quick_add_unparseable`), `429`
  (`quick_add_daily_cap`, with `Retry-After` to UTC midnight), `400` for a bad body.
- Daily cap: `QuickAddQuotaDO` (one object, named `global`) counts interpretations per UTC day; the limit is
  `QUICK_ADD_DAILY_LIMIT` (default and `wrangler.toml` value 300). A capture costs roughly 2 to 4 neurons, so 300 a day is
  about a tenth of Workers AI's free 10,000 neurons per day, which reset at the same UTC midnight.
- Bindings: `[ai]` as `AI`, the `QUICK_ADD_QUOTA` Durable Object (migration `v2`). The AI binding is remote-only, so the
  Workers-pool tests set `remoteBindings: false` and inject a fake instead of logging in.
- Local dev: the AI binding is remote-only, and plain `wrangler dev` tries to log in to Cloudflare for it. `npm run dev` and
  the e2e stack use `wrangler dev --local`, where the binding is unavailable and the endpoint answers `503`
  (`quick_add_unavailable`), which is the fallback path clients already handle.
