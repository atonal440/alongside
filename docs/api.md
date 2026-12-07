# REST API Reference

The Alongside worker exposes a REST API used by the PWA. All endpoints require a bearer token and return JSON.

**Base URL:** `http://localhost:8787` (local) or your deployed worker URL.

**Auth:** `Authorization: Bearer {AUTH_TOKEN}` on every request.

**CORS:** All origins allowed (`Access-Control-Allow-Origin: *`). Preflight OPTIONS requests return 200 with allowed methods and headers.

---

## v2 temporal foundation

These authenticated, read-only endpoints return `contractVersion: 2`. They
share strict schemas and domain behavior with MCP. See
[temporal foundation](shared/temporal-foundation.md) for boundaries, errors,
feature gates, and legacy compatibility.

| Endpoint | Input | Result |
| --- | --- | --- |
| `GET /api/v2/capabilities` | Optional `timezone` query | Server time, interpreted zone/source, setup requirement, implemented features/limits and delivery configuration |
| `POST /api/v2/resolve-time` | Tagged structured input below | UTC minute `at`, interpreted zone/source, server time, inclusive/exclusive comparison |
| `POST /api/v2/quick-add/interpret` | `{ "rest": "..." }`: quick-add text with dates, times and repeats already cut out (max 500 chars) | `{ title, notes, task_type, model, millis }`; see [quick-add interpretation](worker/quick-add.md) |
| `POST /api/v2/legacy-dates/preview` | Optional `timezone`, `after` task ID, `limit` (1–500, default 100) | Dry-run target candidates preserving originals/provenance, unresolved rows and next cursor |

Resolve examples:

```json
{"kind":"wall_time","date":"2026-11-01","time":"01:30","timezone":"America/Los_Angeles","disambiguation":"later"}
```

```json
{"kind":"date_boundary","date":"2026-09-30","role":"deadline","timezone":"America/Los_Angeles"}
```

```json
{"kind":"offset","point":{"kind":"date","date":"2026-09-30","timezone":"America/Los_Angeles"},"offset":{"kind":"elapsed_minutes","minutes":-15},"dateAnchorTime":"09:00"}
```

Calendar offsets use `{"kind":"calendar_days","days":1,"localTime":"09:00"}`.
`dateAnchorTime` is required only for elapsed offsets from a date point and
rejected otherwise. Offset DST errors identify the submitted anchor field.
Unknown keys, duplicate queries, unsupported queries and explicit null return
400. Omitted zone uses a configured workspace zone or explicitly reported UTC
fallback. DST folds require a choice; gaps return alternatives. Errors use
`{"contractVersion":2,"error":{"code":...,"path":...,"message":...,"retryable":false,"recoveryHint":...}}`.
Legacy preview pagination is not a consistent concurrent snapshot; no date
migration or background delivery occurs through these endpoints.

---

## Client protocol and the write gate

Browser clients announce themselves with `X-Alongside-Client: <name>/<protocol>` (the PWA sends
`pwa/6`; the protocol constants live in `shared/wire/clientVersion.ts`). `GET /api/v2/capabilities`
reports `clientProtocol: {current, minimumWrite, minimumSyncRead}` and `features.deltaSync` / `features.reliableCommands: true`.

A **write** (any non-`GET/HEAD/OPTIONS` request under `/api/`) that carries an `Origin` header but
no announcement, a malformed one, or a protocol below `minimumWrite` is refused before it reaches
a handler with HTTP **426**:

```json
{"error":"upgrade_required","message":"…","minimumProtocol":2,"clientProtocol":null}
```

`Origin` is how an older PWA build is recognised (browsers send it on cross-origin writes; those
builds predate the header). Scripts, curl and other tools send no `Origin` and are not gated, other
reads are never gated, and `/mcp` is unaffected. The PWA treats 426 as transient: queued writes stay
queued and the user is told to reload. Raise `MIN_WRITE_PROTOCOL` to lock out builds that cannot
safely write after a future contract change. CORS preflight allows the header.

### Sync read gate

