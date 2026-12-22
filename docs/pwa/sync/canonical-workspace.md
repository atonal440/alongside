# Canonical workspace and staged pulls

Slice 2f's first increment gives the PWA a durable copy of the server's committed
workspace, separate from the legacy `tasks`/`projects`/`links` stores and the
pending-op queue. Nothing in the UI or the legacy sync flush reads it yet; later
increments overlay ordered optimistic commands on top of it.

## What is stored

IDB version 5 adds two stores. `canonical_entities` holds one versioned `SyncEntity`
image per identity (`task:t_…`, `link:["t_a","t_b","blocks"]`, `planning_settings:workspace`,
…), live rows and retained tombstones alike. `canonical_meta` holds the cursor
(`{epoch, sequence}`) the images are current through and the `source` (API base) they
came from. A cache written for another server reads as a miss. The structural revision
is deliberately not stored: the delta contract never refreshes it, so any copy would be
stale after the first write; read it with an entity-version lookup when needed.

The store is a **derived cache**. `idbReadCanonical` parses every record through the
shared sync schemas and verifies identity keys and live references; anything corrupt,
partial, dangling or from another server reads as "no canonical state" (with a console
warning naming the problem) instead of being repaired in place, and the next pull
re-bootstraps. All writes are single transactions that abort as a whole on any failure,
including a synchronous put error, so a partial store cannot be committed. Logout clears
the store with the rest of the local data.

The v4→v5 upgrade only adds stores, so existing tasks and queued ops are untouched. An
open connection closes itself on `versionchange`, so a newer tab can upgrade instead of
hanging behind it (tabs running pre-v5 code cannot do this and must be closed once).

## Reconciling a pull

`pullWorkspace(config)` (in `pwa/src/sync/pull.ts`) is the only writer:

1. No stored state → fetch a snapshot and replace the store in one transaction. An
   unreadable store is reported as the `cache_invalid` bootstrap reason.
2. Otherwise request delta pages from the stored cursor. The first page omits the
   watermark; every continuation sends the latest returned cursor and the first
   page's watermark, with a page limit of 500 and a page bound of 1,000 (a backlog
   past the bound bootstraps from a snapshot, which is cheaper than replaying it).
3. Pages are staged in memory. `applyStagedPull` (pure, in `pwa/src/sync/canonical.ts`)
   requires each page to start exactly where the previous one ended in the same epoch,
   the watermark to stay fixed, the last page to have `hasMore:false`, and every
   image's revision to be strictly above the stored revision for its identity. Only
   after all pages are applied does it check that live references resolve
   (`findDanglingReference`, shared with the snapshot schema), since a page may split a
   source transaction.
4. Success commits only the changed images plus the new cursor in a single IDB
   transaction that first compares the stored cursor with the one the pull started from.
   If another tab committed in between, the commit writes nothing and the pull is
   reconciled once against the new state (`unchanged` when nothing moved).

The tab keeps the last validated workspace in memory and checks only the stored cursor
to decide whether it is still current, so unchanged polls do not re-parse the store.

Failure handling keeps stored state intact. Network, auth, rate-limit and 5xx
failures return `{kind:'failed', result}` for the caller's existing retry policy, and
storage errors return `{kind:'failed', result:{kind:'storage'}}` rather than rejecting.
HTTP 409 with `syncReset` diagnostics (epoch change, expired history, impossible
cursor) triggers one fresh bootstrap that replaces the old epoch wholesale. A staged
pull that fails reconciliation (revision regression, gap, moved watermark, dangling
final state) logs the reason and also falls back to one bootstrap rather than
committing a guess. Other 409s are not treated as resets. Concurrent callers with the
same credentials share one in-flight pull; pass `{fresh:true}` after your own write to
run a pull that starts after the in-flight one, and different credentials never share.

## Overlaying pending commands

`overlayPendingOps(canonical, ops)` (`pwa/src/sync/overlay.ts`) is the pure projection the
UI will read: canonical live tasks, projects and links with the queued ops replayed in
queue order. It reuses the local mutation rules (`applyUpdate`, `applyComplete`), never
mutates its inputs, and never throws. An op that cannot apply to the current state (task
gone, duplicate create, invalid edit, missing link endpoint) is skipped and reported in
`outcomes[i]` with a reason, and later ops still run. That reporting is the hook for the
retained-conflict and rebase work: nothing here drops or rewrites the queue.

## Retained failed intent

IDB v6 adds a `retained_ops` store. When the legacy flush hits a durable 4xx (including
409), the op is written there with `{kind:'rejected', status, message}` *before* it leaves
the queue, so the user's intended change is no longer lost; a refused `task.create` also
retains its queued dependents as `{kind:'dependency', dependsOn}`, in queue order.
Retained ops never flush again and are not overlaid. Auth/429/network/5xx stay retryable
and are never retained. Reads parse each record (`parseRetainedOp`, embedding
`parsePendingOp`) and skip malformed ones with a warning; logout clears the store. The
toast and resync behaviour is unchanged.

