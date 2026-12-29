# Alongside

A lightweight task manager built around conversational workflow. Tasks live in a Cloudflare Worker backed by a single SQLite Durable Object (`WorkspaceDO`), exposed through MCP tools for assistant clients and through a REST API for an offline-first PWA and Android app.

## Features

- **Offline-first PWA** — all reads and writes go to IndexedDB first; changes sync to the server when online
- **Task deferral** — hide tasks until a specific date or indefinitely (Someday)
- **Focus mode** — mark a task focused for a time window
- **Readiness scoring** — unblocked tasks are ranked by kickoff notes, session log, due date, and recency
- **Task dependencies** — `blocks` links gate downstream tasks from ready lists; `related` for softer relationships
- **Action log** — append-only audit trail of every create, update, complete, defer, and delete
- **Quick-add** — natural-language dates and times parsed by a shared TypeScript/Kotlin spec, with Workers AI (or on-device Gemini Nano on Android) reading the rest
- **Recurrence** — duties: an iCal RRULE series (`duty.create`) that the worker turns into a task for each occurrence, independent of completion
- **Import / export** — full v2 JSON snapshot export (`GET /api/v2/export`) and atomic restore (`POST /api/v2/restore`, with `"preflight"` validation before `"apply"`), both in the web app's Settings
- **Rollback** — go back to the moment before any database change, or any time in the last 30 days, from Settings ([how it works](docs/worker/restore-points.md))
- **MCP integration** — JSON-RPC tool server at `/mcp` (conversational task/planning tools) and `/mcp/admin` (export, restore, and snapshot/delta tools) for Claude and other MCP clients
- **OAuth 2.1 / PKCE** — external MCP clients (Claude.ai, Gemini) connect through a single-owner authorization server with their own expiring, revocable tokens; no static token sharing required (see `docs/worker/oauth.md`)
- **User preferences** — per-user settings for sort order, urgency display, kickoff nudges, and session behavior

## Architecture

```text
Assistant client / MCP        PWA / browser, Android app
        |                         |
        | /mcp JSON-RPC           | /api/* REST
        v                         v
              Cloudflare Worker
        src/index.ts  routing/auth/CORS
        src/oauth.ts  OAuth 2.1 + PKCE
        src/mcp.ts    MCP tools
        src/commands.ts, src/reads.ts  REST API
                      |
                      v
        WorkspaceDO (SQLite Durable Object)
```

## Quick Start

From the repo root:

```sh
npm run dev        # starts worker (:8787) and PWA (:5173); Ctrl-C stops both
npm run dev:status # optional: show tracked dev process status
npm run dev:stop   # optional: stop tracked detached dev processes
```

Run the worker and the PWA manually only when you need isolated logs or custom flags.

Use Node.js 22 or newer for local installs and Cloudflare tooling.

### Worker Backend

```sh
cd worker
npm install
npm run dev
```

The worker runs at `http://127.0.0.1:8787` by default. `WorkspaceDO` applies its SQLite migrations on startup; there is no separate database setup step.

For local auth, `worker/.dev.vars` should provide:

```text
AUTH_TOKEN=dev-token-change-me
```

### PWA

```sh
cd pwa
npm install
npm run dev
```

Vite usually serves the app at `http://127.0.0.1:5173`.

The PWA does not proxy API requests. In the browser console for the PWA origin, set:

```js
localStorage.setItem('alongside_api', 'http://127.0.0.1:8787');
localStorage.setItem('alongside_token', 'dev-token-change-me');
```

Reload the PWA after setting those keys.

## Project Structure

```text
shared/
  schema.ts        Canonical row interfaces
  types.ts         Shared row and input types
  quickadd/        Quick-add parser and its cross-platform spec cases
  palettes.json    Weekday palettes (`npm run themes:generate`)

worker/
  src/index.ts     Entry point: routing, auth, CORS dispatch
  src/mcp.ts       MCP protocol handler and tools
  src/commands.ts  REST /api/v2 command endpoints
  src/reads.ts     Read tools (catch_up, find, get_context, get_history)
  src/workspace/   WorkspaceDO: SQLite migrations, scheduler, reminders, OAuth/quota stores
  wrangler.toml    Cloudflare Worker config

pwa/
  src/App.tsx      App shell and view switcher
  src/context/     App reducer and async action creators
  src/idb/         IndexedDB modules
  src/api/         REST client and sync
  src/hooks/       App state, sync, history hooks
  src/components/  Layout, common UI, task cards, views
  src/utils/       Queueing, task-flow, design helpers, link maps
  src/sw.ts        Workbox service worker

app/               Android app (Kotlin, Compose, Glance widgets)
  app/src/main/java/com/atonal440/alongside/
    data/          REST client, repository, offline write queue
    domain/        Task buckets, date labels, time helpers
    ui/            Compose screens and theme
    widget/        Home-screen widgets

docs/              Per-file and architecture docs
```

## Commands

| Where | Command | What it does |
|---|---|---|
| `worker/` | `npm run dev` | Start local worker on port 8787 |
| `worker/` | `npm run typecheck` | Type-check the worker |
| `worker/` | `npm run test` | Run worker unit tests (node:sqlite) |
| `worker/` | `npm run test:workers` | Durable Object tests in workerd |
| `worker/` | `npm run build:dry` | Bundle-check worker without publishing |
| `worker/` | `npm run deploy` | Deploy worker to Cloudflare |
| `pwa/` | `npm run dev` | Start Vite dev server |
| `pwa/` | `npm run typecheck` | Type-check the PWA |
| `pwa/` | `npm run build` | Production PWA build |
| `pwa/` | `npm run preview` | Preview built PWA |
| root | `npm run verify` | Theme parity, worker and PWA checks |

## Smoke Testing

With the worker running:

```sh
curl http://127.0.0.1:8787/api/v2/capabilities \
  -H "Authorization: Bearer dev-token-change-me"

curl -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer dev-token-change-me" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Agent Notes

- Claude Code reads `CLAUDE.md`.
- Codex reads `AGENTS.md`.
- Keep both files aligned when project conventions or local-dev commands change.

Per-file documentation lives in `docs/`. When adding, removing, or significantly changing exported TypeScript functions, hooks, components, classes, or module contracts, update the mirrored doc file under `docs/`.

## Further Reading

- `CLAUDE.md` and `AGENTS.md` for assistant-specific working instructions
- `docs/overview.md` for architecture and data flow
- `docs/android/overview.md` for the Android app: setup, widgets, offline sync
- `docs/mcp-tools.md` for MCP tool reference
- `docs/api.md` for REST API reference
- `alongside-design.md` for design philosophy and behavioral spec
