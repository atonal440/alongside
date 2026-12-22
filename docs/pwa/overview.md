# PWA Overview

Offline-first React 18 + Vite + TypeScript client deployed to Cloudflare Pages.

## Architecture

The PWA is built around **local-first command queuing** over a **single canonical workspace snapshot** in IndexedDB:

1. **IndexedDB (`idb/`)**: stores the last server-committed workspace snapshot (`canonical.ts`), queued command-only mutations (`pendingOps.ts`), accepted-but-not-yet-pulled commands (`landedOps.ts`), and server-refused commands awaiting review (`retainedOps.ts`). There is no separate mutable task/project mirror.
2. **State & Actions (`context/`, `hooks/`)**: `useReducer` + React Context (`AppContext.tsx`, `reducer.ts`). User edits enqueue command intents in `context/actions.ts`, re-project the view immediately via `sync/view.ts`, and trigger background syncing via `useSync.ts`.
3. **Sync Engine (`api/`, `sync/`)**: single-flight `flushPendingOps` sends queued intents in order (skipping pre-flight `POST /api/v2/entity` reads via `localBuildContext` when the local canonical cache matches `op.base`), then `refreshFromCanonical` pulls incremental deltas (`pull.ts`) with a fixed watermark. Refused 4xx commands move to `retainedOps` with dependency cascading for Retry/Discard review in a banner above every screen (`RetainedOps.tsx`). Hidden tabs pause background polling until focused or back online.
4. **Screens (`components/`)**, under a top bar (`layout/TopBar.tsx`) with capture and the menu:
   - **Tasks (`tasks/TasksView.tsx`)** — the open tasks as an outline, columns or a timeline, with details in a pane or sheet (`task/TaskDetail.tsx`). See [[task-layouts]].
   - **Capture (`quickadd/capture.ts`)** — natural-language quick add from the top bar: pure-TS `@shared/quickadd/parser` plus Workers AI `POST /api/v2/quick-add/interpret` fallback.
   - **Edit (`EditView.tsx`)** — validated task editing via `domain/taskForm.ts`.
   - **Routines (`RoutinesView.tsx`)** — create, edit template, reschedule, pause/resume, or end repeating duties (`SchedulePicker.tsx`).
   - **Settings (`SettingsView.tsx`)** — server URL/token setup, weekday/fixed theme selection (`domain/theme.ts`), and backup/diagnostics.
5. **Service Worker (`sw.ts`)**: minimal Workbox precache + network-first HTML navigation fallback.

## Type Safety & Boundaries

Every external boundary validates raw inputs into branded `@shared/parse` types (`IsoDate`, `NonEmptyString<N>`, `SeriesRrule`, …) before reaching domain code:
- REST JSON responses -> `api/endpoints.ts` (`parseTaskRow`, `parseDutyRow`, etc.)
- IndexedDB records -> `idb/canonical.ts`, `api/pendingOps.ts`, `api/retainedOps.ts`
- Form inputs -> `domain/taskForm.ts` (`parseTaskForm`, `parseQuickAddTitle`)

## Layout

```text
pwa/src/
├── App.tsx, main.tsx, sw.ts, types.ts
├── api/          REST client, endpoint parsers, result classifier, sync flush
├── context/      AppContext, reducer, async actions
├── domain/       board, layout, routines, session, taskForm, taskMutations, theme
├── hooks/        useAppState, useHistory, useNavigate, useShortcuts, useSync
├── idb/          db, canonical, pendingOps, landedOps, retainedOps
├── quickadd/     capture.ts (shared TS parser + Workers AI interpret fallback)
├── sync/         affected, canonical, envelope, intent, ledger, overlay, pull, refresh, retained, view
├── utils/        design, genId, steps
└── components/   common/, layout/ (TopBar, MenuDrawer, RetainedOps), routines/, task/, tasks/, views/
```
