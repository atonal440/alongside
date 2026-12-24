# Alongside Overview

Alongside is a lightweight personal task manager designed around conversational workflows with AI assistants, backed by offline-first web and Android apps.

## Core Surfaces

1. **Shared Foundation (`shared/`)** — Single source of truth for schema (`schema.ts`), domain types (`types.ts`), validation parsers (`parse/`), temporal resolution (`temporal/`), readiness scoring (`readiness.ts`), reminder resolution (`reminders.ts`), task and project trees (`hierarchy.ts`, `projects.ts`), wire contracts (`wire/`), pure-TypeScript natural-language quick-add parsing (`quickadd/`), and canonical palette tokens (`palettes.json`).
2. **Cloudflare Worker Backend (`worker/`)** — Single-owner storage inside a SQLite-backed Durable Object (`WorkspaceDO`, named `default`) with automatic schema migrations, exact-time DO alarms plus a 15-minute cron backstop, `/api/v2/*` REST endpoints, `/mcp` and `/mcp/admin` JSON-RPC tools, single-owner OAuth 2.1 (`oauth.ts`), Workers AI quick-add interpretation (`quickAdd.ts`), [email capture](worker/email-capture.md) (`emailCapture.ts`), and a read-only copy of the owner's [Google Calendar](worker/calendar.md) (`calendar/`).
3. **React + Vite PWA (`pwa/`)** — Offline-first browser app deployed to Cloudflare Pages. Stores a canonical workspace image plus pending/landed/retained command queues in IndexedDB, overlays queued writes synchronously (`sync/view.ts`), parses natural-language quick capture in TS with Workers AI fallback, and precaches static assets via a minimal Workbox service worker (`sw.ts`). Screens: Tasks (as an outline, columns or a timeline), Edit, Routines and Settings; see `docs/pwa/task-layouts.md`.
4. **Kotlin + Jetpack Compose Android App (`app/`)** — Offline-first native client implementing the same canonical workspace + command-queue sync engine (`data/sync/`), generated weekday Material 3 palettes (`ui/theme/Palettes.kt`), daily adaptive launcher icon switching (`appearance/LauncherIcon.kt`), single-sheet Quick-Add (`QuickAddSheet.kt` with `QuickAddParser.kt` and optional on-device Gemini Nano), lightweight Markdown notes (`org.jetbrains:markdown-jvm`), exact-time `AlarmManager` notifications (`reminders/`), and three Glance home-screen widgets (`Ready now`, `Focus`, `Today`).

## Key Architectural Choices

- **Command-driven writes with optimistic revisions:** Every mutation from REST, PWA, Android, or MCP passes through the command planner inside `WorkspaceDO`. Commands carry a caller-minted `commandId` for idempotent replay (`command_receipts`), per-entity `expectedRevision` checks, and `expectedStructuralRevision` for graph/lifecycle/batch operations. Accepted mutations append to `command_audit` and `sync_feed` in the same SQLite transaction.
- **No legacy task recurrence:** Tasks are strictly single instances (`due_date` target plus optional `available_from` / `deadline` temporal roles). Repeating work lives solely on **duties** (`duty.create`, expanded via timed zoned `SeriesRrule`), which materialize instances ahead of time on DO alarms, cron backstops, and reads.
- **Single-source Quick-Add and Themes:** `shared/quickadd/parser.ts` and `shared/quickadd/quickadd-parse-cases.json` drive parity across TypeScript and Kotlin (`QuickAddParser.kt`). `shared/palettes.json` generates both `shared/theme.ts` and Android `Palettes.kt` via `npm run themes:generate`.
- **Bounded internal history:** `pruneRetentionSync` periodically trims old `oauth_codes`, expired/used `oauth_tokens`, `command_audit`, `command_receipts`, `reminder_firings`, and `sync_feed` rows (advancing `sync_metadata.retention_floor` so stale clients cleanly re-bootstrap).

## Data Flow

```text
  MCP Clients (Claude, Gemini)               PWA & Android App
       │                                           │
       │ /mcp (OAuth 2.1 or AUTH_TOKEN)            │ /api/v2/* (AUTH_TOKEN)
       ▼                                           ▼
 ┌──────────────────────────────────────────────────────────────┐
 │                Cloudflare Worker (worker/src/)               │
 │  auth dispatch • protocol gates • /oauth/* • /api/v2/quick-add │
 └──────────────────────────────┬───────────────────────────────┘
                                │ RPC (single-owner stub)
                                ▼
 ┌──────────────────────────────────────────────────────────────┐
 │               WorkspaceDO (SQLite + Alarms)                  │
 │  tables: tasks, projects, task_links, duties, reminders,     │
 │          reminder_firings, tags, saved_filters, preferences, │
 │          planning_settings,                                  │
 │          entity_versions, sync_feed, command_receipts,       │
 │          command_audit, oauth_*, quick_add_quota             │
 └──────────────────────────────────────────────────────────────┘
```

## Repository Layout

```text
alongside/
├── shared/          Cross-surface schema, types, wire contracts, parsers, palettes.json
├── worker/          Cloudflare Worker, WorkspaceDO engine, REST/MCP/OAuth handlers
├── pwa/             Offline-first React PWA (IndexedDB sync, Workbox SW)
├── app/             Android Jetpack Compose app + Glance widgets
├── scripts/         Dev orchestrator (dev.mjs), theme generator, e2e checks
└── docs/            Architecture, API/MCP references, surface notes, active plans
```

## See Also

- [REST API](api.md)
- [MCP Tools](mcp-tools.md)
- [Appearance](appearance.md)
- [Duties Overview](worker/duties.md)
- [Reminders](worker/reminders.md)
- [Sync parity cases](shared/sync-parity.md): what both sync engines must do
- [Google Calendar](worker/calendar.md): setup, refreshing and what is kept
- [Tags, priority and estimates](shared/tags-priority-estimates.md): fields, commands and the quick-add marks
- [PWA Overview](pwa/overview.md) & [Canonical Workspace Sync](pwa/sync/canonical-workspace.md)
- [Android Overview](android/overview.md) & [Android Sync](android/sync.md)
- [Active Plans](plans/README.md)
