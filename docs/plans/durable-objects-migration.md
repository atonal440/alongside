# Backend Architecture & Migration Plan: D1 → SQLite Durable Object

Status: Phases 0–2 implemented (cutover-ready). Created 2026-11-28.

> [!NOTE]
> **Implementation status:** Phases 0–2 are implemented and verified in code and tests: v1 REST endpoints are retired, `WorkspaceDO` + `WorkspaceEngine` + `DoSqlDriver` + bundled SQLite migrations (`worker/src/workspace/`) are wired behind `STORAGE_BACKEND` (`"d1"` default vs `"do"`), `MAINTENANCE_READ_ONLY="true"` read-only maintenance guards return HTTP `503` + `Retry-After: 5` on writes, and Option B live migration (`POST /api/admin/migrate-d1-to-do`) copies and verifies all 16 workspace tables. **Phases 3–6** (production cutover execution, deleting legacy D1 workspace code & triggers, Hibernatable WebSockets, and optional OAuth migration) remain for subsequent passes.

This document designs the migration of Alongside's workspace backend from stateless Cloudflare Workers + D1 to a **SQLite-backed Cloudflare Durable Object (`WorkspaceDO`)**, and lays out a phased, reversible cutover plan that preserves existing PWA, Android, and MCP contracts.

---

## 1. Goals, Non-Goals, and Core Thesis

### Goals
1. **Eliminate D1's structural ceilings:** Remove the 100-statement `d1.batch()` cap (`MAX_ATOMIC_STATEMENTS` in `worker/src/storage/apply.ts`), the `NOT NULL`-injection concurrency guards (`bindPreCheckGuard` in `worker/src/storage/apply.ts`), the 94-row delete context cap (`worker/src/storage/deletion.ts`), and `restore_workspace` capacity failures.
2. **Collapse multi-RTT latency:** Turn 4–6 sequential Worker ↔ D1 hops per command/MCP call into **1 Edge ↔ DO hop + sub-millisecond synchronous local SQLite**.
3. **Unify scheduling via exact-time Alarms:** Replace the 15-minute cron (`worker/wrangler.toml`) and lazy-read duty materialization with DO Alarms—directly unlocking Slice 5 reminders without polling, leases, or fencing tokens.
4. **Enable real-time multi-device sync:** Add Hibernatable WebSocket invalidation hints so MCP edits appear immediately on PWA and Android without polling.
5. **Drop the SQLite trigger tax:** Replace the 439-line sync/version trigger tower (`worker/migrations/014_workspace_sync.sql`) with typed TypeScript emission inside `transactionSync`.
6. **Keep clients untouched for cutover:** Zero breaking changes to `/api/v2/*`, `/mcp`, `/mcp/admin`, or `/ui/*`.

### Non-Goals (for this migration)
- Multi-user accounts / tenant onboarding (though `WorkspaceDO` makes 1-DO-per-workspace trivial later).
- Rewriting PWA or Android sync engines (WebSocket hints are an additive Phase 5 optimization on top of existing `/api/v2/sync/delta`).
- Implementing Slice 3–7 feature schemas (this migration clears the runway so those land cleanly).

---

## 2. Target System Architecture

```mermaid
flowchart LR
    PWA["PWA (Local-first IDB)"]
    Android["Android (Local-first Room)"]
    MCP["Claude / Gemini (MCP + OAuth 2.1)"]
    Widget["Iframe Widget (/ui/*)"]

    subgraph CF["Cloudflare Edge"]
        Edge["Edge Router Worker (stateless)<br/>CORS · Auth · ClientGate · Routing"]
        OAuthDB[("D1 (OAuth only)<br/>or OAuthDO")]
        R2[("R2 (Optional)<br/>Cold backups / long notes")]

        subgraph DO["WorkspaceDO (Single-threaded Actor)"]
            RPC["RPC & HTTP/WS Handlers"]
            Exec["WorkspaceEngine<br/>(Commands · Sync · Reads · Duties)"]
            Alarm["DO Alarm Scheduler<br/>(Duties · Reminders · Compaction)"]
            WS["Hibernatable WebSockets<br/>(sync_hint broadcast)"]
            SQL[("Embedded SQLite<br/>(ctx.storage.sql)")]
        end
    end

    PWA -->|"REST v2 + WS"| Edge
    Android -->|"REST v2 + WS"| Edge
    MCP -->|"JSON-RPC /mcp"| Edge
    Widget -->|"Signed GET/POST"| Edge

    Edge -->|"OAuth token/client check"| OAuthDB
    Edge -->|"Workers RPC / WS forward"| RPC
    RPC --> Exec
    Exec <-->|"transactionSync (0ms RTT)"| SQL
    Exec -->|"On commit: setAlarm + notify"| Alarm
    Exec -->|"On commit: {epoch, watermark}"| WS
    Alarm --> Exec
    WS -.->|"Push sync_hint"| PWA
    WS -.->|"Push sync_hint"| Android
    Alarm -.->|"Scheduled snapshot"| R2
```