The sidebar's "Needs attention" list (`RetainedOps`) shows each retained op with its
reason. **Retry** (`retryRetainedOp`) re-queues the op with fresh attempts and requests a
sync; retrying a refused create re-queues it together with the dependents retained
because of it, in original order, and restores its local placeholder task. **Discard**
abandons the op (and those dependents). The buttons pause briefly after each action, since the next
change moves up under the pointer.

**Review** (refused task edits only) is the inspectable rebase. `rebaseView` diffs the
edit against the task as the app now holds it (already resynced to server truth after the
rejection): each field shows current → intended, and fields the task already has are
disabled. `retryRebased` re-queues an edit containing only the checked fields, or just
discards when none are checked. A target task that no longer exists hides Retry. The
comparison uses the legacy task list; it moves to the canonical overlay when that is wired
into UI state. Retry on other ops stays a plain resubmit.

## The read path

There is no separate task/project/link mirror (IDB v7 deleted it). What the UI shows is always
**canonical workspace + pending-op queue replayed**:

- `loadView(source)` (`pwa/src/sync/view.ts`) builds it from the stored canonical workspace (via
  `currentWorkspace`, which reuses `pull.ts`'s validated in-memory copy while the stored cursor
  matches) and the queue, with no network. It is used on boot and after every user write.
- `useSync` flushes the queue, then calls `refreshFromCanonical` (`pwa/src/sync/refresh.ts`):
  `pullWorkspace` (fresh, so it starts after the flush's writes) then the same replay. Offline or
  failed pulls report offline and change nothing stored.
- Writes (`pwa/src/context/actions.ts`) only queue a command, dispatch the replayed view and ask for
  a sync; they never call the server.

Consequences: an offline-created task or edit survives every refresh because its queued op is
replayed; a refused write vanishes on the next refresh because it left the queue (it is retained for
review); and there is no second copy of server state to drift from the canonical one.

`flushPendingOps` is single-flight: overlapping callers (React StrictMode's doubled effects, a
service-worker nudge mid-cycle) share one run, because two concurrent flushes sent the same
queued create twice and duplicated the task.

`npm run e2e` (`scripts/e2e-canonical.mjs`) drives this path in a real browser against a local
worker and PWA: server-created tasks arriving, online add once, offline add surviving a reload
and flushing exactly once, a refused edit retained and discardable, and a server-side delete
propagating. Offline is simulated by blocking the API origin, since the dev server has no service
worker to serve the app shell offline. It needs `playwright` resolvable
(`PLAYWRIGHT_MODULE=/path/to/playwright` to point at one). `npm run e2e:stack` starts the worker
and PWA itself, runs the script and tears both down (after
copying `worker/.dev.vars.example`); it takes about 30 seconds locally. CI runs it as a separate
`E2E sync` job in `checks.yml`, in parallel with the Worker and PWA jobs, with Playwright pinned
and installed outside the repo lockfiles and its browser cached; logs and a failure screenshot
upload as an artifact on failure.

## Reliable command queue

User writes are queued as `command` ops (`pwa/src/sync/intent.ts`), each one server command
(`/api/v2/changes`) for one identity: a multi-field edit becomes a content command, a type command,
a schedule command and so on (`intentsFromPatch`, which only emits fields that actually changed). A
command op stores a stable `commandId`, an `Intent`, and `base`: the revision of the written
identity it was made against.

- **Guards.** `predictBase` (`base.ts`) computes `base` at queue time: the canonical revision of the
  identity (live or tombstone, null if unseen) plus one for each queued command that writes it
  first. A create has `base: null` and uses a client-minted task ID, so nothing is rebound after it
  flushes. If another device wrote the entity meanwhile the server's revision differs and the
  command is refused with `revision_conflict`; nothing is silently overwritten.
- **Rows a change moves along.** Moving a task to another project moves its steps at every level, and deleting a project
  takes its tasks and routines out of it. `withAffected` (`affected.ts`) records those rows in the intent when it is
  queued, a retry included, each with its predicted revision. `intentWrites` counts them, so an edit queued behind the
  move gets the right `base`. The command sends the list and the worker refuses it as a conflict if the rows differ,
  so nothing moves that the user did not see. These rows keep their `updated_at`: apps read it as when a task was finished.
- **Sending.** `sendCommand` (`api/sync.ts`) asks the server for the target row and the aggregate
  (structural) revision just before sending, builds the envelope (`envelope.ts`, which parses it
  with the shared schema), **persists it on the op before the first send**, and resends exactly
  that payload under the same command ID on any retry. A lost response is therefore replayed by
  the server's receipt, never applied twice. Only a `structural_conflict`, which proves nothing
  was applied, discards the stored envelope and rebuilds once with the new aggregate revision.
- **Outcomes.** Success drops the op. `revision_conflict` retains it as a `conflict` with the
  server's current revision; other 4xx are retained as `rejected`; 5xx/network/426 keep it queued and halt the flush.
- **After a refusal.** `heldBehind` (`api/syncPolicy.ts`) picks the later commands that can no longer be sent; they are
  retained too, as a `dependency`. Behind a refused create that is everything that needs what it would have made
  (`intentNeeds`): for a project its subprojects, the tasks and routines going into it and the steps of those tasks; for a
  tag, what it was being put on (a refused rename holds back none of that).
  Behind any refusal it is every command that writes an identity the refused one wrote. Both rules also apply behind a
  held command. A command's
  `base` was predicted assuming the refused command would land, so it no longer means anything, and
  another device's write could make it match by coincidence (focus, then delete, a task at rev 1; a
  second device edits it to rev 2; the focus conflicts and the delete's base 2 would match and delete
  unseen changes). They wait for an explicit retry, which predicts a fresh base. Each held command gets its
  own Retry in "Needs attention" once the refused command, and anything else held before it, has been
  retried or discarded (`isWaitingBehindRefusal`). They are never re-queued as a group the way a refused
  create's dependents are, so retrying a rename cannot also send a delete made after it. A retried
  change keeps its `created_at`, so one that is refused again still comes before the changes made after it.
  A refused create takes along only what needs what it creates; an edit of a task that already existed stays on its own.
  There are two exceptions (`retainedGroup`). The end and the create of a routine's schedule change are
  retried or discarded together, and the create is never offered alone, so two are not left side by side.
  The held parts of one save of a reminder go along with the refused part, since one edit can be several commands.
