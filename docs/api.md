# REST API Reference

Base URL: deployed Cloudflare Worker URL (or `http://127.0.0.1:8787` during local dev).

All JSON responses set `Content-Type: application/json`, and CORS allows `GET`, `POST`, `PATCH`, `DELETE`, and `OPTIONS` across origins.

## Authentication & Access

| Header / Mechanism | Required On | Notes |
| --- | --- | --- |
| `Authorization: Bearer <AUTH_TOKEN>` | `/api/*`, `/mcp`, `/mcp/admin` | Owner static bearer token (`AUTH_TOKEN` secret). Required for PWA, Android app, and owner-only endpoints. |
| OAuth 2.1 Access Token | `/mcp` (`mcp` scope), `/mcp/admin` (`mcp:admin` scope) | Issued by `/oauth/authorize` & `/oauth/token` (stored inside `WorkspaceDO` SQLite). Never grants access to `/api/*`. |

## Client Protocol Gates

Browser clients identify themselves with `X-Alongside-Client: <name>/<protocol>` (currently `pwa/10` for the PWA, defined in [shared/wire/clientVersion.ts](../shared/wire/clientVersion.ts)).

- **Write gate (`MIN_WRITE_PROTOCOL = 10`):** Any cross-origin mutation carrying an `Origin` header without a valid client protocol ≥ 10 receives `426 Upgrade Required` (`upgrade_required`). Non-browser scripts/tools without `Origin` are not gated.
- **Sync read gate (`MIN_SYNC_READ_PROTOCOL = 10`):** `GET /api/v2/sync/snapshot` and `POST /api/v2/sync/delta` require a PWA client protocol ≥ 10 (when identifying as `pwa/*` or carrying `Origin`). Stale tabs keep queued work intact and prompt the user to reload.

## Maintenance Read-Only Mode

When `MAINTENANCE_READ_ONLY="true"` is configured on the Worker:

- Mutating endpoints (`POST /api/v2/changes`, `POST /api/v2/restore`, `POST /api/v2/reminders/actions`) and mutating MCP tools return `503 Service Unavailable` with `Retry-After: 5` and `{ error: { code: "maintenance_read_only", retryable: true, ... } }`.
- Read endpoints continue normally and skip lazy duty materialization.

## Endpoints

