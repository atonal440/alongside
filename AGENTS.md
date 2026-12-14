# Alongside Agent Notes

This file is the canonical agent instruction file for Alongside. `CLAUDE.md` intentionally points here so assistant clients share one source of truth instead of maintaining duplicate guidance. See `alongside-design.md` for the full design doc.

## What This Is

Alongside is a lightweight task manager built around conversational workflow. It has three main surfaces:

- A Cloudflare Worker backend: one SQLite-backed Durable Object (`WorkspaceDO`) holds the workspace, behind REST endpoints, MCP tools and OAuth routes.
- A React + Vite + TypeScript PWA that is offline-first and syncs through the worker REST API.
- A Kotlin + Jetpack Compose Android app in `app/` with Glance home-screen widgets, also offline-first over the worker REST API. See `docs/android/overview.md`.

`shared/schema.ts` holds the shared row types; the SQLite DDL lives in `worker/src/workspace/migrations/index.ts`.

## Project Layout

```text
shared/
  schema.ts        Canonical row types (Task, Project, Duty, Reminder, ...)
  types.ts         Shared Task, Project, TaskLink, ActionLog, pending op, and input types
  quickadd/        Quick-add date/time parser and its spec table (shared with the Android Kotlin parser)

worker/
  src/index.ts     Worker entrypoint, routing, CORS, auth dispatch
  src/commands.ts  v2 command/sync REST routes and their tool schemas
  src/foundation.ts Capabilities and time-resolution routes
  src/mcp.ts       MCP JSON-RPC handler and tool definitions
  src/reads.ts     MCP read tools (find, get_context, get_history, describe_commands)
  src/oauth.ts     Single-owner OAuth server for MCP connectors
  src/workspace/   WorkspaceDO, its engine, SQLite migrations, planner/executor, sync, reminders
  wrangler.toml    Worker configuration

pwa/
  src/App.tsx      Top-level app shell and view switching
  src/context/     Reducer and async action creators
  src/idb/         IndexedDB modules
  src/api/         REST client and sync
  src/sync/        Canonical workspace reconciliation and staged pulls
  src/hooks/       App state, sync, history hooks
  src/components/  Layout, common UI, task cards, views
  src/utils/       Queueing, task flow, design helpers, link maps
  src/sw.ts        Workbox service worker

app/               Android app (Gradle project; open in Android Studio)
  app/src/main/java/com/atonal440/alongside/
    data/          v2 REST client, Repository; data/sync/ is the port of the PWA sync engine
    domain/        Task buckets (Board), date labels, time helpers
    ui/            Compose screens, components, theme
    reminders/     Reminder alarms, notifications and their receivers
    widget/        Glance widgets
```

## Local Dev

Use Node.js 22 or newer for local installs and Cloudflare tooling.

From the repo root, use the combined dev runner for day-to-day work:

```sh
npm run dev
```

This starts the worker at `http://127.0.0.1:8787` and the PWA at `http://127.0.0.1:5173`, prefixes both logs in one terminal, and shuts both processes down with `Ctrl-C`.

If a dev process gets detached, use:

```sh
npm run dev:status
npm run dev:stop
```

The runner keeps only transient process state in `.dev/`.

Run the backend and PWA separately only when you need isolated logs or flags.

### Manual Worker Backend

```sh
cd worker
npm install
npm run dev
```

Workspace storage is the `WorkspaceDO` Durable Object; `wrangler dev` creates and migrates it locally, so there is no database to initialize.

The worker starts on `http://127.0.0.1:8787` or `http://localhost:8787`.

Local auth comes from `worker/.dev.vars`. The expected development token is usually:

```text
dev-token-change-me
```

Fresh worker checkouts should copy `worker/.dev.vars.example` to `worker/.dev.vars` so `AUTH_TOKEN=dev-token-change-me` is available locally and the PWA/API calls do not 401.

### Manual PWA

```sh
cd pwa
npm install
npm run dev
```

Vite usually starts on `http://127.0.0.1:5173`.

The PWA does not proxy to the worker. In the browser console for the PWA origin, configure:

```js
localStorage.setItem('alongside_api', 'http://127.0.0.1:8787');
localStorage.setItem('alongside_token', 'dev-token-change-me');
```

Then reload the PWA.

## Key Decisions

- `nanoid` v3 is used in the worker because v3 supports CommonJS, which Wrangler bundles more reliably than v4+ in this project.
- `AUTH_TOKEN` is the owner's single static bearer token and opens everything; the PWA and Android app use it. External MCP connectors (Claude.ai, Gemini) go through the single-owner OAuth server in `worker/src/oauth.ts`: they get their own expiring access tokens, valid for `/mcp` only. See `docs/worker/oauth.md`.
- Recurrence is duty-only. A stored task `recurrence` is legacy data: it is kept as stored, but nothing writes or shows it and completing such a task creates no successor. `SeriesRrule` adds finite bounds and time filters for calendar frequencies; `HOURLY|MINUTELY` accept unfiltered intervals only. It rejects `SECONDLY`, `BYSECOND`, recurrence sets, and exceptions. The precise profile and separate output/search guards live in `docs/shared/parse/recurrence.md`. `COUNT` and `UNTIL` are mutually exclusive; UNTIL is basic UTC datetime text normalized to minute UTC. Zoned series expansion uses deterministic, host-independent `Intl` wall-clock conversion (spring gaps skip, fall folds choose the earliest UTC instant), with a named 10,000-occurrence guard. Duty `dtstart` is always timed — no bare-date/all-day/noon inference.
- New code must not build on legacy or v1 paths. Repeating work is a duty (`duty.create`, `docs/worker/duties.md`); the task verbs and both apps refuse or never write a task `recurrence`. A task's due date target is written with `task.due.set`.
- The MCP endpoint is `/mcp` and expects JSON-RPC POST requests.
- PWA sync is local-first: every user write is queued as a pending op, the UI shows the stored canonical workspace with the queue replayed on top, and the single-flight flush sends ops to the worker in order. Reads come from `pullWorkspace` (snapshot + fixed-watermark deltas); refused ops are retained for review, not dropped. See `docs/pwa/sync/canonical-workspace.md`.
- State management is `useReducer` plus React context. Async ops are plain async functions in `pwa/src/context/actions.ts` that take `dispatch` as a parameter.
- IndexedDB is a module layer, not hooks: pure async I/O functions with no React dependency.
- The service worker uses Workbox through `vite-plugin-pwa` with the `injectManifest` strategy so the app keeps control of service worker logic.
- Shared types live in `shared/types.ts` and are imported in both worker and PWA through the `@shared/*` path alias.

