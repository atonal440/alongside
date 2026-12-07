---
tags: [overview]
---

# Alongside — Documentation Overview

Alongside is a lightweight, offline-first task manager built around conversational workflow with Claude. It consists of four main parts: a **Cloudflare Worker** backend (REST API + MCP endpoint + OAuth 2.1 server + iframe widget), a **React PWA** frontend (local-first with IndexedDB), a native **Android app** with home-screen widgets (local-first with an on-device write queue; see [Android app](android/overview.md)), and a **shared types/readiness** layer used by the worker and PWA.

The [power-user plan](plans/README.md) owns future work. Its first runtime
foundation adds read-only capabilities, structured time resolution, and legacy
date previews; see [temporal contracts](shared/temporal-foundation.md). Task date roles (`task.dates.set`) and subtask
hierarchy (`task.parent.set`) are guarded commands; broad task reliability, blocks and delivery remain gated. A first
[reliable command family](shared/reliable-settings-commands.md) supports explicit
planning settings with revision checks and replay receipts. The existing PWA
task queue continues to use its legacy sync protocol during this rollout.
[Revision tracking](shared/entity-versions.md) now covers all legacy
task/project/link/duty writers, with retained deletion records and a coherent
REST/MCP version lookup. [Stable task/project creation](shared/reliable-creation.md)
adds caller IDs, guarded project references and exact replay, plus coherent
content/version reads. [Guarded content edits](shared/reliable-content.md) protect text from stale
writes while preserving managed fields.
[Guarded state commands](shared/reliable-state.md) protect task focus/deferral/reopen
and project archive/reopen while preserving legacy transition behavior.
[Reliable completion](shared/reliable-completion.md) atomically closes a task
and identifies its legacy recurring successor for exact replay.
[Guarded task field commands](shared/reliable-task-fields.md) add membership,
task type and explicit legacy due-date/recurrence replacement.
[Reliable link commands](shared/reliable-links.md) guard edge and graph revisions,
reject cycles, and retain deletion identity for exact replay.
[Reliable deletion](shared/reliable-deletion.md) returns all cascaded link
tombstones or detached member-task images within an atomic capacity bound.
[Bounded mixed batches](shared/reliable-batches.md) combine creation, edits,
state/membership and links with final-graph validation and one replay receipt.
Completion/deletion also compose with grouped successor/cascade effects.
[Workspace snapshot bootstrap](shared/workspace-sync.md) reads all current user-data
families, retained tombstones and a matching cursor together. Storage triggers
capture legacy and reliable writes. Bounded delta pulls retain one upper watermark
across pages and return explicit reset diagnostics. Restore epochs and retained
offline overlays remain subsequent increments. The PWA's [canonical workspace store](pwa/sync/canonical-workspace.md) keeps a parsed IDB copy of server state with atomic staged pulls, not yet wired into the UI. [Portable workspace export](shared/workspace-portability.md)
now includes all current live families and provenance from the same coherent snapshot.

## Feature highlights

