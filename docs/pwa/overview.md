---
tags: [overview, pwa]
---

# PWA — Code Structure and Design Principles

The alongside PWA is a React + TypeScript single-page application built with Vite. It is **offline-first**: the local IndexedDB is the primary data store and the source of truth for the UI. The Cloudflare Worker is authoritative over the long term but the app functions fully without a network connection and catches up when one is available.

See [design.md](design.md) for the visual design, layout and keyboard shortcuts.

## Data model

All data lives in IndexedDB. Four object stores mirror the worker's D1 schema and drive the UI today; two more hold a derived [canonical copy of server state](sync/canonical-workspace.md) that is not yet wired into the UI:

| Store | Contents |
|---|---|
| `tasks` | Every task row including deferred and completed ones |
| `projects` | All projects including archived ones |
| `links` | Task dependency edges (`from_task_id`, `to_task_id`, `link_type`) |
| `pendingOps` | Serialized API calls queued while offline |
| `canonical_entities`, `canonical_meta` | Versioned server entity images and their sync cursor (cache; read by `pullWorkspace` only) |

The IDB schema is initialized by [[idb-db|pwa/src/idb/db.ts]] on first open; the queue, retained ops and canonical cache are managed by their own modules ([[pendingOps|idb/pendingOps.ts]], `idb/retainedOps.ts`, `idb/canonical.ts`). These modules are plain async functions with no React dependency — they are imported by action creators and the sync hook, not by components.

React state (AppState) holds in-memory copies of the same arrays plus all UI state. It is always derived from IDB on boot and kept in sync by the action creators.

## State management

Global state lives in a single `useReducer` with no external library. The shape is defined in [[reducer|pwa/src/context/reducer.ts]] as `AppState`:

```
AppState {
  tasks, projects, links   — full IDB data in memory
  currentView              — which view is active ('suggest' | 'all' | 'review' | 'routines'; detail and edit overlay it)
  selectedTaskId           — detail/edit target
  selectedProjectId        — project filter for AllView
  statusFilter             — ready | deferred | someday | done (AllView chips)
  syncStatus               — idle | syncing | online | offline
  toastMessage             — transient notification text
  apiBase, authToken       — worker config from localStorage
}
```

[[AppContext|pwa/src/context/AppContext.tsx]] provides `state` and `dispatch` to the entire tree. Components read from `state` and call action creators (not `dispatch` directly) for writes.

## Write path: action creators

All writes go through [[actions|pwa/src/context/actions.ts]]. Each action creator follows the same pattern:

1. Write to IDB immediately
2. Dispatch to React state (optimistic update)
3. Attempt the corresponding REST call via `apiFetch`
4. If offline or the call fails, enqueue a `PendingOp` in IDB for later replay
5. On success, update IDB and React state with the server's response (handles ID remapping for newly created tasks)

This keeps the UI responsive regardless of network state. Temp IDs (local nanoids) are remapped to server IDs when the server confirms creation; subsequent pending ops that reference the temp ID are also updated so the flush order is consistent.

## Sync lifecycle

[[useSync|pwa/src/hooks/useSync.ts]] is called once in `AppShell` and manages the full sync lifecycle:

1. On mount: `flushPendingOps` → `refreshFromCanonical`
2. Every 30 seconds: repeat
3. On service worker sync message: repeat

[[sync|pwa/src/api/sync.ts]] implements both functions. `flushPendingOps` drains the pending ops queue in chronological order. `refreshFromCanonical` (`pwa/src/sync/refresh.ts`) pulls the canonical workspace and dispatches `SET_DATA` with it plus the queue replayed on top. Concurrency control is revision-based on the server; refused ops are retained for review.

## View model: taskFlow

Task rendering decisions are centralized in [[taskFlow|pwa/src/utils/taskFlow.ts]]. Instead of scattering conditional logic across components, every view calls `deriveTaskFlow(task, context)` and receives a normalized `TaskFlow` object with:

- **`mode`** — `done | focused | someday | deferred | blocked | ready`
- **`statusLabel`** — human-readable status string
- **`metaLabel`** — the single copy source for card meta slots (null for ready/focused, "Until MM/DD" for deferred, "Someday" for someday, statusLabel for others)
- **`actions`** — which action buttons to show on this surface (`focus`, `defer`, `complete`, `reopen`, `edit`, `delete`)
- **`readiness`** — numeric score from [[design|pwa/src/utils/design.ts]] for sorting and score bars

`TASK_FLOW_CHART` is the declarative state table that maps mode → per-surface actions. Adding a new action or mode means editing this table, not hunting through view components.

## Component layers

Components are organized into four groups:

**`components/views/`** — Full-page view containers. Each view owns its layout and coordinates child components. Five views:

| View | Purpose |
|---|---|
| [[SuggestView]] | Default "Today" view — single focused task card + ready queue sidebar |
| [[AllView]] | Task browser — filter chips, sort, search, detail panel |
| [[ReviewView]] | End-of-day close-out — four panels (Current Focus, Done Today, Carry Forward, Next Suggestion) |
| [[RoutinesView]] | Routines (duties): list, create, edit, pause, end and reschedule repeating series |
| [[SettingsView]] | Device settings: reminder notifications (Web Push enrollment and test) |
| [[DetailView]] | Read-only task detail with dependency visualization |
| [[EditView]] | Task edit form |

**`components/task/`** — Reusable task renderers. Used by multiple views:

| Component | Purpose |
|---|---|
| [[TaskCard]] | Full-detail card (main Suggest card, list items in AllView) |
| [[CompactCard]] | Smaller card for queue sidebar items and dependency rows |
| [[TaskStack]] | Groups a task with its blocked dependents in a list |
| [[TaskMeta]] | Metadata row (project, due date, deferral badge) rendered inside cards |
| [[DeferMenu]] | Inline popover for deferring a task (Tomorrow / Next week / 2 weeks / Someday / pick date) |

**`components/layout/`** — App chrome:

| Component | Purpose |
|---|---|
| [[Header]] | Top bar with nav and search icon |
| [[NavBar]] | Primary view navigation (Today / All / Review) |
| [[Sidebar]] | Settings and logout panel |
| [[SyncStatus]] | Network/sync indicator |

**`components/common/`** — Generic UI primitives:

| Component | Purpose |
|---|---|
| [[SearchBar]] | Global command palette (Cmd K / /) |
| [[AddBar]] | Inline task creation input |
| [[Toast]] | Transient notification overlay |
| [[Markdown]] | Sanitized markdown renderer for task notes |
| [[EmptyState]] | Consistent empty-state placeholder |
| [[SettingsBanner]] | Worker config entry form shown before login |

## Utilities

| Utility | Purpose |
|---|---|
| [[taskFlow]] | View model — `deriveTaskFlow`, `TASK_FLOW_CHART` |
| [[suggestQueue]] | Ordered ready-task list for the Today view and Review panel |
| [[linkMaps]] | Builds `Map<taskId, Task[]>` lookup maps from the flat links array |
| [[design]] | `readinessScore`, `taskSort`, `isBlocked` — shared scoring/sort logic |
| [[genId]] | Nanoid wrapper for locally-generated temp IDs |

## Testing

The PWA has a vitest suite at `pwa/test/`. Run it with:

```sh
npm --prefix pwa run test
```

The root `npm run verify` runs the suite as part of the full pipeline (after pwa typecheck, before pwa build). 390 tests as of the stage-9 hardening pass.

**Layout**:

```
pwa/
  vitest.config.ts          node default env; jsdom for test/components/** and test/hooks/**;
                            @shared + rrule + valibot aliases; test/setup.ts for jest-dom matchers
  test/
    setup.ts                global: import @testing-library/jest-dom/vitest; afterEach cleanup
    helpers/
      fixtures.ts           makeTask / makeProject / makeLink row factories (all test literals here)
      fetchStub.ts          install/restore fetch; queue typed responses; record calls
      idb.ts                fake-indexeddb/auto + resetIdb()
    shared/                 readiness.test.ts — shared/readiness.ts (isDeferred, isFocused, readinessScore…)
    utils/                  design.test.ts, taskFlow.test.ts, small.test.ts
    context/                reducer.test.ts, actions.test.ts
    idb/                    pendingOps, retainedOps, canonical and migration tests
    api/                    client.test.ts, endpoints.test.ts, sync.test.ts, pendingOps.test.ts
    domain/                 taskMutations.test.ts, taskForm.test.ts
    components/             EditView.test.tsx, AddBar.test.tsx, DeferMenu.test.tsx (jsdom env)
  type-tests/               @ts-expect-error fixtures for branded-type guards
```

Pure-logic tests run in the `node` environment; DOM-dependent tests in `test/components/` and `test/hooks/` run in `jsdom`.

## Type safety architecture

The PWA enforces a **parse at boundary, brand thereafter** discipline. Values from external sources (API responses, IndexedDB rows, form strings, serialized pending ops) are untrusted until parsed by a valibot schema into a branded type (`IsoDate`, `NonEmptyString<N>`, `Rrule`, …). Once branded, the type propagates through domain code without re-validation.

**Four parsed boundaries:**