### Boundary Split: Edge Worker vs. `WorkspaceDO`

| Responsibility | Where it runs | Why |
| :--- | :--- | :--- |
| CORS `OPTIONS`, `/dev/*`, 404s | Edge Worker | Never wakes `WorkspaceDO` for preflight or bad requests. |
| `AUTH_TOKEN` check, `/ui/*` HMAC verify (`worker/src/sign.ts`), client gates (`worker/src/clientGate.ts`) | Edge Worker | Rejects unauthorized or stale clients at the nearest PoP in <1 ms. |
| OAuth 2.1 routes & access-token verification (`worker/src/oauth.ts`) | Edge Worker + D1 (initially) | Keeps OAuth completely independent during cutover; unauthenticated OAuth traffic never touches `WorkspaceDO`. Can optionally move to an `OAuthDO` in Phase 6 to eliminate D1 entirely. |
| All `/api/v2/*`, `/mcp`, `/mcp/admin`, `/ui/*` data operations | `WorkspaceDO` (via Workers RPC) | Colocates all domain planning, validation, reads, writes, and sync feed emission next to SQLite. |
| `/api/v2/sync/ws` WebSocket connections | Edge Worker (auth) → `WorkspaceDO` (`acceptWebSocket`) | Edge verifies bearer token once on upgrade; DO holds hibernated sockets and broadcasts commit hints. |
| Duties, reminders, `sync_feed` compaction | `WorkspaceDO.alarm()` | Exact-time firing, single-threaded, zero polling, no distributed locks. |

