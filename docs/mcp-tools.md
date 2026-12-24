# MCP Tools Reference

Alongside exposes two Streamable HTTP / JSON-RPC 2.0 MCP endpoints:

- **`POST /mcp`** — **14 daily tools** for reading, searching, planning, duties, reminders, and task workflows. Accepts either `AUTH_TOKEN` or a `/mcp`-scoped OAuth 2.1 access token.
- **`POST /mcp/admin`** — **4 backup & restore tools** (accepts `AUTH_TOKEN` or an OAuth 2.1 access token granted the `mcp:admin` scope; `mcp`-only tokens receive `403 insufficient_scope`).

Both endpoints also accept `GET` (SSE endpoint announcement) and `DELETE` (`204`), and enforce `MAINTENANCE_READ_ONLY="true"` (`503` with `Retry-After: 5` on mutating tool calls).

---

## Tool Inventory

### Default `/mcp` Endpoint (14 Tools)

| Group | Tools | Purpose |
| --- | --- | --- |
| Foundation | `get_capabilities`, `resolve_time` | Temporal capabilities, workspace timezone/hours, natural-time resolution |
| Reliable Planner | `preview_changes`, `apply_changes` | Compile loose intents or execute validated standalone/batched commands with receipts |
| Reads | `catch_up`, `find`, `get_context`, `get_history`, `describe_commands` | What changed and what is stuck, cursor-paged queries, entity neighborhoods, audit log, live command schemas |
| Convenience Verbs | `add_task`, `complete_task`, `defer_task`, `update_task`, `focus_task` | Single-step task mutations compiling into the same planner + `command_audit` |

### Admin `/mcp/admin` Endpoint (4 Tools)

| Tool | Purpose |
| --- | --- |
| `export_workspace` | Portable v2 JSON export across all user-owned data |
| `restore_workspace` | `"preflight"` validation + `"apply"` atomic workspace replacement |
| `get_workspace_snapshot` | Consistent workspace snapshot including revisions and sync cursor |
| `export_planning_settings` | Export planning timezone, working hours, and buffer settings cleanly |

*(MCP App display widgets (`show_tasks`) and legacy task recurrence have been retired; use `duty.create` via `apply_changes` for repeating work.)*

---

## Foundation Tools

### `get_capabilities`
Returns supported temporal roles, recurrence rules, and workspace limits (`MAX_BATCH_COMMANDS = 100`, readiness heuristics, etc.).

### `resolve_time`
Resolves relative date/time expressions (such as `"tomorrow morning"`, `"end of week"`) against the workspace planning timezone and working hours without mutating data.

---

## Read Tools

### `catch_up`
A compact picture of the workspace, for a conversation that is starting or an agent that checks in through the day. Titles, IDs and counts only, never notes or whole rows.

- `since`: the `cursor` of an earlier result, or any ISO 8601 instant with an offset. Defaults to 7 days ago. The server keeps no cursor, so each caller saves its own. `quiet: true` means no task, project, duty, link or reminder changed since then; tags, saved filters and settings don't count, and neither does a duty whose series runs out on its own.
- `project_id`: only this project and its subprojects.

