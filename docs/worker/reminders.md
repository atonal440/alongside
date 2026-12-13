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
| `task_id` | The task it belongs to. `reminder.create` requires one; null only on rows made before that rule. No foreign key: see below. |
| `trigger_json` | Canonical `ReminderTrigger` JSON (one spelling, fixed key order). |
| `status` | `active`, `paused`, `acknowledged` or `cancelled` (final). |
| `past_due` | What the dispatcher will do if the time has already passed when it is armed: `send_now`, `inbox_only` or `skip`. Always set explicitly on create. |
| `expires_after_minutes` | How long after the due time an undelivered firing may still be sent (default 1440, at most a week). |
| `snoozed_until`, `snoozed_fire_at` | A snooze, and the firing it delays. Set together or not at all. |

Every new reminder belongs to a task: `reminder.create` refuses a null `taskId` (decided
2026-12-07; a notification with nothing to open was a misfeature). Rows made earlier without a
task keep working, and their edits must keep a title and a fixed (`at`) trigger; the table, the
row codec and the planner all hold that.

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
  cancelled ones only when asked for by status; `task_id: null` keeps older ones made without a task. Each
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

## Web Push (stage 3, `worker/src/workspace/pushDelivery.ts`, `worker/src/push.ts`)

**Keys.** `npm --prefix worker run push:keys -- --subject <https://worker-url | mailto:address>`
makes a P-256 VAPID pair and sets two Worker secrets with wrangler: `VAPID_PRIVATE_KEY` (the
private JWK as JSON; never printed) and `VAPID_SUBJECT`. `--local` writes them to
`worker/.dev.vars` instead. The public key is derived from the private one. Making a new pair
turns off every enrolled browser until it is enabled again. Without the secrets push is off:
enrollment answers `unsupported` and queued deliveries fail as `push is not configured`.

**Subscriptions** (`push_subscriptions`, DO migration `004_push`): one row per enrolled
browser, keyed by endpoint, with its keys, a label (such as "Android Chrome") and the worker
origin it enrolled through (`api_base`, used to build the action URL). Re-enrolling the same
endpoint refreshes it and turns it back on. Turning off keeps the row, disabled.

**Deliveries** (`push_deliveries`): the dispatcher queues one row per enabled subscription for
each `notify` firing, in the same transaction as the inbox row. The alarm sends due rows right
after dispatching (the cron backstop does too):

- 2xx: `sent` (the push service accepted it; it says nothing about whether it was seen).
- 404 or 410: `gone`, and the subscription is disabled.
- Network error, 5xx or 429: retried after 30 s, doubling to at most 30 min, up to 8 attempts,
  then `failed`. A retry that would land after the firing's expiry becomes `expired`; nothing is
  sent after expiry. Other 4xx: `failed`.
- A delivery whose reminder no longer resolves to that firing's due time when it is about to go
  out (acknowledged, snoozed, re-timed, paused or cancelled, say from another device, or gone
  after a restore) is `skipped`.

A batch of up to 50 due deliveries is claimed in one statement (attempt counted, held for two
minutes) before anything is sent, so an overlapping run (the alarm and the cron backstop) does
not send the same row and a crash mid-send retries it later. Every settling write is guarded
on `pending`, so a row turned off meanwhile stays off. The alarm also aims at the next retry. Pushes use urgency `high`, a TTL up to
the firing's expiry (at most just under a day) and the reminder id as `Topic`, so a newer push
for the same reminder replaces one still queued at the push service. The library,
`@pushforge/builder`, uses WebCrypto and encrypts with the `aesgcm` content encoding, which
Chrome and Firefox accept.

The payload is JSON: `{ v: 1, kind: 'reminder' | 'test', title, body, tag, firingId,
reminderId, taskId, dueAt, action: { url, token } }`. The title is the reminder's (or its
task's); the body is the reminder's notes, else the task title when the reminder has its own.
The tag is `reminderId@dueAt`.

**Notification buttons.** The service worker has no bearer token, so each push carries a token
that allows only Done and Snooze on that one firing: an HMAC-SHA-256 of the firing id, keyed
from the VAPID private key. `POST /api/v2/push/actions { firingId, action: 'done' | 'snooze',
token }` needs no bearer token. Done is `reminder.acknowledge`; Snooze is `reminder.snooze`
until ten minutes from the tap (and after the firing). Both go through the planner with a
command id fixed by the reminder, the firing's due time and the action, so a repeated tap (on
any device, including the Android app's own notification) changes nothing. If the reminder
changed since that firing (acknowledged elsewhere, cancelled, re-timed), the action answers
`{ result: 'unchanged', reason }` and changes nothing; the service worker then says so in a
notification instead of closing silently.

