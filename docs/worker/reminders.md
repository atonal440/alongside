# Reminders (`shared/reminders.ts`, `worker/src/domain/reminderCommands.ts`)

A reminder is something the user asked to be told about at a time. Nothing creates one
implicitly: not a deadline, not a duty, not focus. Stage 1 stores reminders, edits them through
the one command planner, syncs them and reads them over MCP. Stage 2 wakes the workspace at
each firing and records it in an inbox. Pushing a notification to a device is stage 3 (Web
Push) and stage 4 (Android alarms) of [the plan](../plans/reminders.md).

Reminders exist only in the Durable Object workspace (production since 2026-12-01). On the D1
backend reminder commands are refused with `unsupported`, `find` returns none, and a restore
document that carries reminders is refused.

## The row

| Column | Meaning |
| --- | --- |
| `id` | `r_*`, minted by the caller like every other entity. |
| `title`, `notes` | What the notification says. A null title shows the task's title. |
| `task_id` | The task it belongs to, or null for a standalone reminder. No foreign key: see below. |
| `trigger_json` | Canonical `ReminderTrigger` JSON (one spelling, fixed key order). |
| `status` | `active`, `paused`, `acknowledged` or `cancelled` (final). |
| `past_due` | What the dispatcher will do if the time has already passed when it is armed: `send_now`, `inbox_only` or `skip`. Always set explicitly on create. |
| `expires_after_minutes` | How long after the due time an undelivered firing may still be sent (default 1440, at most a week). |
| `snoozed_until`, `snoozed_fire_at` | A snooze, and the firing it delays. Set together or not at all. |

A standalone reminder needs a title and a fixed (`at`) trigger; the table, the row codec and
the planner all hold that.

## Triggers and resolution

```ts
{ kind: 'at', at: MinuteInstant }
{ kind: 'task_date', role: 'available_from' | 'target' | 'deadline', offset: RelativeOffset }
```

The time a reminder fires is **never stored**. `resolveReminder(reminder, tasks, planningZone)`
computes it from the trigger and the task rows as they are now, and the worker, the PWA and
the tests all use that one function. So moving a task's date moves its reminders with no
extra write, and clearing the date makes them wait.

- `target` is the task's due date. An all-day target is a date in the workspace planning zone;
  a timed one is its instant. Targets are not inherited.
- `available_from` and `deadline` use the **effective** date (Slice 3c inheritance): a subtask's
  deadline reminder follows the earliest deadline among it and its ancestors, and the result
  names the task that supplied it (`sourceTaskId`).
- `elapsed_minutes` counts from the role's boundary: the instant itself, the start of the day
  for an all-day availability, and the end of the day for an all-day target or deadline. So
  "an hour before an all-day deadline" is 23:00 local on that day.
- `calendar_days` shifts the date and lands on `localTime` in the date's own zone, so a "9:00
  the day before" reminder stays at 9:00 across a daylight-saving change. A local time that
  the clock change skips moves to the next one that exists (02:30 becomes 03:30).

The result is one of:

- `scheduled`: `fireAt`, `dueAt` (the snooze time while a snooze of this firing holds), and
  `expiresAt` (`dueAt` plus `expires_after_minutes`).
- `paused`, `acknowledged`, `cancelled`: the status, nothing to fire.
- `waiting` with a reason that clears by itself when its cause does: `missing_anchor` (the
  date is unset), `task_closed` (the task is done; reopening it re-arms), `task_missing` (the
  task was deleted), `no_planning_zone` (an all-day target with no planning zone set) or
  `unresolvable`.

A snooze records the `fireAt` it delayed. If the anchor then moves, the new firing does not
match it and the snooze is ignored, which is the plan's "moving the date clears the snooze"
without a second write.
If the date moves back to the snoozed time while the snooze still holds, the snooze applies
again: it is the same firing the user delayed, held no later than the time they chose.

## Commands

All six are standalone (one per envelope, like duty commands) and write a receipt, an audit
row and, through MCP, an action-log entry with the task's id and title.

| Command | Effect |
| --- | --- |
| `reminder.create` | `values: { title, notes, taskId, trigger, pastDue, expiresAfterMinutes? }`. The task must exist (`task.exists` guard). |
| `reminder.content.set` | Replaces title and notes. |
| `reminder.trigger.set` | Replaces trigger, `pastDue` and expiry. Clears any snooze; an acknowledged reminder becomes active again. |
| `reminder.status.set` | `active`, `paused` or `cancelled`. Clears any snooze. Same-status and anything after `cancelled` are `invalid_transition`. |
| `reminder.snooze` | `until`, a future instant later than the current due time (a snooze only delays). Only for an active reminder with a scheduled firing. |
| `reminder.acknowledge` | Active to acknowledged; clears any snooze. |

Loose-intent `preview_changes` fills in revisions and IDs for all six, merging partial
`values` for the content and trigger commands.