### Addressing & Placement
- Use a single logical workspace name for now: `env.WORKSPACES.idFromName('owner:default')` (with `{ locationHint: 'wnam' }` or the owner's home region on first creation).
- Routing through a `resolveWorkspaceId(auth)` helper means multi-workspace or shared-workspace support later is just changing the lookup key.

---

## 3. Storage, Transaction, and Sync Engine Redesign

### 3.1 The `SqlDriver` Abstraction (Prod DO + Instant Node Tests)

Right now, unit tests run via `worker/test/helpers/sqliteD1.ts` on Node's built-in `node:sqlite` (`DatabaseSync`), which is **already synchronous**. That makes a unified synchronous interface straightforward:

```ts
export interface SqlDriver {
  exec<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[];
  run(query: string, ...params: unknown[]): { rowsWritten: number };
  transactionSync<T>(fn: () => T): T;
}
```

- **Production (`DoSqlDriver`):** Wraps `ctx.storage.sql.exec(...)` and `ctx.storage.transactionSync(...)` (and optionally exposes `drizzle(ctx.storage, { schema })` for typed query building).
- **Unit Tests (`NodeSqlDriver`):** Wraps `node:sqlite`'s `DatabaseSync` with `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. All existing worker test files stay fast in Node.
- **Integration Tests (`@cloudflare/vitest-pool-workers`):** Tests real `WorkspaceDO` RPC, `ctx.blockConcurrencyWhile`, Alarms, WebSocket hibernation, and PITR bookmarks in Miniflare/workerd.

> [!IMPORTANT]
> **`transactionSync` must be strictly synchronous.** Any async operation (notably `crypto.subtle.digest` in `commandHash` in `worker/src/domain/commands.ts` and `derivedId` in `worker/src/adapters/runner.ts`) runs **before** entering `transactionSync`. Because `WorkspaceDO` is single-threaded and only yields at `await`, nothing can interleave during the synchronous transaction.

### 3.2 Write Path: Before vs. After

```mermaid
sequenceDiagram
    participant C as Client / MCP
    participant E as Edge Worker
    participant D as WorkspaceDO (SQLite)

    C->>E: POST /api/v2/changes (or MCP tool)
    E->>E: Auth + ClientGate + Valibot parse
    E->>D: RPC applyChanges(envelope)
    D->>D: await commandHash(envelope)
    rect rgb(235, 245, 255)
        Note over D: transactionSync() — 0 network hops, no statement limit
        D->>D: 1. Check command_receipts (idempotent replay?)
        D->>D: 2. Read current entities, revisions, links, hierarchy
        D->>D: 3. Validate invariants & blocks/hierarchy cycles in TS
        D->>D: 4. Apply row INSERT/UPDATE/DELETEs
        D->>D: 5. Bump entity_versions / workspace_versions
        D->>D: 6. Append sync_feed + command_audit + command_receipts
    end
    D->>D: scheduleNextAlarm() (if duty/reminder changed)
    D->>D: broadcastSyncHint({ epoch, watermark })
    D-->>E: ChangesResult
    E-->>C: 200 JSON
```

### 3.3 Complexity That Gets Deleted

Moving into `WorkspaceDO` lets us strip out a large amount of defensive D1 scaffolding:

| Current D1 workaround | File | Replacement in `WorkspaceDO` |
| :--- | :--- | :--- |
| `MAX_ATOMIC_STATEMENTS = 100` & `capacity_exceeded` | `worker/src/storage/apply.ts` | Deleted. Transactions are unbounded by statement count (`restore_workspace` works on any workspace size). |
| Deliberate `NOT NULL` / `CHECK` abort guards + post-failure re-diagnosis | `worker/src/storage/apply.ts`, `worker/src/db.ts` | Deleted. Normal `if` checks inside `transactionSync` throw `CommandError` directly and roll back cleanly. |
| `LIMIT 94` delete-context cap | `worker/src/storage/deletion.ts` | Deleted. Read all affected children/links inside `transactionSync`. |
| 3-attempt stale-read retry loop & `t_probe00` structural probe | `worker/src/adapters/runner.ts` | Deleted. MCP verb reads, compiles, pins, and commits inside one `transactionSync`. |
| 439-line `sync_*` and `entity_versions` SQLite trigger tower (recreated on every column migration) | `worker/migrations/014_workspace_sync.sql`, `015_task_date_roles.sql` | Deleted (in Phase 4 once all writes go through `WorkspaceEngine`). A single typed `MutationLedger.record(...)` helper writes `entity_versions`, `workspace_versions`, and `sync_feed` inside `transactionSync`. |
| Duplicate `change_feed` table | `shared/schema.ts` | Dropped in Phase 4 (`sync_feed` + `command_audit` already supersede it). |
| 1,185-line `DB` god-class | `worker/src/db.ts` | Split into `CommandExecutor`, `SyncStore`, `QueryService`, `DutyScheduler`, `ExportRestoreService`. |

> [!NOTE]
> **Why keep `action_log` compatible?** Existing PWA/Android sync schemas and `/api/v2/sync/snapshot` expect the `action_log` entity family. During cutover, keep `action_log` intact; unifying `action_log` + `command_audit` can happen later as an intentional v3 sync protocol bump rather than coupling it to the storage migration.

---

## 4. Schema Migrations, Backups, and Compaction Inside `WorkspaceDO`

### 4.1 In-DO Migration Runner
D1's `wrangler d1 migrations apply` does not apply to DO SQLite. Instead:
1. Keep `shared/schema.ts` as the single source of truth for table types and Drizzle diffs.
2. Bundle ordered SQL migration strings into a TypeScript module (`worker/src/workspace/migrations/index.ts`, with a Vitest snapshot test asserting parity with `shared/schema.ts`).
3. In `WorkspaceDO`'s constructor, run unapplied migrations inside `ctx.blockConcurrencyWhile`:

```ts
constructor(ctx: DurableObjectState, env: Env) {
  super(ctx, env);
  this.driver = new DoSqlDriver(ctx.storage);
  ctx.blockConcurrencyWhile(async () => {
    applyWorkspaceMigrations(this.driver);
    this.ensureAlarmScheduled();
  });
}
```

Each migration runs inside `transactionSync`, records `(id, applied_at)` in `_schema_migrations`, and is idempotent across restarts.

### 4.2 Backups & Disaster Recovery
- **Built-in DO PITR:** SQLite-backed Durable Objects provide a 30-day Point-in-Time Recovery bookmark API (`storage.getCurrentBookmark()` / `storage.onNextSessionRestoreBookmark()`). Expose an `/mcp/admin` or owner-only diagnostic action to inspect/bookmark before risky operations.
- **Portable v2 Export/Restore:** `/api/v2/export` and `/api/v2/restore` stay first-class, and removing the 100-statement limit makes `restore_workspace` viable for full production workspaces.
- **Optional R2 Nightly Snapshot:** Once a day, the DO Alarm can write a gzipped `export_workspace` JSON blob to R2 (with 30-day lifecycle expiry) for an off-DO cold backup.

### 4.3 `sync_feed` Compaction
Today `worker/migrations/014_workspace_sync.sql` notes that `sync_feed` grows forever. Add a daily maintenance pass in `WorkspaceDO.alarm()` that deletes `sync_feed` rows older than e.g. 30 days (keeping at least the latest 5,000 events) and advances `sync_metadata.retention_floor` monotonically. Clients offline longer than 30 days automatically get `sync_reset_required (history_expired)` and re-bootstrap cleanly.

---

## 5. Exact-Time Scheduling with DO Alarms

Today, duties rely on a 15-minute cron (`worker/src/scheduled.ts`) **plus** defensive `await db.materializeDueDuties()` calls on read endpoints (`worker/src/api.ts`, `worker/src/commands.ts`, `worker/src/mcp.ts`).

In `WorkspaceDO`, replace all of that with a single unified alarm scheduler:

```ts
function computeNextAlarmMs(driver: SqlDriver, nowIso: string): number | null {
  const nextDuty = driver.exec<{ at: string | null }>(
    `SELECT MIN(next_occurrence_at) AS at FROM duties
     WHERE status = 'active' AND next_occurrence_at IS NOT NULL`,
  )[0]?.at;

  // Future Slice 5 seam:
  // const nextReminder = driver.exec<{ at: string | null }>(
  //   `SELECT MIN(fire_at) AS at FROM reminders WHERE status = 'armed'`
  // )[0]?.at;

  // Daily compaction seam (e.g., 04:00 UTC)
  const candidates = [nextDuty /*, nextReminder, nextCompaction */]
    .filter((v): v is string => v !== null)
    .map(iso => Date.parse(iso))
    .filter(ms => Number.isFinite(ms));

  return candidates.length === 0 ? null : Math.min(...candidates);
}
```

### Invariants
1. **Recompute on every state change that affects schedules:** Any commit modifying `duties` (and later `reminders`), plus the DO constructor on cold start, calls `scheduleNextAlarm()` which invokes `ctx.storage.setAlarm(nextMs)` (or `deleteAlarm()` if none).
2. **`alarm()` is bounded and self-rescheduling:** When `alarm()` fires, it materializes due duties (capped at e.g. 200 instances per invocation so CPU stays well under limits), emits `sync_hint` to connected WebSockets if anything was created, and calls `scheduleNextAlarm()`. If more overdue work remains, it sets the next alarm for `Date.now() + 1000`.
3. **Reads become pure reads:** Once Phase 4 verifies Alarms in production, remove `materializeDueDuties()` from `GET /api/v2/sync/snapshot`, `POST /api/v2/sync/delta`, and `show_tasks`—making reads strictly side-effect-free and faster.
4. **Slice 5 (Reminders) plugs straight in:** Because the DO is single-threaded, there are no concurrent workers racing to deliver the same reminder—so distributed leases and fencing tokens are unnecessary. Outbound Web Push `fetch()` calls happen after `transactionSync` marks the delivery attempt, with retry backoff scheduled via the same `setAlarm` loop.

---

## 6. Real-Time Sync via Hibernatable WebSockets

Keep the sync protocol simple: **WebSockets are a wake-up signal, not a second replication protocol.**

### Endpoint & Auth
- `GET /api/v2/sync/ws` (with `Upgrade: websocket`).
- **Auth:** Because browser `WebSocket` APIs cannot set arbitrary `Authorization` headers, issue a short-lived (60s), single-use HMAC-signed WebSocket ticket via `POST /api/v2/sync/ws-ticket` (authenticated with normal Bearer token), then connect to `/api/v2/sync/ws?ticket=...` (Android can pass `Authorization: Bearer` directly on the upgrade request).
- Edge Worker verifies the ticket/token and forwards the upgrade request to `WorkspaceDO.fetch(request)`.

### Inside `WorkspaceDO`
- Accept with `this.ctx.acceptWebSocket(server, [clientType])` so Cloudflare **hibernates** the DO when idle (zero duration billing while connections stay open).
- Configure automatic heartbeat responses without waking the DO:
  ```ts
  this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  ```
- Whenever any transaction advances `sync_metadata.watermark` (from PWA, Android, MCP, or Alarm), broadcast one tiny JSON frame to all `this.ctx.getWebSockets()`:
  ```json
  { "type": "sync_hint", "epoch": 1, "watermark": 482 }
  ```
- Clients compare `(epoch, watermark)` against their local cursor; if ahead, they trigger their existing `pullWorkspace` (`/api/v2/sync/delta`). If the socket drops or misses a frame, normal periodic/focus-triggered HTTP delta sync recovers automatically.

---

## 7. Live Data Migration Strategy (Zero Data Loss)

### Option A vs. Option B for Seeding `WorkspaceDO` from D1

| Aspect | Option A: v2 Export → Restore | Option B: Direct Raw Table Copy (Recommended) |
| :--- | :--- | :--- |
| User data (`tasks`, `projects`, `duties`, `links`, `preferences`, `planning_settings`, `action_log`) | Preserved | Preserved |
| `command_receipts` & `command_audit` | **Lost** (excluded from portable v2 export) | **Preserved** (in-flight client retries stay idempotent) |
| `entity_versions` tombstones & exact revisions | **Reset** (all clients forced to `epoch_changed` re-bootstrap) | **Preserved** (clients continue delta sync seamlessly without losing pending-op bases) |
| `sync_metadata` & `sync_feed` | Reset to new epoch | Preserved (plus optional epoch bump only if desired) |
| Implementation effort | Minimal (reuses existing code) | Small (~120 LOC migration endpoint reading D1 tables and writing into `WorkspaceDO` in one `transactionSync`) |

**Recommendation: Option B (Direct Raw Table Copy)** for the live production cutover, verified by comparing canonical `readWorkspaceSnapshot()` SHA-256 hashes between D1 and `WorkspaceDO` before flipping traffic. Keep Option A (`export_workspace` / `restore_workspace`) as the portable backup/DR tool.

### Cutover Sequence (Downtime: ~5–10 seconds)
1. Deploy Worker containing **both** D1 binding (`env.DB`) and `WorkspaceDO` binding (`env.WORKSPACES`), with `STORAGE_BACKEND = "d1"` (live traffic still on D1).
2. Flip `MAINTENANCE_READ_ONLY = "true"` (rejects writes with `503` retryable; PWA and Android safely hold pending ops in their local queues).
3. Run the owner-authenticated admin migration endpoint (`POST /api/admin/migrate-d1-to-do`):
   - Reads all 16 workspace tables from D1 (`projects`, `duties`, `tasks`, `task_links`, `user_preferences`, `action_log`, `planning_settings`, `planning_working_hours`, `command_receipts`, `command_audit`, `change_feed`, `workspace_versions`, `entity_versions`, `sync_metadata`, `sync_aux_versions`, `sync_feed`) plus `sqlite_sequence` in a batch read snapshot.
   - Calls `WorkspaceDO.rpcImportRawD1Dump(dumpJson)` (via `DoWorkspaceBackend.importRawD1Dump`), which drops workspace triggers, clears and inserts all rows verbatim in FK order, syncs `sqlite_sequence`, runs `PRAGMA foreign_key_check`, and restores all 60 triggers inside `transactionSync`.
   - Compares `sha256(canonicalJson(d1Snapshot))` against `sha256(canonicalJson(doSnapshot))`, checks row counts across all 16 tables, verifies cursor equality (`{ epoch, sequence, retentionFloor }`), and verifies `sqlite_sequence` bounds. Aborts on any mismatch.
4. Flip `STORAGE_BACKEND = "do"` and `MAINTENANCE_READ_ONLY = "false"`.
5. Keep D1 untouched (read-only) for 7–14 days as an instant rollback fallback.

> [!WARNING]
> **Rollback caveat:** Once new writes land in `WorkspaceDO` after Step 4, rolling back to D1 without exporting from `WorkspaceDO` would lose post-cutover writes. Because `WorkspaceDO` exposes `/api/v2/export`, always verify basic read/write/sync smoke tests immediately after Step 4 before declaring cutover complete.

---

## 8. Phased Implementation Plan

### Phase 0 — Preparation & Contract Cleanup (1–2 days)
- **Retire or isolate v1 REST:** Confirm PWA `pwa/src/api/pendingOps.ts` no longer needs legacy `/api/tasks/*` write endpoints (or keep read-only `/ui/*` via the v2 engine). Removing legacy v1 CRUD before migrating cuts migration scope by ~35%.
- **Update `worker/wrangler.toml`:**
  - Bump `compatibility_date` to a 2025+ date (required for Workers RPC + SQLite DO features).
  - Add Durable Object binding and SQLite migration tag:
    ```toml
    [[durable_objects.bindings]]
    name = "WORKSPACES"
    class_name = "WorkspaceDO"

    [[migrations]]
    tag = "v1"
    new_sqlite_classes = ["WorkspaceDO"]
    ```
- **Verify `wrangler deploy --dry-run`** cleanly bundles the DO class export.

### Phase 1 — `SqlDriver`, `WorkspaceEngine`, and `WorkspaceDO` Skeleton (3–4 days)
- Create `worker/src/workspace/` (and `NodeSqlDriver` in `worker/test/helpers/nodeSqlDriver.ts`):
  - `sqlDriver.ts` (`SqlDriver`, `DoSqlDriver`, strictly Workers-safe)
  - `migrations/index.ts` (initial baseline matching current schema, minus `oauth_*` tables)
  - `WorkspaceEngine.ts` (orchestrates synchronous `CommandExecutor`, `SyncStore`, `QueryService`, `DutyScheduler`, `ExportRestoreService`)
  - `WorkspaceDO.ts` (thin `DurableObject` class exposing typed RPC methods, `alarm()`, and `fetch()` for WS)
- Port existing storage readers (`entity.ts`, `link.ts`, `deletion.ts`, `sync.ts`) and command execution (`applyChanges`, `previewChanges`, `restoreWorkspace`) to run synchronously on `SqlDriver` inside `transactionSync`.
- Remove `MAX_ATOMIC_STATEMENTS` enforcement, `bindPreCheckGuard` SQL hacks, and `runner.ts` retry loop inside the new engine.
- **Verification:** Run the full existing `worker/test/` suite against `NodeSqlDriver`, plus add a `@cloudflare/vitest-pool-workers` integration test file exercising real `WorkspaceDO` RPC, rollbacks, `restore_workspace` with >150 entities, and cold-start migrations.

### Phase 2 — Edge Router Refactor & Live Migration Tooling (1–2 days)
- Update `worker/src/index.ts` so `/api/v2/*`, `/mcp`, `/mcp/admin`, and `/ui/*` dispatch through a `WorkspaceBackend` interface implemented by both legacy `DB` (D1) and `WorkspaceDO` RPC stub, toggled by `env.STORAGE_BACKEND`.
- Keep `worker/src/oauth.ts` on `env.DB` (D1) so OAuth stays untouched during cutover.
- Build and test `POST /api/admin/migrate-d1-to-do` (with dry-run checksum verification) against a local D1 database populated with realistic production-like data (including long legacy kickoff notes, duties, subtasks, links, and receipts).

### Phase 3 — Production Cutover & Bake Period (1 day + 1 week soak)
- Execute the cutover sequence from Section 7.
- Run smoke checks:
  - PWA sync (delta pull + offline edit + flush)
  - Android sync (delta pull + quick add + duty edit)
  - Claude/Gemini MCP (`find`, `get_context`, `add_task`, `preview_changes`, `apply_changes`)
  - `/ui/active` signed widget
  - `/api/v2/export` + `/api/v2/restore` preflight on the full live workspace (verifying >100-statement restore now passes)

### Phase 4 — Post-Cutover Simplification & Exact-Time Alarms (2–3 days)
- Rely solely on `WorkspaceDO.alarm()` (implemented in Phase 1) for duty materialization plus add daily `sync_feed` compaction; remove `*/15 * * * *` duty materialization from `worker/src/scheduled.ts` (keep a daily cron only for `purgeExpiredOAuth` while OAuth remains in D1).
- Remove lazy `materializeDueDuties()` calls from read endpoints.
- Delete the legacy D1 backend code (`worker/src/db.ts`, `worker/src/storage/apply.ts` D1 batching, `STORAGE_BACKEND` toggle).
- Drop the SQLite sync/version trigger tower via a DO migration and switch to typed TypeScript emission in `MutationLedger` inside `transactionSync`. Drop unused `change_feed` table.

### Phase 5 — Real-Time Sync Push (Hibernatable WebSockets) (2 days)
- Add `POST /api/v2/sync/ws-ticket` and `GET /api/v2/sync/ws` in the Edge Worker + `WorkspaceDO`.
- Broadcast `{ type: "sync_hint", epoch, watermark }` on every workspace commit.
- Update PWA (`pwa/src/hooks/useSync.ts`) and Android (`SyncEngine.kt`) to subscribe while foregrounded and trigger immediate `pullWorkspace` on hint receipt, keeping polling/focus-refresh as fallback.

### Phase 6 — Optional Full D1 Decommission (1 day)
- Move `oauth_codes`, `oauth_clients`, and `oauth_tokens` into a dedicated `OAuthDO` (or keep them in D1 — D1 is free and already works well for global edge OAuth reads).
- Remove unused `[[d1_databases]]` binding if moved, and remove `worker/migrations/` D1 scripts.

---

## 9. Target Directory Layout (`worker/src/`)

```text
worker/src/
  index.ts                 # Stateless Edge Worker: CORS, auth, clientGate, OAuth, WS ticket, RPC routing
  oauth.ts                 # OAuth 2.1 server (stays at edge)
  sign.ts                  # HMAC signing for /ui/* and WS tickets
  clientGate.ts            # Protocol version gates
  workspace/
    WorkspaceDO.ts         # DurableObject class: RPC entrypoint, alarm(), Hibernatable WebSockets
    WorkspaceEngine.ts     # Pure synchronous facade over SqlDriver (fully testable in Node)
    sqlDriver.ts           # SqlDriver + DoSqlDriver (NodeSqlDriver lives in worker/test/helpers/)
    mutationLedger.ts      # Typed entity_versions / workspace_versions / sync_feed writer (replaces SQL triggers)
    commandExecutor.ts     # Receipt replay, planning, synchronous atomic execution
    syncStore.ts           # Snapshot, delta, cursor validation, compaction
    queryService.ts        # find, get_context, get_history, SQL/FTS5 queries
    dutyScheduler.ts       # Duty materialization + next-alarm calculation (+ future Slice 5 reminders)
    exportRestore.ts       # Uncapped v2 export/restore + one-time D1 raw import
    migrations/
      index.ts             # Bundled SQL migrations + runner
  domain/                  # Pure domain planners (unchanged, reused directly)
  adapters/                # MCP thin adapters (simplified: no retry loop)
  mcp.ts, toolSurface.ts, reads.ts, commands.ts, foundation.ts, ui.ts, app-ui.ts
```

---

## 10. Resolved Decisions & Status

1. **Implementation scope (this pass):** Phases 0–2 are complete and cutover-ready (`STORAGE_BACKEND` toggle, `WorkspaceDO`, `MAINTENANCE_READ_ONLY` freeze, and Option B live migration). Phases 3–6 remain out of scope for this pass.
2. **OAuth storage:** Keep OAuth tables (`oauth_codes`, `oauth_clients`, `oauth_tokens`) on D1 (`env.DB`) long-term so edge OAuth validation stays low-latency and reversible.
3. **Legacy v1 REST endpoints:** Retired in Phase 0 (`/api/tasks*`, `/api/projects*`, `/api/action-log`, `/api/export`, `/api/import` return `404`), while `worker/src/db.ts` (`DB`) stays intact until Phase 4 so D1 remains a clean fallback target and parity reference.
4. **Cutover method:** **Option B (Direct Raw Table Copy)** via owner-only `POST /api/admin/migrate-d1-to-do` preserves receipts, `command_audit`, `entity_versions` tombstones, and sync cursors, verified by 16-table row counts and canonical `readWorkspaceSnapshot()` SHA-256 checksums.
5. **DO location hint:** Initialize the singleton workspace (`owner:default`) with `locationHint: 'wnam'` (US West).
