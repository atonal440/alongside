# Reminders

Reminders notify the user about a task at a scheduled time, resolved dynamically from task dates and dispatched without polling via `WorkspaceDO` alarms plus Android `AlarmManager` notifications. Reminders are created explicitly (`reminder.create`); creating a task never creates one implicitly.

## Data Model (`reminders` & `reminder_firings`)

Every reminder belongs to a `task_id` (`t_…`) and stores:

- **`title`, `notes`**: nullable display strings (`null` title displays the task title).
- **`trigger`**:
  - `{ kind: 'at', at }` — fixed UTC minute instant.
  - `{ kind: 'task_date', role: 'available_from' | 'target' | 'deadline', offset }` — dynamic offset (`elapsed_minutes` or `calendar_days` + `localTime`) anchored to the task's date (or inherited `available_from`/`deadline` from an ancestor task; `target` uses only the task's own `due_date`).
- **`past_due`**: `'send_now' | 'inbox_only' | 'skip'` when resolved after the scheduled instant.
- **`expires_after_minutes`**: expiry window (`1..10080`, default `1440` minutes), after which undelivered firings become `'missed'`.
- **`status`**: `'active' | 'paused' | 'acknowledged' | 'cancelled'`.
- **`snoozed_until` / `snoozed_fire_at`**: active snooze override tied to the current scheduled instant; moving the underlying task date clears the stale snooze.

`reminder_firings` acts as the durable firing log / inbox (`notify`, `inbox_only`, `skipped`, `missed`), unique per `(reminder_id, due_at)` so re-runs are idempotent.

## Commands & Queries

- **Commands (`apply_changes` / `POST /api/v2/changes`):** `reminder.create`, `reminder.content.set`, `reminder.trigger.set`, `reminder.status.set`, `reminder.snooze`, `reminder.acknowledge`. Setting a new trigger or setting status `'active'` re-arms an acknowledged reminder cleanly.
- **Reads (`find` & `get_context`):** `find` supports `entity: "reminder"` (with resolved trigger state) and `entity: "inbox"` (`reminder_firings`). `get_context` for a task includes its non-cancelled reminders and resolutions; `get_context` for a reminder includes its task, current resolution, and last 5 firings.

## Dispatch & Scheduling (`WorkspaceDO`)

- `WorkspaceDO.scheduleNextAlarm()` computes the minimum of the next active duty occurrence (`dutyScheduler.ts`) and the earliest unhandled active reminder (`nextReminderDueMs` in `reminderDispatcher.ts`), scheduling one exact DO alarm (`ctx.storage.setAlarm`).
- When the DO alarm or the 15-minute cron backstop (`scheduled.ts`) fires (and `MAINTENANCE_READ_ONLY !== 'true'`), `dispatchDueRemindersSync` evaluates active reminders against task dates and planning timezone (`shared/reminders.ts`), recording due rows in `reminder_firings`.
- Old `reminder_firings` rows age out periodically via `pruneRetentionSync`.

## Android Alarm Endpoints

- **`GET /api/v2/reminders/upcoming?hours=168`** (`hours` `1..744`): returns `{ generatedAt, items }` for active reminders firing in the requested window, used by Android (`ReminderAlarms.kt`) to schedule exact `AlarmManager` notifications on device.
- **`POST /api/v2/reminders/actions`**: handles notification actions (`{ reminderId, dueAt, action: 'done' | 'snooze' }`). `'done'` acknowledges the reminder; `'snooze'` shifts `snoozed_until` 10 minutes past the later of `now` and `dueAt` and returns `{ result: 'snoozed', next }` so Android can reschedule locally without a second fetch.

*(Note: Web Push enrollment and `/api/v2/push/*` routes for the PWA have been retired; notification delivery runs on Android alongside the shared `reminder_firings` inbox.)*