## Reads

- `find({ entity: 'reminder', filter?: { status?, task_id? } })`: newest first; acknowledged and
  cancelled ones only when asked for by status; `task_id: null` keeps standalone ones. Each
  item carries its `resolution`.
- `get_context({ entity: 'reminder', id })`: the row plus `context: { task, resolution }`.
- `get_context({ entity: 'task', id })`: `context.reminders` lists the task's reminders that
  are not cancelled, each with its resolution.
- `describe_commands({ family: 'reminder' })`.

## Dispatch and inbox (stage 2, `worker/src/workspace/reminderDispatcher.ts`)

The `WorkspaceDO` alarm already woke the workspace for the next duty occurrence. Its
`computeNextAlarmMs` now takes the earlier of that and the next **unhandled firing**: an
active reminder whose resolution is `scheduled` and which has no inbox row for its current
`dueAt`. Every command re-runs that computation, so creating, snoozing or moving a date
re-aims the alarm. The 15-minute cron backstop calls the same dispatch.

When the alarm runs, `dispatchDueRemindersSync` writes one `reminder_firings` row (the inbox)
for every firing whose `dueAt` has come, in one transaction. A row is keyed by
`(reminder_id, due_at)`: a repeated alarm or a cron run adds nothing, while a snooze or a moved
date gives a new due time and so a new firing. The row keeps the title shown, the task, the
trigger's `fire_at`, the `due_at` and an outcome:

- `missed`: the dispatcher got to it after `expiresAt` (an outage, or a reminder set with a
  time far enough in the past). It stays in the inbox; nothing is sent later.
- When the firing was **armed late** (the write that produced its due time came after that
  time: the reminder's own last change, a change to its task such as reopening it, or a change
  to the task whose date anchors it), its
  `past_due` policy decides: `send_now` gives `notify`, `inbox_only` gives `inbox_only`, `skip`
  gives `skipped`.
- Otherwise `notify`.

Stage 3 sends a Web Push for each `notify` row; `inbox_only`, `skipped` and `missed` rows are
never pushed. The inbox is local to the workspace: not synced and not exported. A restore
keeps it, so restored reminders whose firing was already handled do not fire again.

The dispatcher reads only the active reminders, their tasks and those tasks' ancestors, and
checks each firing by its key, so the work per write follows the number of active reminders,
not the workspace's size or inbox history. When the alarm backs off after a failure (5
minutes), a reminder due sooner still sets the alarm.

Read it with `find({ entity: 'inbox', filter?: { outcome?, reminder_id? }, limit?, cursor? })`,
newest due first, or as `recent_firings` (the last 5) in a reminder's `get_context`.

"Armed late" uses `updated_at`, so an unrelated edit to the anchoring task after its reminder
came due, while the dispatcher was not running, also counts as late. The alarm normally runs
at the due minute, before any such edit, so this matters only after an outage.

## Storage and sync

DO migration `002_reminders` adds the `reminders` table and its version and sync triggers.
SQLite cannot widen a `CHECK`, so it rebuilds `entity_versions` and `sync_feed` with
`'reminder'` allowed, copying every row and keeping the feed's `AUTOINCREMENT` counter (the
rename carries the `sqlite_sequence` row), with all triggers dropped first and recreated after.
On a fresh database the baseline already has the new shapes and the rebuild copies nothing.

Reminders go to clients only through `sync_feed`; the legacy `change_feed` skips them, as it
does preferences. The sync entity is `{ entity: 'reminder', key: id, row }`. Client protocol 8
parses it and the `reminder.*` action names, and the sync read gate now requires 8. Android
ignores sync entities it does not know until stage 4 adds them.

`task_id` has no foreign key on purpose. A reminder must not block deleting its task, and the
sync snapshot does not count it as a dangling reference: a reminder whose task is gone simply
waits as `task_missing` until it is cancelled.

Export (`reminders` family, optional in older documents) and restore carry reminders.

## Deviations from the plan

- **Lazy anchors instead of stored `fire_at` and generations.** The plan stored a resolved
  `fire_at`, recomputed it in every plan that changes a contributing date, and bumped a
  generation. Resolving on read gives the same answers without touching every task planner,
  and the snooze's `snoozed_fire_at` plays the generation's role. One visible difference:
  clearing a date and setting it again re-arms the reminder rather than leaving it paused.
- **Completing or deleting a task does not rewrite its reminders.** They wait as
  `task_closed` or `task_missing` instead of being cancelled in the same plan. Reopening a
  task re-arms them. Stage 2's dispatcher skips anything not `scheduled`.
- **One inbox row per firing instead of a delivery row per channel.** Stage 2 has only the
  inbox, so `reminder_firings` is keyed by firing; stage 3 adds per-subscription push
  deliveries that point at a firing row.
- **`features.reminders` in capabilities stays false** until a notification reaches a device (stage 3).