`GET /api/v2/sync/snapshot` and `POST /api/v2/sync/delta` have their own, stricter gate because a
feed page the client cannot parse fails every pull, and stays stuck until the client is replaced. Protocol 3
is the first to parse command-kind names in `action_log.tool_name`, protocol 4 adds `task.dates.set`, protocol 5 adds `task.parent.set`, protocol 6 adds `duty.*`, protocol 7 adds `task.due.set`, and protocol 8 adds reminder rows and `reminder.*`, so a request announcing
`pwa/<n>` with `n` below `minimumSyncRead` (8) gets the same 426 body, **whether or not it carries
`Origin`** (browsers omit `Origin` on same-origin GETs, so an Origin check alone would let an old
tab through if the PWA and API ever share an origin). A browser that announces nothing is treated as an
old build only when it sends `Origin`. Scripts that announce nothing and send no `Origin`, and clients
announcing another name, are not gated. A `pwa/2` tab already treats any 426 as "reload to update"
and keeps its stored workspace and queued writes, so it recovers without data loss. This gate has to be in
force before the worker writes the first command-kind action-log row.

## Legacy v1 REST Endpoints (Retired)

All legacy v1 REST routes (`/api/tasks*`, `/api/projects*`, `/api/action-log`, `/api/export`, `/api/import`) have been retired and return HTTP `404` (`{ "error": "Not found" }`). Clients must use the `/api/v2/*` endpoints below or the MCP tool surface (`/mcp`, `/mcp/admin`).

---

## Task Schema

Full field reference for the task object returned by all endpoints:

| Field | Type | Nullable | Description |
|---|---|---|---|
| `id` | `string` | no | Nanoid, prefixed `t_` |
| `title` | `string` | no | |
| `notes` | `string` | yes | |
| `status` | `string` | no | `pending` or `done` |
| `due_date` | `string` | yes | ISO 8601 datetime, minute resolution. A date-only value on write is anchored to noon UTC |
| `due_all_day` | `boolean` | yes | Whether `due_date` is all-day (no real time-of-day) vs. a genuine timed target. `null` on rows that predate this field — treat as all-day |
| `recurrence` | `string` | yes | iCal RRULE string |
| `available_from` | `string` | yes | Earliest permitted start, as canonical TemporalPoint JSON text (see [schema](shared/schema.md)). Written only by `task.dates.set` |
| `deadline` | `string` | yes | Hard completion boundary in the same spelling. `due_date` stays the softer target. Written only by `task.dates.set` |
| `task_type` | `string` | no | `action` or `plan` |
| `project_id` | `string` | yes | FK to projects table |
| `kickoff_note` | `string` | yes | Forward-looking re-entry note |
| `session_log` | `string` | yes | Appended session history |
| `defer_until` | `string` | yes | ISO 8601 timestamp; required when `defer_kind = 'until'`, otherwise null |
| `defer_kind` | `string` | no | `none` (default), `until` (timed), or `someday` (indefinite) |
| `focused_until` | `string` | yes | ISO 8601 timestamp; task is "focused" while now < this value. Deferred and done tasks must keep this null |
| `duty_id` | `string` | yes | Owning duty ID (`d_*`) when materialized from a duty; paired with `occurrence_at` |
| `occurrence_at` | `string` | yes | Scheduled occurrence timestamp (`YYYY-MM-DDTHH:MM:00Z`) for a duty instance |
| `parent_id` | `string` | yes | Parent task ID (`t_*`) or null for top-level tasks; written by `task.parent.set` |
| `position` | `number` | yes | Sibling sort key ascending (null sorts last, then oldest first); written by `task.parent.set` |
| `created_at` | `string` | no | ISO 8601 datetime |
| `updated_at` | `string` | no | ISO 8601 datetime |

---

## Error Responses

Unauthenticated/routing errors return `{ error: string }` with an appropriate HTTP status code.
V2 errors use `{contractVersion: 2, error: {code, path, message, retryable,
recoveryHint, ...}}`. Validation errors may also include `details`, an array of field/path issues.

| Status | Meaning |
|---|---|
| 400 | Malformed route param, query param, or request body (`invalid_input`) |
| 401 | Missing or invalid bearer token |
| 403 | Invalid UI signature or insufficient OAuth scope |
| 404 | Resource or retired route not found |
| 409 | Revision conflict, structural conflict, invalid state transition, or sync reset required |
| 413 | Atomic capacity limit exceeded (`capacity_exceeded`) |
| 426 | Outdated browser client protocol (`upgrade_required`) |
| 503 | Transient commit failure or `MAINTENANCE_READ_ONLY` freeze (`retryable: true`) |