- **Unresolved sends.** When the flush halts (5xx, network, 426) the sync cycle does not pull: a
  command the server committed whose reply was lost (a gateway 502/504 after the write) would be
  absorbed into canonical while still queued, `predictBase` would count it twice, and the next edit
  would be retained as a false conflict. The cycle shows the stored workspace with the queue replayed
  (`loadView`) and the next cycle, after the queued command replays from its saved envelope, pulls.
- **Landed ledger.** Skipping the pull would otherwise lose commands that succeeded earlier in the same
  flush (they leave the queue but canonical has not seen them). IDB v8 adds `landed_ops`: an accepted
  command moves from the queue to the ledger in one transaction, together with the revision the server
  gave each identity it wrote (from the response's `changes`). `opsAhead(canonical)` (`sync/ledger.ts`)
  reads the ledger and queue in one snapshot and returns the queue plus every landed command canonical
  has not caught up to, i.e. some written identity is still below its recorded revision. Revisions only
  grow, so this is exact: a pull that overlaps the landing, a crash before the ledger is tidied, or a
  concurrent cycle can neither double count a command nor hide one. The view replays that list and
  `predictBase` counts it. `refreshFromCanonical` deletes entries one pull after canonical shows them (so
  a reader holding an older canonical read still finds the entry); logout clears the ledger. A command
  whose response can't be read just leaves the queue, as before. This mirrors Android's `landed` list.
- **Rebase.** Retrying a retained command makes a new command (new ID, `base` predicted from the
  workspace as it is now), which is what resolves a conflict. For edits, **Review** works on the
  intent's fields exactly as it did for legacy edits, and "Retry selected" re-queues only those.
- **Overlay.** `overlayPendingOps` replays commands with `applyIntentToTask`, mirroring the server
  transitions (defer clears focus, focus clears defer, completion clears both).

Trade-off: a multi-field edit is several commands, applied or refused independently, because the
server writes each identity once per command batch and a conflict is easiest to review per family.
Queued ops from before this change are legacy REST ops; they still flush through the old route and
are overlaid as before, and nothing creates new ones.

## Version negotiation

Every PWA request carries `X-Alongside-Client: pwa/<protocol>`. The worker answers a write from a
browser that announces nothing or too old a protocol with 426 `upgrade_required` (see the
[API notes](../../api.md#client-protocol-and-the-write-gate)). On the client 426 is classified
transient, so the flush halts with ops kept in the queue (not retained, not dropped), and `useSync`
toasts once per cycle to reload; `consumeUpgradeRequired` carries the signal out of `apiRequest`.
Reads still work, so an old tab keeps showing data. The browser e2e probes the gate directly.

## Out of scope for this increment

Wiring the canonical store and overlay into reducer/UI state,  version negotiation and the capability
gate remain later 2f increments. The legacy queue and `syncFromServer` are unchanged.