**Owner routes** (bearer `AUTH_TOKEN`, Durable Object backend): `GET /api/v2/push/config`
(`{ enabled, publicKey }`), `GET /api/v2/push/subscriptions` (without keys),
`POST /api/v2/push/subscriptions { subscription: { endpoint, keys: { p256dh, auth } }, label? }`,
`DELETE /api/v2/push/subscriptions { endpoint }`, `POST /api/v2/push/status { endpoint }`
(`{ enrolled, disabled_reason }`, so the PWA can tell a browser the server turned off), and
`POST /api/v2/push/test { endpoint }`,
which sends a test notification now and answers `sent`, `gone` or `failed`.

Inbox rows from `find({ entity: 'inbox' })` carry `push`: each delivery's `status`,
`subscription_id` and `attempts`. Subscriptions and deliveries are not synced or exported, and a
restore keeps them.

## Android alarms (stage 4, `app/.../reminders/`)

The Android app sets its own alarms instead of receiving Web Push, so a reminder fires with the
app closed and the phone offline, and Chrome's spam filtering is out of the way.

- **What to alarm for.** `GET /api/v2/reminders/upcoming?hours=168` (owner token) lists the
  active reminders whose current firing is due within the horizon, soonest first. A firing
  already due but not yet expired stays listed when its outcome is (or will be) `notify`, so a
  late alarm or a reboot past the due time still rings; one skipped, sent to the inbox only or
  missed does not:
  `{ generatedAt, items: [{ reminderId, taskId, title, body, fireAt, dueAt, expiresAt }] }`.
  The worker resolves them, so the app keeps no second copy of the resolver (a deviation from
  the plan's "schedule from synced rows"; reminder rows still sync and Android still ignores them).
- **When.** After every sync (`Repository.refresh`) the app fetches the list, keeps it, and sets
  one exact alarm per reminder (`setExactAndAllowWhileIdle`, request code from the reminder id,
  so a newer firing replaces the older one). A firing already due rings at once, and each firing
  rings once (the app remembers which alarms went off). Alarms for firings no longer listed are
  cancelled. A fetch reply older than the last applied change (another fetch, a snooze) is
  dropped, and so is one that finishes after the user switched server. While the app is closed, an inexact half-hourly wake-up (its own private receiver)
  refreshes the list; the system
  may stretch it in Doze. So a reminder made elsewhere shortly before its time may reach the
  phone late or not at all; Web Push in the PWA does not have that gap.
- **Reboot and clock changes.** `ReminderRescheduleReceiver` sets the alarms again from the kept
  list on boot, app update, time or zone change, then fetches the list. Receivers cap their
  network calls (8 s each) so each broadcast finishes within Android's limit; they don't run a
  full sync.
- **Permissions.** `USE_EXACT_ALARM` (Android 13+, granted at install; Play limits it to alarm
  and calendar apps, which is fine while the app is sideloaded) and `SCHEDULE_EXACT_ALARM` up to
  Android 12. Without the grant the alarm is set inexact. `POST_NOTIFICATIONS` is asked once, the
  first time a reminder is waiting to fire on the phone.
- **The notification** (channel "Reminders", high importance) shows the title and body with Done
  and Snooze 10 min. Tapping it opens the task when there is one. An alarm past the firing's
  expiry shows nothing.
- **Buttons.** `POST /api/v2/reminders/actions { reminderId, dueAt, action }` (owner token) runs
  the same action as the Web Push buttons. Both are keyed by reminder, due time and action
  (command id `c_rem` plus a hash), so Done on the phone and Done on the PC for the same firing
  land once. A `snoozed` answer carries `next`, the snoozed firing in the upcoming-list shape, and
  the app sets its alarm from it without another fetch. Offline, the notification comes back with
  a quiet note so the button can be tried again; an `unchanged` answer says the reminder was
  already updated elsewhere. The token-only `push/actions` route leaves `next` out. After the answer the app syncs in the background.
- **One device, one channel.** A phone running the app should leave PWA notifications off
  (the PWA's Settings says so), or both will alert.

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
- **Capabilities.** On the Durable Object backend `get_capabilities` reports
  `features.reminders: true`, `delivery.inbox: "available"` and `backgroundEnabled: true`
  (false during read-only maintenance, when nothing is dispatched). `delivery.webPush` is
  `configured` when both VAPID secrets are set and the key has P-256 shape (32-byte `d`, `x`, `y`); it does not check
  that push services accept them or that any browser is enrolled. The D1 backend stores no reminders and reports all of these as off. The stage 3 device
  acceptance gate passed on 2026-12-07 (Pixel and PC), which is why this now reports true. The Android exact-alarm path (stage 4) was also confirmed on
  the Pixel: an alarm rang (2026-12-07), and the app was confirmed working there on 2026-12-13.
- **No `sending` state.** A delivery is claimed by moving its next attempt forward before it is
  sent, which covers the plan's `sending` recovery without another status.