| Method | Path | Query Params | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v2/capabilities` | — | Supported temporal features, contract version, and read/write limits |
| `POST` | `/api/v2/resolve-time` | — | Resolve relative temporal expressions using workspace planning settings |
| `POST` | `/api/v2/quick-add/interpret` | — | Interpret remaining quick-add text into `{ title, notes, task_type, model, millis }` via Workers AI |
| `GET` | `/api/v2/reminders/upcoming` | `hours` (`1..744`, default `168`) | Resolved upcoming reminders for Android alarm scheduling |
| `POST` | `/api/v2/reminders/actions` | — | Handle reminder notification action (`done` or `snooze`) |
| `GET` | `/api/v2/calendar` | — | The Google Calendar connection, its calendars and the copied events ([details](worker/calendar.md)) |
| `POST` | `/api/v2/calendar/connect` | — | `{ returnTo }` to `{ url }`, Google's sign-in page; `409 not_set_up` without a Google client |
| `POST` | `/api/v2/calendar/settings` | — | `{ calendars?, assistants? }`: the IDs of every calendar to show, and whether assistants may read events |
| `POST` | `/api/v2/calendar/disconnect` | — | Delete the connection and its events; `revoked` says whether Google confirmed |
| `GET` | `/google/callback` | `state`, `code` | Where Google returns the browser; redirects to `returnTo` with `?calendar=<outcome>` |
| `GET` | `/api/v2/sync/snapshot` | — | Bootstrap full canonical workspace (`tasks`, `projects`, `taskLinks`, `duties`, `reminders`, `tags`, saved `filters`, preferences, planning settings, versions, `cursor`) |
| `POST` | `/api/v2/sync/delta` | — | Incremental watermark-paged changes (`cursor`, optional `watermark`, `limit` `1..500`) |
| `POST` | `/api/v2/entity` | — | Read a task or project row plus its entity and structural revisions |
| `POST` | `/api/v2/entity-version` | — | Read entity/structural revisions for a task, project, duty, reminder, tag, saved filter, or link |
| `POST` | `/api/v2/link` | — | Read exact link orientation snapshot plus revisions |
| `GET` | `/api/v2/planning-settings` | — | Read current planning settings and revision (`null` before initial setup) |
| `GET` | `/api/v2/planning-settings/export` | — | Export planning preferences cleanly without revision metadata |
| `POST` | `/api/v2/changes/preview` | — | Dry-run a strict envelope or `intent: true` batch; returns `pinnedEnvelope` and diff |
| `POST` | `/api/v2/changes` | — | Atomically execute a standalone command or mixed batch of 2–100 commands |
| `GET` | `/api/v2/export` | — | Export portable v2 workspace backup JSON |
| `POST` | `/api/v2/restore` | — | `preflight` or `apply` atomic full-workspace restore from a v2 export |
| `*` | `/oauth/*` | — | OAuth 2.1 metadata, dynamic client registration, PKCE authorize/token endpoints |
| `POST`/`GET`/`DELETE` | `/mcp` | — | Daily MCP JSON-RPC endpoint (13 tools) |
| `POST`/`GET`/`DELETE` | `/mcp/admin` | — | Admin MCP JSON-RPC endpoint (4 backup/restore tools, `AUTH_TOKEN` or `mcp:admin` OAuth scope) |

Note: `/api/v2/*` command/read endpoints reject unexpected query strings with `400 invalid_input`. Root/other paths return `200 { "name": "alongside", "version": "1.0.0" }`. Legacy `/api/v1/*`, `/ui/*`, `/api/v2/push/*`, `/api/v2/legacy-dates/preview`, and `/api/admin/migrate-d1-to-do` routes have been removed.

## Quick-Add Interpretation (`POST /api/v2/quick-add/interpret`)

Client parsers (`shared/quickadd/parser.ts` in PWA, `QuickAddParser.kt` on Android) extract dates, times, and recurrence first. The client sends only the leftover text as `{ "rest": "..." }` (max 500 characters).

- Runs Workers AI (`@cf/google/gemma-4-26b-a4b-it`) with a prompt aligned to Android's on-device Gemini Nano prompt.
- Enforces `QUICK_ADD_DAILY_LIMIT` per UTC day (default `300`, stored in `WorkspaceDO.quick_add_quota`).
- Returns `200 { title, notes, task_type, model, millis }`, or structured fallback errors (`400`, `429`, `503`) so clients always degrade cleanly to the local parser result.

## Reminders for Android

- `GET /api/v2/reminders/upcoming?hours=<1..744>`: returns `{ generatedAt, items }` where each item includes `id`, `taskId`, `title`, `notes`, `dueAt`, `fireAt`, `snoozedUntil`, `pastDue`, and `expiresAt`. Reads resolved upcoming reminders directly from `WorkspaceDO` without running lazy duty materialization.
- `POST /api/v2/reminders/actions`: expects `{ reminderId, dueAt, action: "done" | "snooze" }`.
  - `"done"` acknowledges the reminder and returns `{ result: "acknowledged" }` (or `{ result: "unchanged", reason }` if stale/inactive).
  - `"snooze"` delays `10` minutes past the later of `now` and `dueAt` (minute UTC), returning `{ result: "snoozed", next }`.

## Command Envelope & Families

Commands sent to `POST /api/v2/changes` use contract v2:

```json
{
  "contractVersion": 2,
  "commandId": "c_example01",
  "actor": "user",
  "expectedStructuralRevision": 7,
  "commands": [...]
}
```

- **Standalone commands** omit top-level `expectedStructuralRevision` (settings commands cannot be batched).
- **Mixed batches** (`2..100` commands) require top-level `expectedStructuralRevision`; graph/creation/deletion commands inside the batch share that base revision and may reference earlier creations via `@clientRef`.
- **Replays:** Repeating an identical payload with the same `commandId` replays the stored `ChangesResult` from `command_receipts`; reusing the `commandId` with a different payload returns `409 command_id_conflict`.

### Command Kinds

| Family | Kinds | Notes |
| --- | --- | --- |
| Task | `task.create`, `task.content.set`, `task.type.set`, `task.project.set`, `task.parent.set`, `task.due.set`, `task.dates.set`, `task.priority.set`, `task.estimate.set`, `task.tags.set`, `task.focus.set`, `task.defer.set`, `task.complete`, `task.reopen`, `task.delete` | `task.due.set` manages target `dueDate`/`dueAllDay`; `task.dates.set` manages explicit `availableFrom`/`deadline` `TemporalPoint` values. Tasks never hold recurrence or mint recurring successors. |
| Project | `project.create`, `project.content.set`, `project.parent.set`, `project.archive`, `project.reopen`, `project.delete` | Projects nest up to 5 levels and have a title but no notes. `project.delete` keeps the project's tasks and routines and must list them in `affected`; see [reliable-deletion.md](shared/reliable-deletion.md). |
| Saved filter | `filter.set`, `filter.delete` | `filter.set` creates (`expectedRevision: null`) or replaces a named question over all tasks. Standalone only. See [task-query.md](shared/task-query.md). |
| Tag | `tag.create`, `tag.content.set`, `tag.delete` | Names are unique without regard to case. `tag.delete` is standalone and must list what carries the tag in `affected`. See [Tags, priority and estimates](shared/tags-priority-estimates.md). |
| Duty | `duty.create`, `duty.content.set`, `duty.status.set`, `duty.next.set`, `duty.occurrence.start` | Timed `SeriesRrule` + `dtstart` + optional `timezone` + `catchUp` (`next`\|`all`). Status: `active`, `paused`, `ended`. `duty.next.set` skips ahead or takes a skip back; `duty.occurrence.start` makes the next task early. See [duties.md](worker/duties.md). |
| Reminder | `reminder.create`, `reminder.content.set`, `reminder.trigger.set`, `reminder.status.set`, `reminder.snooze`, `reminder.acknowledge` | Attached to a `taskId`; `trigger` is either `{ kind: "at", at }` or `{ kind: "task_date", role, offset }`. |
| Link | `link.add`, `link.remove` | `blocks` (acyclic, cannot connect ancestor/descendant) or `related` (normalized ascending endpoints on add). |
| Preference | `preference.set` | Keys: `sort_by`, `urgency_visibility`, `kickoff_nudge`, `session_log`, `interruption_style`, `planning_prompt`. Standalone only. |
| Planning | `planning.set` | Workspace `timezone`, `bufferMinutes`, `workingHours`. Standalone only. |

`POST /api/v2/changes/preview` also accepts `{ "intent": true, "contractVersion": 2, "commands": [...] }` (omitting revisions/IDs) and compiles a pinned `CommandEnvelope` alongside the computed diff.

## Workspace Sync (`snapshot` & `delta`)

- `GET /api/v2/sync/snapshot` reads one consistent transaction inside `WorkspaceDO`: all live rows, retained deleted entity revisions (`entity_versions`), `structuralRevision`, `entityVersions`, and the `cursor` (`{ epoch, sequence }`).
- `POST /api/v2/sync/delta` takes `{ cursor, watermark?, limit? }`:
  - First page omits `watermark`; the server returns up to `limit` items (`sync_feed`) along with `watermark` and `hasMore`.
  - Subsequent pages pass the unchanged `watermark` and the returned `cursor`.
  - If `cursor.epoch` mismatches or `cursor.sequence < retentionFloor`, the worker returns `409 sync_reset_required`, prompting the client to re-bootstrap from `/api/v2/sync/snapshot`.

## Backup & Atomic Restore

- `GET /api/v2/export`: returns a complete portable v2 JSON export of tasks, projects, links, duties, reminders, tags, saved filters, preferences, planning settings, and historical provenance (excluding OAuth credentials, sync cursors, receipts, and revisions).
- `POST /api/v2/restore`: takes `{ contractVersion: 2, mode: "preflight" | "apply", expectedCursor, document }`.
  - Always run `"preflight"` first to verify schema and counts without writing.
  - `"apply"` replaces all user data in a single `WorkspaceDO` SQLite transaction and increments the sync `epoch` so connected clients discard cached images and re-bootstrap.

## Error Format

Version 2 command/foundation errors return:

```json
{
  "contractVersion": 2,
  "error": {
    "code": "revision_conflict",
    "path": ["commands", "0", "expectedRevision"],
    "message": "Human-readable explanation.",
    "retryable": false,
    "recoveryHint": "Actionable next step."
  }
}
```

Common HTTP statuses:
- `400`: Malformed JSON, validation failure (`invalid_input`), unknown query/body key (`unknown_key`), bad rule/dates (`unsupported`).
- `401`: Missing or invalid bearer token.
- `403`: Insufficient OAuth scope (e.g., `mcp`-only token calling `/mcp/admin`, or OAuth token on `/api/*`), or non-owner token on owner-only endpoints (`/api/v2/reminders/*`).
- `409`: `revision_conflict`, `structural_conflict`, `command_id_conflict`, `graph_cycle`, `invalid_state`, `invalid_transition`, `missing_date`, `already_applied`, `sync_reset_required`, `capacity_exceeded`.
- `426`: `upgrade_required` from stale PWA client protocol.
- `429`: Daily Workers AI quick-add cap exhausted.
- `503`: `maintenance_read_only` (`Retry-After: 5`) or transient AI/storage outage.