- **Offline-first PWA** — all reads and writes go to IndexedDB first; changes sync to the server when online via [[sync|pwa/api/sync.ts]]
- **Task deferral** — hide tasks until a specific date (`defer_kind: 'until'`) or indefinitely (`defer_kind: 'someday'`); the [[DeferMenu]] offers Tomorrow / Next week / 2 weeks / Someday / pick-a-date presets
- **Focus with auto-decay** — any task can be set focused for a time window (`focused_until` timestamp); expired-focus tasks surface in the [[ReviewView]] Carry Forward panel
- **Readiness scoring** — [[readiness|shared/readiness.ts]] determines whether a task is actionable (pending, not deferred, no active blocker); the worker's [[db|worker/db.ts]] extends this with a numeric score (+3 base, +3 kickoff note, +2 session log, +1 due within 7 days, +1 recently active)
- **Task dependencies / blocking** — `blocks` links hide the downstream task from ready lists until the upstream task completes; `related` links are informational
- **Action log** — legacy mutation adapters append to `action_log`; reliable v2 commands record their before/after provenance in `command_audit`. Both are readable over MCP via `get_history` and exported in `GET /api/v2/export`
- **Search / command palette** — the [[SearchBar]] component (activated by `/` or `Cmd K`) lets users search tasks and projects, run inline actions (focus, complete, defer, edit), or create a new task from any view
- **Review view** — the [[ReviewView]] is an end-of-day close-out surface with four panels: Current Focus, Done Today, Carry Forward, and Next Suggestion
- **OAuth 2.1 / PKCE** — the [[oauth|worker/oauth.ts]] module is a single-owner authorization server (dynamic and pre-registered clients, PKCE, expiring access tokens, rotating refresh tokens, revocation) so Claude.ai, Gemini and other MCP clients connect without ever holding the static `AUTH_TOKEN`
- **User preferences** — key-value store for per-user settings: `sort_by`, `urgency_visibility`, `kickoff_nudge`, `session_log`, `interruption_style`, `planning_prompt`; applied at session start
- **Recurrence (duties)** — repeating work is a duty (`duty.create` through `apply_changes`; see [[mcp-tools]] and `docs/worker/duties.md`): an immutable RRULE schedule that a 15-minute cron and reads turn into ordinary tasks, one per occurrence, independent of completion. Completing a task never creates the next one. The old task-level `recurrence` field survives only for records that cannot become duties and is not a path for new work
- **Reminders** — user-made alerts, standalone or on a task, at a fixed time or at an offset from one of the task's dates (`reminder.*` commands through `apply_changes`; see `docs/worker/reminders.md`). The firing time is resolved from the current task dates, so it follows a moved date. Stored on the Durable Object backend only. The workspace alarm records each firing in an inbox (`find({ entity: 'inbox' })`); each `notify` firing goes to every browser enrolled in the PWA's Settings by Web Push (`npm run push:keys` sets the keys); the Android app sets its own exact alarms from `GET /api/v2/reminders/upcoming` and sends its notification buttons to `POST /api/v2/reminders/actions`
- **Import / export** — `GET /api/v2/export` returns a full v2 JSON snapshot and `POST /api/v2/restore` restores it atomically with preflight, cursor guard, and epoch advance (capped at 100 generated SQL statements on D1 `STORAGE_BACKEND="d1"`, uncapped on Durable Objects `STORAGE_BACKEND="do"`)
- **MCP integration** — conversational tools over JSON-RPC at `/mcp` for Claude and other MCP clients; see [[mcp-tools]] for the full reference

## How data flows

```
User action in PWA
       │
       ▼
IndexedDB write (optimistic, local-first)
       │
       ▼  React state dispatch (reducer)
       │
       ├─► flushPendingOps ──────────────────► Worker REST API (/api/*)
       │     (queued if offline)                      │
       │                                              ▼
       └─► refreshFromCanonical ◄────────────  Cloudflare D1 (SQLite)
             (snapshot + fixed-watermark               │
              deltas, then queue replayed)             │
                                               ┌───────┴──────────┐
                                               │                  │
                                               ▼                  ▼
                                        MCP endpoint        OAuth 2.1
                                          (/mcp)           (/oauth/*)
                                               │
                                               ▼
                                        Claude / external
                                            client
```

Every user write is queued in IndexedDB first and shown immediately (canonical workspace + queue replayed). [[sync|pwa/api/sync.ts]] sends queued ops in order when the network is available (`flushPendingOps`), and `refreshFromCanonical` pulls the canonical workspace (snapshot, then deltas) for reconciliation. The Worker's [[db|worker/db.ts]] is the authoritative store; the same data is exposed over the MCP endpoint via [[mcp|worker/mcp.ts]]. External clients (e.g. Claude.ai) go through [[oauth|worker/oauth.ts]] before reaching `/mcp`.

## Directory structure

