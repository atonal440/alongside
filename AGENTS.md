# Alongside Agent Notes

This file is the canonical agent instruction file for Alongside. `CLAUDE.md` intentionally points here so assistant clients share one source of truth instead of maintaining duplicate guidance. See `alongside-design.md` for the full design doc.

## What This Is

Alongside is a lightweight task manager built around conversational workflow. It has three main surfaces:

- A Cloudflare Worker backend backed by a single-user `WorkspaceDO` SQLite Durable Object, REST endpoints, MCP tools, and OAuth routes.
- A React + Vite + TypeScript PWA that is offline-first and syncs through the worker REST API.
- A Kotlin + Jetpack Compose Android app in `app/` with Glance home-screen widgets, also offline-first over the worker REST API. See `docs/android/overview.md`.

`shared/schema.ts` holds the shared row types; the runtime SQLite DDL lives in `worker/src/workspace/migrations/index.ts`.

## Project Layout

```text
shared/
  schema.ts        Canonical row interfaces (DDL lives in worker/src/workspace/migrations/)
  types.ts         Shared domain types (Task, Project, Duty, Reminder, TaskLink, ActionLog)
  palettes.json    Canonical source for the 7 weekday palettes (`npm run themes:generate` -> `shared/theme.ts` & Android)
  domain/          Validated domain models (TaskDomain, DutyDomain, ProjectDomain, ReminderDomain) and `taskFromRow`, shared by Worker and PWA
  quickadd/        Pure-TypeScript natural-language parser and cross-platform parity fixture
  parse/, wire/, temporal/, catchUp.ts, readiness.ts, reminders.ts, hierarchy.ts, projects.ts, result.ts

worker/
  src/index.ts     Worker entrypoint, routing, CORS, auth dispatch
  src/workspace/   WorkspaceDO (SQLite Durable Object), migrations, scheduler, reminders, OAuth/quota stores, export/restore
  src/commands.ts  REST /api/v2 command endpoints + change/sync/export/restore schemas
  src/foundation.ts Capabilities and time-resolution tools/endpoints
  src/reads.ts     Read MCP tools (catch_up, find, get_context, get_history, describe_commands)
  src/mcp.ts       MCP JSON-RPC handler (/mcp and /mcp/admin) and verb tools
  src/oauth.ts     Single-owner OAuth 2.1 authorization server for MCP clients
  src/quickAdd.ts  Workers AI quick-add interpretation + quota tracking
  src/emailCapture.ts Files forwarded email as tasks (docs/worker/email-capture.md)
  src/restorePoints.ts Restore points and rollback endpoints (docs/worker/restore-points.md)
  src/reminders.ts Upcoming reminders and reminder action endpoints for Android
  src/scheduled.ts Cron backstop triggering WorkspaceDO housekeeping
  wrangler.toml    Worker configuration and WorkspaceDO migrations

pwa/
  src/App.tsx      Top-level app shell, keyboard shortcuts, and view switching
  src/context/     Reducer and async action creators
  src/idb/         IndexedDB modules (canonical workspace, pending/landed/retained ops)
  src/api/         REST client and single-flight sync runner
  src/sync/        Canonical workspace reconciliation, queue replay overlay, and staged pulls
  src/quickadd/    Quick-add parser + Workers AI interpretation capture helper
  src/hooks/       App state, sync, history hooks
  src/components/  Layout (TopBar, MenuDrawer, RetainedOps), common UI, tasks/ (the outline, columns and timeline layouts), task detail, views (Edit, Routines, Settings)
  src/utils/       Design helpers, steps, link maps
  src/sw.ts        Minimal Workbox precache service worker

app/               Android app (Gradle project; open in Android Studio)
  app/src/main/java/com/atonal440/alongside/
    data/          v2 REST client, Repository, Gemini Nano quick-add; data/sync/ is the port of the PWA sync engine
    domain/        Task buckets, date/time helpers, QuickAddParser, lightweight Markdown parser
    ui/            Compose screens, components, generated Material 3 palettes
    reminders/     Reminder alarms, notifications, and broadcast receivers
    widget/        Glance home-screen widgets

scripts/           Dev runner (dev.mjs), theme generator (generate-themes.mjs), and e2e verification scripts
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

The worker starts on `http://127.0.0.1:8787` or `http://localhost:8787`. `WorkspaceDO` applies its SQLite schema migrations automatically on startup (no separate `db:init` step).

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
- `AUTH_TOKEN` is the owner's single static bearer token and opens everything; the PWA and Android app use it. External MCP connectors (Claude.ai, Gemini) go through the single-owner OAuth server in `worker/src/oauth.ts` (backed by `WorkspaceDO` SQLite): they get their own expiring access tokens, valid for `/mcp` (and `/mcp/admin` when granted the `mcp:admin` scope), never `/api/*`. See `docs/worker/oauth.md`.
- Recurrence lives exclusively on duties (`duty.create`, `docs/worker/duties.md`) using `SeriesRrule` in `@shared/parse/recurrence`: `DAILY|WEEKLY|MONTHLY|YEARLY` with optional date/time filters and `COUNT` or `UNTIL` bounds, plus unfiltered `HOURLY|MINUTELY` intervals. It rejects `SECONDLY`, `BYSECOND`, recurrence sets, and exceptions. `COUNT` and `UNTIL` are mutually exclusive; `UNTIL` is basic UTC datetime text normalized to minute UTC. Zoned series expansion uses deterministic, host-independent `Intl` wall-clock conversion (spring gaps skip, fall folds choose the earliest UTC instant), with a 10,000-occurrence guard. Duty `dtstart` is always timed — no bare-date/all-day/noon inference. See `docs/shared/parse/recurrence.md`.
- Tasks are strictly non-recurring: `task.create`, `update_task`, `add_task`, and both apps refuse or never write task recurrence, and completion never mints recurring successor tasks. A task's due date target is written with `task.due.set`; explicit availability and hard deadline dates are written with `task.dates.set`.
- The MCP endpoints are `/mcp` (14 daily tools) and `/mcp/admin` (4 backup/restore tools), expecting JSON-RPC `POST` requests.
- Theme palettes and launcher icon colors are defined once in `shared/palettes.json` and generated into `shared/theme.ts` and Android's `Palettes.kt` via `npm run themes:generate` (`npm run themes:check` validates both outputs).
- Quick-add date/time/recurrence parsing is implemented in pure TypeScript (`shared/quickadd/parser.ts`), matched by Android (`QuickAddParser.kt`), and tested against shared cases in `shared/quickadd/quickadd-parse-cases.json`. Remaining phrasing is interpreted by Workers AI (`POST /api/v2/quick-add/interpret`) or on-device Gemini Nano on Android.
- PWA sync is local-first: every user write is queued as a pending command-only op (`sync/envelope.ts`), the UI shows the stored canonical workspace with the queue replayed on top (`sync/view.ts`), non-structural edits build context locally without a network pre-fetch when cached canonical matches `op.base` (except a `duty.content` edit on a routine with a project, which reads the project's current revision from the server), and the single-flight flush sends ops in order. Reads come from `pullWorkspace` (snapshot + fixed-watermark deltas); refused ops are retained for Retry/Discard review, not silently dropped. See `docs/pwa/sync/canonical-workspace.md`.
- The PWA and Android sync engines must both pass `shared/sync-parity-cases.json`; change shared sync behavior there first, then in both engines. See `docs/shared/sync-parity.md`.
- A restore point is kept automatically before every workspace migration, import and rollback, so a migration PR needs no manual export. To undo one: revert the PR, deploy, then go back in Settings. See `docs/worker/restore-points.md`.
- Task queries (saved filters) are evaluated in `shared/taskQuery.ts` and ported in the Android app; both must pass `shared/task-query-cases.json`. See `docs/shared/task-query.md`.
- State management is `useReducer` plus React context. Async ops are plain async functions in `pwa/src/context/actions.ts` that take `dispatch` as a parameter.
- IndexedDB is a module layer, not hooks: pure async I/O functions with no React dependency.
- The service worker uses Workbox through `vite-plugin-pwa` with the `injectManifest` strategy for static asset precaching.
- Shared types live in `shared/types.ts` and are imported in both worker and PWA through the `@shared/*` path alias.

## Verification Commands

Use the narrowest verification command that matches the change, or run the full non-Android suite from the repo root:

```sh
# Repo root (theme parity + worker + PWA)
npm run verify
npm run themes:check

# Worker
cd worker
npm run typecheck
npm run test
npm run test:workers
npm run build:dry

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
ROBOLECTRIC_DEPENDENCY_REPO_URL=https://maven-central.storage-download.googleapis.com/maven2/ ./gradlew :app:testDebugUnitTest --tests "*ScreenshotTest*" -Proborazzi.test.record=true
```

Run `npm run build:dry` (`wrangler deploy --dry-run`) before merging worker changes that touch `wrangler.toml`, `shared/schema.ts`, migrations, or dependencies. It catches bundling/resolution failures typecheck can miss.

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
- Keep shared data types in `shared/types.ts`, row types in `shared/schema.ts`, and SQLite DDL in `worker/src/workspace/migrations/`.
- Preserve the PWA local-first behavior: write locally first, then flush pending operations to the worker.
- The task layouts share one pure model, `pwa/src/domain/board.ts`; put bucketing, ordering and date moves there, not in a layout. See `docs/pwa/task-layouts.md`.
- Prefer existing design helpers in `pwa/src/utils/design.ts` for labels, colors, and sorting.
- Do not introduce a new state library unless the existing reducer/context model is intentionally being replaced.

### PWA Type Safety — Parse at Every Boundary

The PWA uses branded types (`IsoDate`, `NonEmptyString<N>`, `SeriesRrule`, …) for all domain values. Raw strings from external sources must be **parsed before use** — once parsed, the branded type flows through without re-validation. This applies to four boundaries:

1. **API responses** — `pwa/src/api/endpoints.ts` parses every REST response through valibot row schemas (`parseTaskRow`, etc.). Never trust raw JSON beyond this layer.
2. **IDB reads** — `pwa/src/idb/canonical.ts` parses every stored canonical image through the shared sync schemas and treats anything corrupt, partial, dangling or from another server as "no canonical state" (the next pull re-bootstraps). Queue and retained-op records are parsed on read (`parsePendingOp`, `parseRetainedOp`). There is no separate task/project/link mirror: the UI shows the canonical workspace with the pending-op queue replayed on top (`pwa/src/sync/view.ts`).
3. **Form submissions** — `pwa/src/domain/taskForm.ts` (`parseTaskForm`) validates and brands form strings. Never pass raw `input.value` strings into domain types or action creators.
4. **Pending ops** — `pwa/src/api/pendingOps.ts` (`parsePendingOp`) validates IDB queue records on read. Legacy shapes are migrated by the IDB upgrade pipeline.

**Adding a new boundary (new endpoint, new IDB store, new form field) requires a parser + tests.** This is a hard convention, not a suggestion.

The sync engine distinguishes **durable failures** (4xx — retain the op for Retry/Discard review, surface status, resync) from **transient failures** (network/5xx — increment attempts, stop the flush, retry later). See `pwa/src/api/result.ts` for the classifier and `docs/pwa/api/sync.md` for the full policy.

## Documentation Rule

Documentation should help a human reader understand the code at the level of intent, invariants, and usage. Prefer reader docs over mechanical mirror docs.

Update behavior/reference docs when user-facing contracts, API shapes, workflow behavior, architecture, or directory structure change. Keep `docs/overview.md`, `docs/api.md`, and `docs/mcp-tools.md` current when those surfaces change.

Per-file documentation still lives in `docs/` and mirrors TypeScript source paths, but it should be updated when it adds real explanatory value: a file has a new responsibility, a module contract changes, important invariants are introduced, or the usage pattern would not be obvious from the code. Do not create or churn per-file docs just because a small helper was exported.

For substantial work, prefer a narrative slice note or grouped docs update that explains the design: why the module exists, how data flows through it, key invariants, sharp edges, examples, and what remains intentionally out of scope. These notes are often more useful than one-sentence symbol inventories.

When docs changes are large, put them in a separate commit after implementation/tests where practical. This keeps code review readable while preserving the docs as a guided tour.
