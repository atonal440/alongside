# shared/schema.ts

Canonical row interfaces (`Project`, `Duty`, `Task`, `TaskLink`, `ActionLog`, `Reminder`, `Tag`, `SavedFilter`) shared by the worker, the PWA and the sync wire contracts. The runtime SQLite DDL lives in `worker/src/workspace/migrations/index.ts` (applied by `WorkspaceDO` on startup); the table notes below describe those columns.

The PWA never imports schema directly; it uses the re-exported types from `shared/types.ts`.

## Tables

**`projects`** — Project rows. Columns: `id` (text PK, nanoid prefixed `p_`), `title`, `status` (`active | archived`), `created_at`, `updated_at`, `parent_id` (nullable project id, no foreign key; trees are at most 5 levels, checked by `shared/hierarchy.ts` in bulk reads and restores) and `position` (nullable real, sibling sort key). See [Projects have no notes](projects.md#projects-have-no-notes) for two retired columns.

**`tasks`** — Task rows. Columns: `id` (text PK, nanoid prefixed `t_`), `title`, `notes`, `status` (`pending | done`), `due_date`, `due_all_day` (nullable boolean), `recurrence` (iCal RRULE, legacy — superseded by `duties`), `created_at`, `updated_at`, `defer_until`, `defer_kind` (`none | until | someday`), `task_type` (`action | plan`), `project_id` (FK → projects), `kickoff_note`, `session_log`, `focused_until`, `duty_id` (FK → duties, nullable), `occurrence_at` (nullable), `available_from` and `deadline` (nullable TemporalPoint JSON text, see below), `parent_id` (nullable task id, no foreign key), `position` (nullable real, sibling sort key), and the planning fields `priority`, `estimate_minutes` and `tag_ids` (below). A task is "deferred" when `defer_kind = 'someday'` (indefinitely), or `defer_kind = 'until'` with a future `defer_until` (timed). Expired `until` deferrals are treated as ready in queries without writing back. `duty_id`/`occurrence_at` are set together and null together (enforced by the `tasks_duty_occurrence` unique index, not yet written by anything — see `docs/plans/duties.md` Stage 4) and identify which duty occurrence a spawned task instance belongs to.

**`due_date` is a UTC datetime, not a date.** As of the duties migration (`docs/plans/duties/02-timestamp-model.md`, Decision 4), every scheduling timestamp in the app — `due_date` included — is minute-resolution UTC (`YYYY-MM-DDTHH:MM:00Z`); there are no date-only fields. A bare calendar date is still accepted on write (REST, MCP, the task edit form) and anchored to **noon UTC**. Rendering a `due_date` as a plain date means reading its date part back in the *viewer's* local zone (`pwa/src/utils/design.ts` `localDateOf`), not slicing the stored UTC string. `defer_until`/`focused_until` are unaffected in shape (already datetime) but new writes now also truncate to minute resolution.

**`due_all_day` is an explicit marker, not inferred.** A `due_date` set from a bare calendar date is all-day intent (`due_all_day: true`); one set from a full instant is a genuine timed deadline (`due_all_day: false`). This can only be derived from the *as-submitted* input shape (`shared/parse/primitives.ts` `parseDueDateParts`, used by `worker/src/db.ts`'s `resolveDueDate` — the single choke point both REST and MCP funnel through) — once `due_date` is stored as an instant, a timed value that happens to normalize to noon UTC is indistinguishable from an all-day one, so nothing downstream may re-derive `due_all_day` from `due_date` after the fact. `null` on legacy rows (predates the column) and treated as all-day everywhere it's read. This replaced an earlier noon-UTC-instant heuristic that had exactly that false-positive; see `docs/plans/duties-implementation-todo.md` "Notes / deviations" for the history.

**Date roles.** `due_date` is the task's *target* — when to aim to finish. Migration 015 adds the other two roles from `docs/plans/power-user-todo.md`: `available_from` (earliest permitted start, independent of deferral) and `deadline` (hard completion boundary). Each column holds one canonical `TemporalPoint` JSON object, `{"kind":"date","date":"YYYY-MM-DD","timezone":"<IANA>"}` or `{"kind":"instant","at":"YYYY-MM-DDTHH:MM:00Z","timezone":"<IANA>"}`, with that exact key order (`temporalPointText` in `shared/temporal`; a row whose text is not the canonical spelling fails `TaskRowSchema`). A date keeps its zone so "Friday in Los Angeles" stays Friday elsewhere: a date `available_from` opens at the start of that local day, a date `deadline` allows completion until the start of the next. Null means unset. Existing rows keep both null, legacy writers cannot touch them, and a legacy recurring completion's successor starts without them. The roadmap sketched a separate `task_dates` table; two columns on the task row reach the same behavior without a new synced entity, and the plan notes the choice.

**`duties`** — A recurring series' anchor. Columns: `id` (text PK, nanoid prefixed `d_`), `title`, `notes`, `kickoff_note`, `task_type` (`action | plan`), `project_id` (FK → projects), `rrule`, `dtstart` (minute-resolution UTC datetime, immutable and always timed), `timezone` (nullable IANA anchor zone, immutable; null or explicit `UTC` ⇒ expand in UTC), `status` (`active | paused | ended`), `catch_up` (`next | all`), `last_spawned_at` (nullable cursor), `next_occurrence_at` (nullable; indexed — drives the due-gate), `created_at`, `updated_at`, and the planning fields below. Duties have no `due_all_day`: creation requires a full datetime `dtstart` and never infers noon or all-day intent. `rrule`/`dtstart`/`timezone` together define the occurrence calendar and are fixed at creation; rescheduling or re-zoning is `end_duty` + `create_duty`, not an edit. The exact duty-only RRULE subset and expansion semantics are documented in `docs/shared/parse/recurrence.md`. As of Stage 1 (`docs/plans/duties.md`) this table exists but nothing writes to it yet — no duty rows are created and no task references one until the Stage 4 backfill.

**Set fields** (duties, migration 011). What a routine needs to make a task with dated steps, defined in `shared/dutyTemplate.ts`. The three JSON columns have one canonical spelling each, like `tag_ids`, and a missing field reads as empty. `steps` and `lead_days` are in use ([docs/worker/duties.md](../worker/duties.md#sets)). `overlap`, `after_done` and `remind` are in place ahead of their features: nothing writes or acts on them yet.

- `steps`: a JSON list of at most 50 `{title, notes, estimateMinutes, dayOffset}`. `dayOffset` counts days from the occurrence, -60 to 60, or is null for a step without a date. Default `[]`.
- `lead_days`: extra notice, 0 to 60. Default 0.
- `overlap`: `keep` leaves an unfinished task when the next occurrence comes, `roll` moves it to the new date. Default `keep`.
- `after_done`: null for a calendar routine, else the gap to count from completion, `{unit, count, timezone, time}`. Fixed at creation, like the calendar.
- `remind`: a JSON list of at most 5 offsets from the due date, spelled as in a reminder's trigger. Default `[]`.

**Planning fields** (tasks and duties). `priority` is `none | low | normal | high | urgent` (default `none`), `estimate_minutes` is null or a whole number from 1 to 60000, and `tag_ids` is JSON text: an array of at most 20 tag ids, without repeats, ascending, with no spaces (`tagIdsText` in `shared/wire/rows.ts` is the only spelling `TagIdsTextSchema` accepts). Rows written before these columns existed stay in the feed, receipts, audit log, exports and each app's stored copy, so the schemas read a missing field as empty. The same goes for a project's `parent_id` and `position`.

**`tags`** — Columns: `id` (text PK, prefixed `g_`), `title` (at most 50 characters), `position` (nullable real), `created_at`, `updated_at`. Titles are not unique in the database. A `tag_ids` entry may name a tag that no longer exists; readers ignore it.

**`saved_filters`** — Columns: `id` (text PK, prefixed `f_`), `title`, `position` (nullable real), `query_json`, `created_at`, `updated_at`. The sync entity is called `filter`. Schemas check only that `query_json` is a JSON object with a whole-number `version`, because one row that fails its schema stops all syncing: a client that does not know the version must still be able to sync and list the filter. The query itself is parsed where it is evaluated; see [task-query.md](task-query.md).

Migration 009 adds the tables and columns above. Saved filters are written by `filter.set` and `filter.delete`; see [task-query.md](task-query.md).

**`taskLinks`** — Directed dependency edges. Columns: `from_task_id` (FK → tasks, cascade), `to_task_id` (FK → tasks, cascade), `link_type` (`blocks | related`). Composite primary key on all three columns.

**`userPreferences`** — Key-value store for user settings. Columns: `key` (text PK), `value`.

**`actionLog`** — Append-only audit log. Columns: `id` (integer autoincrement PK), `tool_name`, `task_id`, `duty_id` (nullable — not yet written; lands with duty mutations), `title`, `detail`, `created_at`.

**`oauthCodes`** — Pending OAuth authorization codes (one minute, single use). Columns: `code` (text PK), `client_id`, `redirect_uri`, `code_challenge` (empty for confidential clients that skipped PKCE), `expires_at` (integer Unix ms), `scope` (default `mcp`).

**`oauthClients`** — Clients that registered themselves through `/oauth/register`. Columns: `client_id` (text PK), `client_name`, `redirect_uris` (JSON array of strings), `created_at` (Unix ms). Pre-registered clients are not stored here; they come from the `OAUTH_CLIENTS` secret.

**`oauthTokens`** — Issued access and refresh tokens, stored only as SHA-256 hashes. Columns: `token_hash` (text PK), `kind` (`access` | `refresh`), `client_id`, `scope`, `family_id` (ties a refresh chain together), `expires_at` (Unix ms), `used_at` (set when a refresh token has been redeemed). Indexed on `family_id` and `expires_at`.

## Exported types

Type-only re-exports of the branded row types inferred directly from the Valibot schemas in `shared/wire/rows.ts`: **`Project`**, **`Duty`**, **`Task`**, **`TaskLink`**, **`ActionLog`**, **`Reminder`**, **`Tag`** and **`SavedFilter`**. There are no hand-written duplicate row interfaces; `worker/src/workspace/tables.ts` binds each table to its schema via `defineTable` codecs and `worker/src/workspace/db.ts` validates ad-hoc SQLite queries.

## See Also

- [[types|shared/types.ts]] — re-exported row types and input shapes
- `shared/wire/rows.ts` — canonical Valibot row schemas (single source of truth)
- `worker/src/workspace/tables.ts` and `worker/src/workspace/db.ts` — typed SQLite row codecs and query decoders
- `worker/src/workspace/migrations/index.ts` — the SQLite DDL these rows come from
- [[readiness]] — predicates that operate on `Task` and `TaskLink` rows
- [[idb-db|pwa/src/idb/db.ts]] — client-side IDB stores (canonical images, queued, landed and retained ops)