## Verification Commands

Use the narrowest verification command that matches the change.

```sh
# Worker
cd worker
npm run typecheck
npm run test
npm run test:workers     # workerd: Durable Object limits (100 bound parameters, rowsWritten) differ from node:sqlite
wrangler deploy --dry-run

# PWA
cd pwa
npm run typecheck
npm run test
npm run build
```

```sh
# Android (from app/, using Android Studio's bundled JDK as JAVA_HOME)
./gradlew :app:testDebugUnitTest
./gradlew :app:assembleDebug
# Render Android screens to PNGs on the JVM (see docs/android/screenshots.md)
ANDROID_HOME=/opt/android-sdk ./gradlew :app:testDebugUnitTest --tests "*ScreenshotTest*" -Proborazzi.test.record=true  # cloud: see Maven mirror note in the doc
```

Run `wrangler deploy --dry-run` before merging worker changes that touch `wrangler.toml`, `shared/schema.ts`, migrations, or dependencies. It catches bundling/resolution failures typecheck can miss.

## Smoke Tests

With the worker running:

```sh
curl http://127.0.0.1:8787/api/v2/capabilities \
  -H "Authorization: Bearer dev-token-change-me"

curl -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer dev-token-change-me" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Cloudflare Pages Deployment

Build command: `npm run build` from `pwa/`.

Output directory: `pwa/dist`.

## Implementation Conventions

- Use the existing React + reducer pattern in `pwa/src/context/`.
- Keep IndexedDB access in `pwa/src/idb/` as pure async modules, not hooks.
- Keep shared data types in `shared/types.ts` and schema in `shared/schema.ts`.
- Preserve the PWA local-first behavior: write locally first, then flush pending operations to the worker.
- Prefer existing task-flow helpers in `pwa/src/utils/taskFlow.ts` for task-card action logic.
- Prefer existing design helpers in `pwa/src/utils/design.ts` for labels, colors, and sorting.
- Do not introduce a new state library unless the existing reducer/context model is intentionally being replaced.

### PWA Type Safety — Parse at Every Boundary

The PWA uses branded types (`IsoDate`, `NonEmptyString<N>`, `Rrule`, …) for all domain values. Raw strings from external sources must be **parsed before use** — once parsed, the branded type flows through without re-validation. This applies to four boundaries:

1. **API responses** — `pwa/src/api/endpoints.ts` parses every REST response through valibot row schemas (`parseTaskRow`, etc.). Never trust raw JSON beyond this layer.
2. **IDB reads** — `pwa/src/idb/canonical.ts` parses every stored canonical image through the shared sync schemas and treats anything corrupt, partial, dangling or from another server as "no canonical state" (the next pull re-bootstraps). Queue and retained-op records are parsed on read (`parsePendingOp`, `parseRetainedOp`). There is no separate task/project/link mirror: the UI shows the canonical workspace with the pending-op queue replayed on top (`pwa/src/sync/view.ts`).
3. **Form submissions** — `pwa/src/domain/taskForm.ts` (`parseTaskForm`) validates and brands form strings. Never pass raw `input.value` strings into domain types or action creators.
4. **Pending ops** — `pwa/src/api/pendingOps.ts` (`parsePendingOp`) validates IDB queue records on read. Legacy shapes are migrated by the IDB upgrade pipeline.

**Adding a new boundary (new endpoint, new IDB store, new form field) requires a parser + tests.** This is a hard convention, not a suggestion.

The sync engine distinguishes **durable failures** (4xx — drop the op, toast, resync) from **transient failures** (network/5xx — increment attempts, stop the flush, retry later). See `pwa/src/api/result.ts` for the classifier and `docs/pwa/api/sync.md` for the full policy.

## Documentation Rule

Documentation should help a human reader understand the code at the level of intent, invariants, and usage. Prefer reader docs over mechanical mirror docs.

Update behavior/reference docs when user-facing contracts, API shapes, workflow behavior, architecture, or directory structure change. Keep `docs/overview.md`, `docs/api.md`, and `docs/mcp-tools.md` current when those surfaces change.

Per-file documentation still lives in `docs/` and mirrors TypeScript source paths, but it should be updated when it adds real explanatory value: a file has a new responsibility, a module contract changes, important invariants are introduced, or the usage pattern would not be obvious from the code. Do not create or churn per-file docs just because a small helper was exported.

For substantial work, prefer a narrative slice note or grouped docs update that explains the design: why the module exists, how data flows through it, key invariants, sharp edges, examples, and what remains intentionally out of scope. These notes are often more useful than one-sentence symbol inventories.

When docs changes are large, put them in a separate commit after implementation/tests where practical. This keeps code review readable while preserving the docs as a guided tour.
