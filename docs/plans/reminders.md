# Reminders (Slice 5)

Status: stages 1 to 3 built (2026-12-07): model, commands, sync, MCP reads and export, the
alarm dispatcher and inbox, then Web Push with PWA enrollment, on the Durable Object backend
only. Stage 3's acceptance passed on 2026-12-07 (a closed-app reminder arrived on the Pixel and the
PC; Chrome on Android showed it behind a "possible spam" notice). Stage 4 (Android alarms from a
worker-resolved upcoming list) is built and awaits a test on the Pixel. See
[docs/worker/reminders.md](../worker/reminders.md), including its deviations (lazy anchors
instead of a stored `fire_at` and generation; completing or deleting a task leaves its reminders
waiting rather than cancelling them; one inbox row per firing). This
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

Kept from §6: owner union (a task in the first cut; standalone was built, then dropped per decision 3; block owners wait for Slice 4),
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
- **PWA**: a "Remind me" control on task detail,
  an inbox list, notification permission + subscription enrollment in settings
  with a "Send test" button, and a service-worker `push` handler whose actions
  are Done (acknowledge), Snooze 10 min and Open.
- **Android**: native local alarms from synced rows (decision 1).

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
4. **Android local alarms.** Schedule from synced rows, rebuild after sync and
   on boot, notification actions as queued commands, exact-alarm permission
   flow. Acceptance: phone receives a reminder with the app closed and offline.
5. **Later, only if wanted:** quiet hours, bounded nag repeats, reminders on
   duty occurrences (Slice 6 templates), block reminders (Slice 4).

Rough size: stages 1–3 are about three medium PRs; stage 4 is one more medium Android PR.

## Rules this follows

- Unopinionated: no reminder is ever created implicitly (not by deadlines, not
  by duties, not by focus). Presets, if added, are explicit and user-defined.
- No legacy paths: commands only; no v1 routes, no task-field hacks.
- Honest status: `sent` means the push service accepted it, not that Vee saw
  it; acknowledgement is tracked separately.

## Decisions (Vee, 2026-12-06)

1. **Android: native local alarms (stage 4).** The app schedules exact alarms
   from synced reminder rows with `AlarmManager` (`setExactAndAllowWhileIdle`,
   with the exact-alarm permission requested when the first reminder is set)
   and posts the notification itself, with Done / Snooze actions sent as
   ordinary queued commands. No Firebase. To avoid doubling up on the phone, a
   device that runs the native app does not also enroll the PWA for Web Push;
   the enrollment screen on Android Chrome says so. Alarms are rebuilt after
   each sync and on boot.
2. **Every enrolled device fires.** No per-reminder channel choice in the first
   cut. The notification `tag` is the reminder id plus generation, so
   acknowledging on one device lets the others drop theirs on next sync.
3. ~~Standalone reminders are in the first cut~~, alongside task-anchored ones.
   **Revised 2026-12-07:** every reminder belongs to a task. After the Android
   test, Vee found a reminder with nothing to open a misfeature ("I misunderstood
   the concept of standalone reminders"). `reminder.create` now requires `taskId`;
   rows made earlier without a task keep working.
4. **Repeating reminders wait** for duty templates (stage 5, with Slice 6).
5. **Quiet hours wait** (stage 5).
6. **Fixed snooze choices:** 10 minutes, 1 hour, and tomorrow at 09:00 in the
   workspace planning zone. `reminder.snooze` itself takes any future instant,
   so MCP clients and a later preference can offer other values.