---

## UI Routes

These routes serve the embedded iframe widget. Auth uses URL-embedded HMAC signatures (`?t=<timestamp>&sig=<hmac>`) rather than bearer tokens, so the iframe can be embedded without exposing credentials.

### `GET /ui/active`

Returns an HTML page showing the current active tasks. Dark-themed, auto-refreshes via polling every 10 seconds.

### `GET /ui/tasks`

JSON polling endpoint used by the iframe. Returns active tasks.

**Response:** `Task[]`

### `POST /ui/complete/:id`

Complete a task from within the iframe widget.

**Response:** `{ completed: Task, next?: Task }`

## Atomic capacity errors

When running on the legacy D1 backend (`STORAGE_BACKEND="d1"`), mutation plans (`POST /api/v2/changes`, `POST /api/v2/changes/preview`, `POST /api/v2/restore`) are bounded at **100 generated SQL statements**, including guards, logs, and wipe effects (`limits.atomicStatements: 100`). An oversized plan returns HTTP 413 before any write:

```json
{"contractVersion":2,"error":{"code":"capacity_exceeded","path":["document"],"message":"Atomic restore requires 101 SQL statements; the limit is 100.","retryable":false,"requiredStatements":101,"limit":100,"recoveryHint":"Reduce the atomic scope; replacement imports cannot be split into independent wipes."}}
```

When running on Durable Objects (`STORAGE_BACKEND="do"`), plans execute inside a single synchronous SQLite transaction without a statement-count ceiling, and `GET /api/v2/capabilities` / `POST /api/v2/restore` report `limit: null` (`limits.atomicStatements: null`). Receipt/change arrays are still capped at 10,000 change entries (`capacity_exceeded` 413 if exceeded).

## V2 planning settings and reliable commands

| Method / path | Result |
| --- | --- |
| `GET /api/v2/planning-settings` | `{contractVersion: 2, settings: PlanningSettings \| null}` |
| `GET /api/v2/planning-settings/export` | Versioned preferences document without managed revisions |
| `POST /api/v2/link` | Coherent link row, version and structural revision for an exact `LinkKey` |
| `POST /api/v2/changes/preview` | Side-effect-free normalized diff and generated SQL count |
| `POST /api/v2/changes` | Applied diff and replayable command result |

All five reject query parameters. Link reads accept an exact
`{entity: "link", from, to, linkType}` key. Preview/apply POST inputs are strict
v2 command envelopes. Standalone commands accept one of the families below;
2–100 task/project/link commands, including completion/deletion effects, can
also form a mixed batch.
Mixed envelopes require `expectedStructuralRevision`, distinct written
identities (including derived effects) and unique scoped refs; settings stay standalone.
See [bounded mixed batches](shared/reliable-batches.md) for ordering, final-graph
validation and atomic capacity. Supported families:

- `planning.set` for workspace settings, and `preference.set` for user preferences.
- `duty.create`, `duty.content.set`, and `duty.status.set` for recurring series (standalone).
- `reminder.create`, `reminder.content.set`, `reminder.trigger.set`, `reminder.status.set`,
  `reminder.snooze` and `reminder.acknowledge` (standalone; Durable Object backend only, see
  [reminders](worker/reminders.md)).
- `task.create`/`project.create` with stable caller IDs and structural guards;
  see [reliable creation](shared/reliable-creation.md).
- `task.content.set`/`project.content.set` for conversational text;
  see [guarded content](shared/reliable-content.md).
- `task.focus.set`, `task.defer.set`, `task.reopen`, `project.archive` or
  `project.reopen` for existing state transitions;
  see [guarded state](shared/reliable-state.md) for required fields and effects.
- `task.complete` with required structural revision and `successor` (null for
  one-off tasks, a stable ID for legacy recurrence); see
  [reliable completion](shared/reliable-completion.md).
