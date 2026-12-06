# Reminders (Slice 5)

Status: proposed plan (2026-12-06). Nothing here is implemented yet. This
narrows and sequences [power-user-todo.md §6](power-user-todo.md) and the Slice
5 boxes in [the implementation checklist](power-user-todo-implementation-todo.md).
Where this plan differs from §6, this plan wins and §6 should be edited to match
when the first stage lands.

## Goal

A reminder that reaches Vee's phone or desktop at the time asked for, with the
app closed, that an LLM can create through MCP, and that never fires by
default. Acceptance (from §6 and §12): one real opted-in device receives an
explicit reminder while the app is closed.

## What changed since §6 was written

§6 assumes D1, a one-minute cron, delivery leases and fencing tokens. Storage is
now one `WorkspaceDO` per workspace (production since 2026-12-01) and it
already schedules duty materialization with `ctx.storage.setAlarm`
(`worker/src/workspace/WorkspaceDO.ts`, `computeNextAlarmMs` in
`dutyScheduler.ts`). The DO is single-threaded, so:

- Reminders join the same alarm: `computeNextAlarmMs` takes the minimum of the
  next duty occurrence and the next pending delivery. Exact-time, no polling,
  no one-minute cron.
- Leases and fencing tokens are unnecessary. A delivery is marked `sending` in
  one transaction, the push `fetch` happens after commit, and the result is
  recorded in a second transaction. A crash between them leaves `sending`; the
  next alarm treats an old `sending` row as retryable (at-least-once, with a
  stable notification id so the client collapses duplicates via the
  notification `tag`).
- The 15-minute cron stays only as a backstop that calls the same function.

## Model (first cut)

Kept from §6: owner union (standalone or task; block owners wait for Slice 4),
trigger union (`absolute`, `task_date` with an offset), state
(`active|paused|acknowledged|cancelled`), revision, generation, resolved
`fire_at`, `snoozed_until`, expiry (default 24 h after `fire_at`), explicit
`past_due` policy (`send_now|inbox_only|skip`) on create, and the anchor rules
(removing the date pauses with `missing_anchor`; moving it bumps generation and
clears snooze; acknowledged stays acknowledged).

Tables (DO SQLite migration, mirrored in `shared/schema.ts`):

- `reminders`: the intent above. A sync entity, so both apps and MCP see it.
- `reminder_deliveries`: one row per (reminder, generation, channel), with
  `pending|sending|sent|failed|missed|cancelled`, attempt count, next attempt,
  last error. Not synced; readable through an inbox query.
- `push_subscriptions`: endpoint, keys, user agent label, created, last
  success, disabled reason. Never synced, never exported (credentials).

Effective dates: a `task_date` trigger resolves against the task's effective
date (3c inheritance) and records which task supplied it. Any write that
changes a contributing date recomputes `fire_at` in the same plan.

## Surfaces

- **Commands** (one planner, as every other write): `reminder.create`,
  `reminder.trigger.set`, `reminder.content.set`, `reminder.status.set`
  (pause/resume/cancel), `reminder.snooze`, `reminder.acknowledge`. Completing
  or deleting a task cancels its active reminders in the same plan.
- **MCP**: no new tool. The commands go through `preview_changes` /
  `apply_changes` and `describe_commands({ family: 'reminder' })`; `find`
  gains `entity: 'reminder'`; `get_context` on a task lists its reminders; an
  `entity: 'inbox'` read lists recent deliveries with honest states. A quick
  verb (`add_reminder`) only if usage shows it is needed.
- **Sync**: reminder rows in snapshot/feed; client protocol bump.
- **PWA**: a "Remind me" control on task detail and a standalone reminder entry,
  an inbox list, notification permission + subscription enrollment in settings
  with a "Send test" button, and a service-worker `push` handler whose actions
  are Done (acknowledge), Snooze 10 min and Open.
- **Android**: see question 1.

## Delivery

- **Inbox** always: the delivery row is the inbox entry.
- **Web Push** from the Worker with a WebCrypto implementation (the `web-push`
  npm package needs Node crypto). Candidates: `@pushforge/builder`,
  `@block65/webcrypto-web-push`; pick by a spike that sends to a real
  subscription. VAPID keys are Worker secrets, set by a script like
  `npm run oauth:client`, never committed.
- 404/410 from the push service disables the subscription. Network, 5xx and
  429 retry with capped backoff (8 attempts, never past expiry). Past expiry
  becomes `missed` and stays in the inbox; an outage never produces a burst of
  stale pushes.

## Stages (each a PR, each shippable)

1. **Model and commands.** Migration, codecs, planners, anchor recompute,
   MCP/REST reads, sync entity, export without subscriptions. No delivery yet;
   reminders are visible and editable. Fake clock tests for DST, offsets and
   inheritance.
2. **Alarm dispatcher and inbox.** Reminders in `computeNextAlarmMs`, delivery
   rows, `sending` recovery, expiry to `missed`, inbox read. Fake push adapter.
3. **Web Push.** Library spike, VAPID secrets script, subscription endpoints,
   PWA enrollment, service-worker handler and notification actions. Acceptance:
   PWA installed on the Pixel, app closed, reminder arrives; recorded in the
   checklist.
4. **Android** (depends on question 1).
5. **Later, only if wanted:** quiet hours, bounded nag repeats, reminders on
   duty occurrences (Slice 6 templates), block reminders (Slice 4).

Rough size: stages 1–3 are about three medium PRs; stage 4 depends on the path.

## Rules this follows

- Unopinionated: no reminder is ever created implicitly (not by deadlines, not
  by duties, not by focus). Presets, if added, are explicit and user-defined.
- No legacy paths: commands only; no v1 routes, no task-field hacks.
- Honest status: `sent` means the push service accepted it, not that Vee saw
  it; acknowledgement is tracked separately.

## Open questions for Vee

1. **Android notifications.** (a) Use the installed PWA's Web Push on the phone
   and don't touch the native app yet; (b) the native app schedules local
   alarms from synced reminder rows with `AlarmManager` (works offline, exact,
   no server push, needs the exact-alarm permission, and must not double up
   with Web Push); or (c) Firebase Cloud Messaging (needs a Firebase project and
   `google-services.json`). Recommendation: (b) as stage 4, since reminder rows
   sync anyway and it keeps Google services out.
2. **Where should a reminder fire if several devices are enrolled?** All of
   them (simplest), or per-reminder channel choice?
3. **Standalone reminders.** Needed in the first cut ("remind me at 6 to call
   Mom" with no task), or task-anchored only at first?
4. **Repeating reminders.** "Every weekday at 9" as a reminder rather than a
   task: first cut, or wait for duty templates (stage 5)?
5. **Quiet hours.** Skip for now (default off anyway), or include in stage 2?
6. **Snooze choices.** Fixed (10 min, 1 h, tomorrow morning) or configurable
   as a stored preference?