It returns `changes` (one line per actor and thing, with `did` in words and the last `reason` given; link and reminder changes are on their task's line), `counts`, `focused` (up to 10), `ready` (the 10 that score highest), `projects` with open tasks, and `signals`. `changes_omitted` (over 40) and `signals_omitted` (over 12) say what was left out. It reads at most the newest 1,000 commands; `history_from` appears when there were more, or when `since` is older than the 90 days of history that are always kept. `restored: true` (with `quiet: false`) means a backup replaced the workspace after the cursor was taken: the restore isn't listed as changes, and listed ones may have been undone by it.

Signals state what is true and leave the response to the caller:

| Signal | Meaning |
| --- | --- |
| `put_off_past_deadline` | It, or a task it is a step of, is put off to the deadline or later, or to someday, or can't start until then. The deadline can be its parent's |
| `overdue` | The deadline has passed, or the due day or time has and the task isn't put off |
| `deadline_soon` | The deadline is within 7 days |
| `steps_all_done` | Every subtask is done and the task is open |
| `blocked_by_put_off` | The first task waits for the second, which is put off |
| `focused_repeatedly`, `put_off_repeatedly` | 3 or more `times` in the last 30 days; moving a task sooner doesn't count |
| `returns_together` | 4 or more put-off tasks come back on one day; `count` has the number and `tasks` names up to 10 |
| `plan_without_steps` | A ready `plan` task with no subtasks |
| `untouched` | A ready task unchanged for 21 `days` or more |

A step of a put-off task counts as put off here, although `find` with preset `ready` still returns it. Tasks in archived projects are left out of everything but `changes`. Days are in the planning time zone, or UTC without one. The rules live in `shared/catchUp.ts`.

### `find`
Deterministic, cursor-paged search (`limit` `1..200`, default `50`; opaque `nextCursor`).

- `entity`: `'task' | 'project' | 'duty' | 'reminder' | 'inbox' | 'tag' | 'filter' | 'event'`
- For `entity: "task"`:
  - `preset: "ready"` restricts to unblocked, non-deferred pending tasks (mutually exclusive with `filter.statuses`).
  - `filter`: `statuses` (`['pending']` default, or `['pending', 'done']`), `text` (case-insensitive substring in title/notes), `project_id` (with its subprojects unless `include_subprojects` is `false`), `parent_id` (task ID or `null` for top-level only), `focused` (`boolean`), `tags` (names or IDs; keeps what carries any of them), `priority` (a list), `max_estimate_minutes` (leaves out the unestimated).
  - `sort`: `'created' | 'updated' | 'due' | 'deadline' | 'readiness' | 'priority'` (default `'created'`); `order`: `'asc' | 'desc'`.
  - `filter_id` (a saved filter) or `query` (the same kind of question, unsaved) replaces `preset`, `filter`, `sort` and `order`; only `limit` and `cursor` go beside it. The fields are in [task-query.md](shared/task-query.md). A question that depends on the day needs the workspace time zone and is refused without one. `missing: {projects, tags}` lists what it names that was deleted, and `problem` says when it finds nothing because of that.
- For `entity: "filter"`: every saved filter in the apps' order, each with its `query`. One this version can't read has `query: null` and says why in `problem`.
- For `entity: "project"`: `filter.status` (`'active'` default or `'archived'`) and `filter.parent_id` (project ID, or `null` for top-level only).
- An archived project hides itself, its subprojects and their unfinished tasks. `filter.project_id` naming a hidden project (or `filter.parent_id` naming the project or task) shows them; finished tasks always show; preset `ready` never returns them. A duty it stops keeps its status, and reads as `next_occurrence_at: null` with `stopped_by_project: {id, title}` (null otherwise).
- For `entity: "duty"`: `filter.status` (`'active' | 'paused' | 'ended'`; default active + paused) and `filter.project_id` (with `include_subprojects`, as for tasks) and the same `tags`, `priority` and `max_estimate_minutes` as tasks. Materializes due occurrences on read unless `MAINTENANCE_READ_ONLY="true"`.
- For `entity: "reminder"`: `filter.status` (`'active' | 'paused' | 'acknowledged' | 'cancelled'`; default active + paused) and `filter.task_id`. Returns each reminder with its resolved firing state.
- For `entity: "tag"`: every tag in the order the apps show them, each with `open_tasks`. Takes no filters.
- For `entity: "event"`: the owner's Google Calendar events, soonest first, on the days `filter.from` (default today) to `filter.to` (default six days later) in `filter.timezone` (default the workspace's). Timed events add `localStart` and `localEnd`. `incomplete` says when the days asked for go past the copied window. Empty with `unavailable` until the owner connects a calendar and lets assistants see it. See [calendar.md](worker/calendar.md).
- For `entity: "inbox"`: lists `reminder_firings`, newest `due_at` first, filterable by `filter.outcome` (`'notify' | 'inbox_only' | 'skipped' | 'missed'`) and `filter.reminder_id`.

### `get_context`
Reads a single entity at `depth: 0` (row + entity/structural revisions) or `depth: 1` (default, adds full neighborhood):
- **`task`:** project, parent, ordered subtasks, readiness explanation, prerequisites (`blocks` incoming), dependents (`blocks` outgoing), `related` tasks, and non-cancelled reminders with resolved schedules.
- **`project`:** `path` from the top level and direct `subprojects`; then, over the project and everything under it, ready tasks, status counts, `facts` (overdue, undated, next date, last activity; days in the planning time zone, or UTC without one) and unended duties.
- **`duty`:** project plus the 20 most recent materialized task instances.
- **`reminder`:** parent task, current schedule resolution, and 5 most recent inbox firings.
- **`tag`:** its open tasks and its routines that have not ended.
- **`filter`:** its parsed `query`, or `null` with the `problem`.
- **`link`:** `{ entity: 'link', from, to, linkType }`.
- **`settings` / `preferences`:** workspace planning settings or preference key/value map.

### `get_history`
Returns recent workspace mutations sorted newest first (`{ entries }`). Merges `command_audit` entries (`source: "command"`, carrying `command_id`, `actor`, `reason`, and `changes` diffs) with any historical `action_log` rows (`source: "action_log"`). Note: reliable v2 commands and convenience verbs record entries in `command_audit` rather than appending duplicate `action_log` rows.

### `describe_commands`
Returns live JSON Schema variants, an example envelope, and exact error codes for one command family:
`'task' | 'project' | 'duty' | 'reminder' | 'tag' | 'filter' | 'link' | 'planning' | 'preference'`.

---

## Reliable Planner (`preview_changes` & `apply_changes`)

