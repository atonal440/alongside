# PWA Sync Policy (`pwa/src/api/sync.ts`)

Every mutation in the PWA queues a command intent (`sync/intent.ts`) into IndexedDB (`idb/pendingOps.ts`) and triggers a single-flight flush (`flushPendingOps`) in `useSync.ts`.

## Building & Sending Commands

- **Context resolution (`localBuildContext`):** Non-structural task and duty edits (`task.content`, `task.type`, `task.schedule`, `task.dates`, `task.defer`, `task.focus`, `task.reopen`, `duty.content`, `duty.status`, `duty.next`, `duty.start`) check the locally cached canonical workspace first. When the entity exists at `op.base`, the envelope is built locally without a `POST /api/v2/entity` round-trip. The exception is `duty.content` on a routine that belongs to a project: the command is checked against the project's current revision, which the cached copy can be behind (a rename on another device), so it takes the server path. Structural commands (`*.create`, `task.delete`, `task.complete`, `task.project`, `link.*`) and cache misses read current revisions from `POST /api/v2/entity`.
- **Persisted envelopes & replay:** Before the first send, the built `CommandEnvelope` is persisted on `op.sent`. Retries after a dropped network/gateway response re-send the exact payload with the same `commandId` so the Worker replays its receipt instead of applying twice. A `structural_conflict` clears `op.sent` and rebuilds once from the server; a second clears it again and treats the graph as busy (transient).

## Failure Classification (`api/result.ts`)

| Outcome | Engine Behavior | User / Queue Effect |
| --- | --- | --- |
| **`2xx ok`** | Record written revisions in `landedOps` (`idbLandOp`) | Removed from pending queue; stays in UI overlay until a pull advances past those revisions |
| **`2xx contract`** on the write itself | Server applied write, reply failed validation | Removed from queue, sets `_unreconciled = true` so next cycle pulls even if a later op halts |
| **Durable `4xx`** (other than `401`/`403`/`408`/`426`/`429`, or local invalid build) | Move op to `retainedOps` (`conflict` with `currentRevision` or `rejected` with server message) | Toast notice + **Needs attention** banner above every screen (`RetainedOps.tsx`) with **Retry** (fresh `commandId` & predicted `base`) or **Discard**. Refused creates retain dependent ops; refused writes hold later commands touching the same identity as `dependency` |
| **Transient** (network error, `5xx`, `401`, `403`, `408`, `426`, `429`, double `structural_conflict`, unreadable reply to the `/api/v2/entity` read before a send) | Increment `op.attempts`, return `halted: true`, preserve queue order | At `ATTEMPTS_CAP = 25`, surfaces a one-time notice per session. `runSyncCycle` (`sync/cycle.ts`) skips `refreshFromCanonical` while `halted && !unrecorded` and returns the stored view |

An error status with a body this build cannot parse (a gateway's own page) is classified by its status alone.

Behaviour shared with Android is specified in [`shared/sync-parity-cases.json`](../../shared/sync-parity.md); change it there first.

## Background Polling (`hooks/useSync.ts`)

- Flushes + pulls on startup and on a `30s` interval while the tab is visible (`!document.hidden`).
- Pauses timer ticks while hidden, then runs `doSync()` immediately when `visibilitychange` returns to visible or the browser fires `online`.
- `426 upgrade_required` sets the upgrade notice flag while keeping queued offline work intact.