```
docs/
  overview.md              ← this file
  api.md                   ← REST API reference
  mcp-tools.md             ← MCP tool reference
  shared/
    schema.md              ← shared/schema.ts
    types.md               ← shared/types.ts
    readiness.md           ← shared/readiness.ts
    brand.md               ← shared/brand.ts
    result.md              ← shared/result.ts
    parse/                 ← shared/parse/* branded parser scaffolding
  worker/
    index.md               ← worker/src/index.ts
    db.md                  ← worker/src/db.ts
    api.md                 ← worker/src/api.ts
    mcp.md                 ← worker/src/mcp.ts
    ui.md                  ← worker/src/ui.ts
    oauth.md               ← worker/src/oauth.ts
    sign.md                ← worker/src/sign.ts
    app-ui.md              ← worker/src/app-ui.ts
    dev-harness.md         ← worker/src/dev-harness.ts
    parse/                 ← worker/src/parse/* request/parser helpers
    domain/                ← worker/src/domain/* domain type scaffolding
    wire/                  ← worker/src/wire/* wire schema scaffolding
    storage/               ← worker/src/storage/* storage codec/apply scaffolding
  android/
    overview.md            ← app/: setup, screens, widgets, offline sync
  pwa/
    overview.md            ← PWA code structure and design principles
    app.md                 ← pwa/src/App.tsx
    main.md                ← pwa/src/main.tsx
    sw.md                  ← pwa/src/sw.ts
    types.md               ← pwa/src/types.ts
    context/
      AppContext.md        ← pwa/src/context/AppContext.tsx
      reducer.md           ← pwa/src/context/reducer.ts
      actions.md           ← pwa/src/context/actions.ts
    idb/
      db.md                ← pwa/src/idb/db.ts
      pendingOps.md        ← pwa/src/idb/pendingOps.ts
    api/
      client.md            ← pwa/src/api/client.ts
      sync.md              ← pwa/src/api/sync.ts
    hooks/
      useAppState.md       ← pwa/src/hooks/useAppState.ts
      useSync.md           ← pwa/src/hooks/useSync.ts
      useHistory.md        ← pwa/src/hooks/useHistory.ts
    utils/
      genId.md             ← pwa/src/utils/genId.ts
      design.md            ← pwa/src/utils/design.ts
      linkMaps.md          ← pwa/src/utils/linkMaps.ts
      suggestQueue.md      ← pwa/src/utils/suggestQueue.ts
      taskFlow.md          ← pwa/src/utils/taskFlow.ts
    components/
      layout/
        Sidebar.md         ← pwa/src/components/layout/Sidebar.tsx
        Header.md          ← pwa/src/components/layout/Header.tsx
        NavBar.md          ← pwa/src/components/layout/NavBar.tsx
        SyncStatus.md      ← pwa/src/components/layout/SyncStatus.tsx
      common/
        AddBar.md          ← pwa/src/components/common/AddBar.tsx
        EmptyState.md      ← pwa/src/components/common/EmptyState.tsx
        Markdown.md        ← pwa/src/components/common/Markdown.tsx
        SearchBar.md       ← pwa/src/components/common/SearchBar.tsx
        SettingsBanner.md  ← pwa/src/components/common/SettingsBanner.tsx
        Toast.md           ← pwa/src/components/common/Toast.tsx
      task/
        CompactCard.md     ← pwa/src/components/task/CompactCard.tsx
        DeferMenu.md       ← pwa/src/components/task/DeferMenu.tsx
        TaskCard.md        ← pwa/src/components/task/TaskCard.tsx
        TaskMeta.md        ← pwa/src/components/task/TaskMeta.tsx
        TaskStack.md       ← pwa/src/components/task/TaskStack.tsx
      views/
        AllView.md         ← pwa/src/components/views/AllView.tsx
        DetailView.md      ← pwa/src/components/views/DetailView.tsx
        EditView.md        ← pwa/src/components/views/EditView.tsx
        ReviewView.md      ← pwa/src/components/views/ReviewView.tsx
        SuggestView.md     ← pwa/src/components/views/SuggestView.tsx
```