### `preview_changes`
Accepts either a strict `CommandEnvelope` or a **loose intent** (`intent: true`):

```json
{
  "intent": true,
  "contractVersion": 2,
  "actor": "llm",
  "commands": [
    { "kind": "project.create", "clientRef": "proj", "values": { "title": "Tax Prep" } },
    { "kind": "task.create", "values": { "title": "Gather W-2s", "notes": null, "kickoffNote": null, "taskType": "action", "project": "@proj" } }
  ]
}
```

Loose intents omit revisions and IDs, use `clientRef` on creations, and reference earlier items in the same batch as `"@clientRef"`. `preview_changes` compiles the workspace state and returns `{ pinnedEnvelope, preview }`.

### `apply_changes`
Executes a strict `CommandEnvelope` (standalone command, or 2–100 commands sharing top-level `expectedStructuralRevision`) atomically inside `WorkspaceDO`.

- **Idempotency:** Retrying the exact same `commandId` and normalized payload replays the stored `ChangesResult` receipt without re-applying. Using the same `commandId` with a different payload fails with `command_id_conflict`.
- **Command Families:**
  - `task.*`: `task.create`, `task.content.set`, `task.type.set`, `task.project.set`, `task.parent.set`, `task.due.set` (target date/all-day), `task.dates.set` (`availableFrom`/`deadline` `TemporalPoint`), `task.priority.set`, `task.estimate.set`, `task.tags.set` (the whole list), `task.focus.set`, `task.defer.set`, `task.complete`, `task.reopen`, `task.delete`.
  - `project.*`: `project.create`, `project.content.set`, `project.parent.set`, `project.archive`, `project.reopen`, `project.delete`.
  - `filter.*`: `filter.set` (creates or replaces a saved filter), `filter.delete` (standalone only).
  - `duty.*`: `duty.create` (`SeriesRrule` + minute-UTC `dtstart` + optional `timezone` + `catchUp: 'next' | 'all'`), `duty.content.set`, `duty.status.set`, `duty.next.set` (`notBefore`: skips ahead, or takes a skip back), `duty.occurrence.start` (makes the next occurrence's task now).
  - `reminder.*`: `reminder.create`, `reminder.content.set`, `reminder.trigger.set`, `reminder.status.set`, `reminder.snooze`, `reminder.acknowledge`.
  - `tag.*`: `tag.create`, `tag.content.set` (name and position), `tag.delete` (standalone). See [Tags, priority and estimates](shared/tags-priority-estimates.md).
  - `link.*`: `link.add`, `link.remove` (`blocks` or `related`).
  - `preference.*` & `planning.*`: `preference.set`, `planning.set` (standalone only).

---

## Convenience Verb Tools

These five tools accept ergonomic arguments, mint/check an optional `commandId` and `expectedRevision`, compile into the command planner inside `WorkspaceDO`, and return the updated entities cleanly:

- **`add_task`** — Creates a non-recurring pending task (`title` required; optional `notes`, `due_date`, `task_type`, `project_id`, `kickoff_note`, `parent_id`, `position`, `deadline`, `available_from`, `timezone`, `priority`, `estimate_minutes`, `tags`). Directs repeating work to `duty.create`.
- **`complete_task`** — Marks a task `done` (refuses while subtasks are open; never spawns recurring successor tasks).
- **`defer_task`** — Sets `kind: "until"` (ISO timestamp) or `"someday"`.
- **`update_task`** — Updates any subset of `title`, `notes`, `status` (`"pending"` to reopen), `due_date`, `task_type`, `project_id`, `kickoff_note`, `session_log`, `parent_id`, `position`, `deadline`, `available_from`, `timezone`, `focused_until`, `priority`, `estimate_minutes`, `tags` (replaces the list). In both verbs `tags` takes names or IDs, and a name not in use yet creates the tag.
- **`focus_task`** — Focuses a task for `hours` (`0 < hours ≤ 24`, default `3`), clearing deferral.

---

## Output Shaping & Error Envelope

- **Tags:** rows show `tag_ids` as a list, and `find` and `get_context` add `tags`, a map from the IDs in the result to their names, when there are any.
- **Structured date roles (`presentRows`):** Tool outputs parse stored JSON strings for `available_from` and `deadline` into readable `TemporalPoint` objects (`{ kind: 'date', date, timezone }` or `{ kind: 'instant', at, timezone }`) for conversational callers; `/mcp/admin` portable tools (`export_workspace`, `get_workspace_snapshot`, etc.) preserve raw stored strings so exports round-trip byte for byte.
- **Tool errors:** Domain and validation failures return MCP tool results with `isError: true` and `structuredContent: { contractVersion: 2, error: { code, path, message, retryable, recoveryHint } }`. Exact family codes (`revision_conflict`, `structural_conflict`, `command_id_conflict`, `graph_cycle`, `missing_date`, `invalid_transition`, `capacity_exceeded`, etc.) are listed dynamically by `describe_commands`.