| Boundary | Module | What it does |
|---|---|---|
| REST responses | `api/endpoints.ts` | Every response is parsed through a row schema (`parseTaskRow`, etc.); contract violations are classified as `kind: 'contract'` rather than silently used |
| IDB reads | `idb/canonical.ts`, `api/pendingOps.ts`, `api/retainedOps.ts` | Canonical images are parsed through the shared sync schemas (corruption reads as a cache miss and re-bootstraps); queue and retained records are parsed on read and malformed ones skipped with a warning |
| Form submissions | `domain/taskForm.ts` | `parseTaskForm` validates and brands all string inputs; field-level errors are returned for inline display |
| Pending ops queue | `api/pendingOps.ts` | `parsePendingOp` validates records on IDB read; the IDB v4 upgrade pipeline migrates legacy queue shapes |

**Domain mutation layer (`pwa/src/domain/`):** `taskMutations.ts` provides typed, guard-checked write functions (`applyUpdate`, `applyComplete`, `applyDefer`, etc.) that return `Result<TaskWrite, LocalMutationError>`. Action creators use these functions; they never compose raw field objects outside `pwa/src/domain/`.

**Sync policy:** the sync engine in `api/sync.ts` distinguishes durable failures (4xx) from transient failures (network/5xx) using `isDurableFailure`/`isTransientFailure` from `api/result.ts`. Durable ops are dropped with a toast and a resync; transient ops increment an attempts counter and halt the flush. The resync mechanism is the sole rollback path for optimistic writes — no per-op inverse functions.

**Compiler flags:** `pwa/tsconfig.app.json` and `pwa/tsconfig.test.json` enable `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` in addition to `strict`. These flags are intentional; all fallout is fixed structurally (no `!` assertions, no unsound casts).

## Key design decisions

**IDB is a module layer, not hooks.** The `pwa/src/idb/` modules are pure async functions with no React dependency. They are called from action creators and the sync hook — never from component render paths. This makes them independently testable and avoids the complexity of React-aware IDB abstractions.

**Action creators own the full write path.** No component talks directly to IDB or the API. The action creator pattern (IDB write → dispatch → API attempt → queue if offline) is the only write path, which makes it easy to reason about consistency guarantees.

**Views derive display state from `AppState` in render, not from additional fetches.** Each view calls `useMemo` on the relevant slice of `state.tasks`/`state.links`/`state.projects`. There are no per-view data-fetching hooks.

**`taskFlow` is the view model layer.** Keeping rendering logic out of components and into `deriveTaskFlow` prevents mode-specific conditional branches from accumulating in card and view components. Components receive an already-interpreted `TaskFlow` and render it.

**Optimistic updates with temp IDs.** Task creation assigns a client-generated nanoid immediately. The pending op queue preserves references to the temp ID; when the server response arrives with a real ID, the action creator remaps both IDB records and any queued ops before they flush.

**Service worker via Workbox `injectManifest`.** The [[sw|pwa/src/sw.ts]] strategy keeps full control of SW logic (cache strategy, background sync message) while using Workbox for precaching and asset versioning.

## Quick-add capture

Typing in the search bar (Today) or the filter box (All tasks) and pressing Enter goes through `captureTask`
(`pwa/src/quickadd/capture.ts`):

1. The task is queued **as typed**, at once, exactly like before, so capture is instant and survives a reload or going offline.
2. `parseQuickAdd` (`pwa/src/quickadd/parse.ts`) reads the date and time out of the text with the Android app's parser,
   written once in Kotlin (`quickadd/`, plan in `docs/plans/shared-quickadd-parser.md`) and compiled to JavaScript. It
   loads on first use as its own 46 KB (gzip) chunk, resolved at the `quickadd-kotlin` alias (`pwa/quickadd-alias.ts`).
3. What the parser left over goes to `POST /api/v2/quick-add/interpret` ([worker doc](worker/quick-add.md); Gemma 4 on
   Workers AI), which returns a title, notes and task type. It has a 3 second budget; any failure keeps the parser's reading.
4. The result is applied to the new task as an ordinary edit (title, notes, type, due date), except for any field you changed meanwhile (those stay yours) or
   if the task was deleted. A toast says what was understood, and flags vague times ("morning", "at 5") as guesses.

Text with "every ..." is not turned into a repeat yet (that needs the Routines screen, `docs/plans/pwa-duties-screen.md`);
the task keeps its full text and a toast says so. With the parser unavailable or the model off, the typed text stays the title.

Build and tests: `npm run build:quickadd` (JDK 17+) compiles the parser. Without it the PWA still runs (the alias points at a
stub, capture keeps typed text) and the parser tests skip; CI, `npm run verify` and the deploy set `REQUIRE_QUICKADD=1` so a
missing build fails instead of shipping the stub. The deploy workflow installs a JDK for this.