- `task.project.set`, `task.type.set` and `task.due.set` for
  membership, task type and the due-date target (`task.legacy-schedule.set` remains for old
  records that also carry a recurrence); see
  [guarded task fields](shared/reliable-task-fields.md). Membership requires
  a structural revision and selected-project revision. Due-date values
  explicitly include classification; they never create a hard deadline.
- `task.dates.set` replaces a task's `availableFrom` and `deadline` roles (each a
  `{kind:'date',date,timezone}` or `{kind:'instant',at,timezone}` point, or null);
  see [guarded task fields](shared/reliable-task-fields.md#date-roles).

- `task.parent.set` places a task under a parent (`{id,expectedRevision}`) or
  makes it top level (`parent: null`), with an optional sibling `position`; see
  [guarded task fields](shared/reliable-task-fields.md#hierarchy). It requires a
  structural revision.

- `link.add`/`link.remove` with edge and structural revisions, endpoint/cycle
  guards and retained tombstones; see [reliable links](shared/reliable-links.md).
  `POST /api/v2/link` accepts an exact link key and returns its coherent
  row/version/structural snapshot. It rejects query parameters.

- `task.delete`/`project.delete` with entity and structural revisions; see
  [reliable deletion](shared/reliable-deletion.md). Task effects include incident
  link tombstones; project effects include preserved, detached member tasks.
  Oversized effects return versioned HTTP 413 `capacity_exceeded` with exact
  `requiredStatements` and `limit`. Duty ownership blocks project deletion.

For settings, `expectedRevision: null`
requires absent settings; a number must equal the existing revision. Managed
revisions are excluded from values. Working-hour overlaps are rejected before
writes. See [the command contract](shared/reliable-settings-commands.md) for a
complete input and replay/rebase instructions.

Applied/preview results contain `contractVersion`, `commandId`, `payloadHash`,
`serverNow`, `changes` (settings/entity/link changes, completion plus successor, or all deletion effects),
`warnings` and `refs`. Recurring completion orders the completed task first and
the successor creation second; its optional ref maps to the successor ID.
Mixed results additionally carry `batch: true`, every written identity/ref, and
`changeGroups` with one positive image count per input command. Legacy simple
batch receipts without groups remain readable; lifecycle groups preserve their
standalone cascade/completion validation.
Preview adds `dryRun: true` and `requiredStatements`; apply adds `applied: true`.
Same ID/payload returns the original result. Same ID/different payload or stale
revision returns HTTP 409. Conflict bodies are `{contractVersion: 2, error}`;
the structured error includes `code`, `path`, `message`, `retryable` and a
`recoveryHint`. Current values depend on the command family:

- Settings `revision_conflict` includes `expectedRevision` and
  `currentSettings` (the complete settings and their revision, or null).
- Task/project `revision_conflict` includes `expectedRevision` and
  `currentEntity`: `{contractVersion: 2, entity, id, row, version,
  structuralRevision}`. A live entity has its current row and
  `version: {revision, deletedAt: null}`. A deleted entity has null row and a
  retained version with `deletedAt`; no recorded identity has null row/version.
  Existing task/project commands expect a numeric revision, while creation expects null
  identity history. A changed selected project is reported as that project's
  `currentEntity`, not the proposed task. A used completion successor identity
  reports that successor with `expectedRevision: null`.
- Creation/completion `structural_conflict` includes `expectedStructuralRevision` and
  `currentEntity` with the current structural revision.
- `command_id_conflict` reports command-ID/payload reuse; it does not provide
  current row or settings values.

Invalid state transitions return HTTP 409 `invalid_transition` with
`currentEntity` and `retryable: false`; they commit no receipt. Focus/deferral
require pending tasks. Reopen requires a done/deferred task or archived project;
archive requires an active project. Completion requires a pending task. A stale
revision is reported first. Completion recurrence/successor mismatch returns
HTTP 400 `invalid_input`, with no receipt or partial write.

Retain the intended change and explicitly rebase from the appropriate current
values with a fresh command ID. A transient commit failure returns HTTP 503 with
`retryable: true`; retain the command ID/payload for retry.

Portable preference values restore through this same command endpoint with
`actor: import`, a fresh ID and the destination's expected revision.


## V2 entity version lookup

`POST /api/v2/entity-version` accepts `{entity: "task"|"project"|"duty"|"reminder", id}`
or `{entity: "link", from, to, linkType: "blocks"|"related"}`. Inputs are
strict, IDs use their corresponding prefixes, and query parameters are rejected.
Returns `{contractVersion: 2, key, structuralRevision, version}` from one SQL
snapshot. `version` is null for an identity with no ledger history; otherwise
it contains `revision` and `deletedAt` (null when live, UTC event instant when
deleted). This read does not include entity content or provide a sync cursor.
See [revision tracking](shared/entity-versions.md) for backfill, tombstones,
legacy compatibility and the transition to guarded task commands.


## V2 coherent entity read

`POST /api/v2/entity` accepts a strict `{entity: "task"|"project"|"duty"|"reminder", id}` key and
rejects query parameters. Returns `{contractVersion: 2, entity, id, row,
version, structuralRevision}` from one SQL statement. Missing/deleted rows are
null; versions distinguish no history from tombstones. The row's ID and
live/deleted state must agree with the version. Read this together before
planning reliable commands. See [stable creation](shared/reliable-creation.md)
for creation envelopes, project guards and conflict/replay behavior.

### Workspace sync bootstrap

`GET /api/v2/sync/snapshot` accepts no query parameters and returns
`{contractVersion:2,cursor:{epoch,sequence},structuralRevision,entities}` from one
consistent SQL read. Each entity has `entity`, `key`, `revision`, `deletedAt`
and `row`; tombstones retain versions with null rows. Includes all eight current
user-data families and provenance, excluding credentials and command receipts.
See [workspace sync](shared/workspace-sync.md) for keys, validation, and all-writer
capture.

### Workspace delta pages

`POST /api/v2/sync/delta` accepts `{cursor:{epoch,sequence},watermark?,limit?}`
with a 1–500 image limit (default 100). Omit watermark on the first page; repeat
its unchanged watermark with each returned continuation cursor. Responses contain
`from`, `cursor`, `watermark`, `hasMore` and ordered `{sequence,entity}` images.
Stage all pages and reconcile together before advancing canonical state.

HTTP 409 `sync_reset_required` includes parsed `syncReset` diagnostics with
reason, current cursor and retention floor. Fetch a fresh snapshot and rebase
retained intent; a diagnostic cursor alone cannot replace lost contents.
See [fixed-watermark delta pulls](shared/workspace-sync.md#fixed-watermark-delta-pulls).

### Version 2 workspace export

`GET /api/v2/export` accepts no query parameters and returns a portable document
with `version:2`, `exported_at`, tasks/projects/links/duties/reminders, preference rows,
planning values and action/command provenance. One coherent snapshot supplies
all families. Credentials, replay receipts, sync metadata, revisions and tombstones
are excluded. See [workspace portability](shared/workspace-portability.md) for
strict row/reference validation.

### Version 2 workspace restore

`POST /api/v2/restore` takes `{contractVersion:2, mode:"preflight"|"apply",
expectedCursor:{epoch,sequence}, document}` with a version 2 export as `document`.
Preflight validates and reports counts without writing; apply atomically replaces all
user data, advances the sync epoch and returns `resultingCursor`. A cursor that no
longer matches returns 409 `restore_cursor_conflict`; on D1 (`STORAGE_BACKEND="d1"`),
a document needing more than 100 SQL statements returns 413 `capacity_exceeded` (on DO
`STORAGE_BACKEND="do"`, `limit` is `null` and restores are uncapped); semantic problems
return 400. Destructive: see
[workspace portability](shared/workspace-portability.md#restoring-a-version-2-export).

---

## Web Push (reminder notifications)

Durable Object backend only; details in [reminders](worker/reminders.md#web-push-stage-3-workerworkspacepushdeliveryts-workersrcpushts).

- `GET /api/v2/push/config` → `{ enabled, publicKey }` (the VAPID public key the browser subscribes with).
- `GET /api/v2/push/subscriptions` → `{ subscriptions }`, without their keys.
- `POST /api/v2/push/subscriptions` `{ subscription: { endpoint, keys: { p256dh, auth } }, label? }` enrolls a browser (HTTPS endpoint only).
- `DELETE /api/v2/push/subscriptions` `{ endpoint }` turns one off.
- `POST /api/v2/push/status` `{ endpoint }` → `{ enrolled, disabled_reason }`.
- `POST /api/v2/push/test` `{ endpoint }` → `{ result: 'sent' | 'gone' | 'failed', status }`.
- `POST /api/v2/push/actions` `{ firingId, action: 'done' | 'snooze', token }` is the notification
  buttons' route. It takes no bearer token: the per-notification `token` from the push allows
  only these two actions on that firing.

- `GET /api/v2/reminders/upcoming?hours=168` → `{ generatedAt, items }`: firings due within the horizon (and due ones not yet expired that notify), for the Android app's alarms.
- `POST /api/v2/reminders/actions` `{ reminderId, dueAt, action: 'done' | 'snooze' }`: the Android notification buttons. Answers `{ result, reason?, next? }`; after a snooze, `next` is the snoozed firing in the upcoming-list shape.

These routes need the owner `AUTH_TOKEN` (except `push/actions`) and are not behind the client write gate.

## Admin Migration & Maintenance Freeze

### `POST /api/admin/migrate-d1-to-do`

Owner-only endpoint (`Authorization: Bearer {AUTH_TOKEN}`, bypassing `MAINTENANCE_READ_ONLY` and browser client gates; missing, invalid, or non-owner tokens are rejected at auth with `401` `{"error":"Unauthorized"}`). Accepts an optional strict JSON body `{ dryRun?: boolean, workspaceKey?: string }` (default `{ dryRun: false, workspaceKey: "owner:default" }`; any other `workspaceKey` returns `400` because requests only read the default workspace; unknown keys or malformed JSON return `400`, non-POST methods return `405`, using `{ ok: false, error: { code, message, ... } }`).

- **Dry-run (`dryRun: true`):** Batches a read snapshot of all 16 workspace tables from D1, checks for mid-dump sync-cursor changes (`409` `d1_changed_during_dump`), and returns `200` with `{ ok: true, dryRun: true, workspaceKey, source: { tableCounts, snapshotChecksum, cursor: { epoch, sequence, retentionFloor } } }`.
- **Live apply (`dryRun: false`):** Refuses with `409` unless `STORAGE_BACKEND !== "do"` (`already_on_do`) and `MAINTENANCE_READ_ONLY === "true"` (`maintenance_mode_required`), and rejects mid-dump writes with `409` `d1_changed_during_dump`. Copies raw rows, tombstones, `command_receipts`, `command_audit`, `sqlite_sequence`, and sync cursors atomically into `WorkspaceDO`, verifies 16-table row counts + `{ epoch, sequence, retentionFloor }` cursor + `sqlite_sequence` bounds + canonical SHA-256 `snapshotChecksum` (`500` `verification_mismatch` or `migration_failed` on failure), and returns `200` with `{ ok: true, dryRun: false, verified: true, workspaceKey, source, target }`.

### Maintenance freeze (`MAINTENANCE_READ_ONLY="true"`)

When `MAINTENANCE_READ_ONLY` is `"true"`, mutating REST/UI routes (`POST /api/v2/changes`, `POST /api/v2/restore` including `mode: "preflight"`, `POST /ui/complete/:id`) return HTTP `503` with `Retry-After: 5` and top-level `{ contractVersion: 2, error: { code: "maintenance_read_only", path: [], message, retryable: true, recoveryHint } }`. Mutating MCP tools (`apply_changes`, `restore_workspace`, `add_task`, `complete_task`, `defer_task`, `update_task`, `focus_task`) return HTTP `503` with `Retry-After: 5` and a JSON-RPC 2.0 `result: { isError: true, content: [...], structuredContent: { contractVersion: 2, error: { code: "maintenance_read_only", ... } } }` payload. Read paths (`GET /api/v2/capabilities`, `GET /api/v2/sync/snapshot`, `POST /api/v2/sync/delta`, read-only MCP tools `find`/`show_tasks`/`get_workspace_snapshot`) stay available and skip lazy duty materialization so sync cursors remain frozen during migration; cron duty materialization and DO alarms are likewise skipped while OAuth cleanup still runs.
