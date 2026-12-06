# PWA duties screen

Status: proposed plan (2026-12-06). Nothing here is implemented yet. Owns the
roadmap-checklist item "Duties PWA surface" under Slice 6.

## Why now

Since #102 the PWA refuses task recurrence and has no Recurrence field, so the
PWA cannot start, see, pause or end anything that repeats. Android has had this
since #91 (Routines list and `SeriesSheet`). The worker side is complete:
`duty.create`, `duty.content.set`, `duty.status.set`, `find`/`get_context` for
duties, and duty rows in the sync snapshot and feed
([`docs/worker/duties.md`](../worker/duties.md)). This is client work only; no
worker, schema or protocol change is planned.

## What already exists in the PWA

- Duty rows already arrive and are stored: the sync snapshot and delta carry
  `entity: 'duty'` images, and `pwa/src/sync/canonical.ts` keeps every entity.
- They are dropped at the view: `overlayPendingOps` (`pwa/src/sync/overlay.ts`)
  builds tasks, links and projects only.
- Tasks carry `duty_id` and `occurrence_at`, but nothing displays them.
- No duty intents exist in `pwa/src/sync/intent.ts`.

## Scope

1. **Data.** Add `duties` to `OverlayView`, the reducer state and the hooks.
   Selectors: live series (not ended), soonest `next_occurrence_at` first,
   paused last (same order as Android `liveSeries`); ended series on request.
2. **Intents.** `duty.create`, `duty.content` and `duty.status`, mirroring
   Android `Intent.CreateDuty` / `SetDutyContent` / `SetDutyStatus`. Each maps
   in `buildEnvelope` to its command with expected revisions, replays
   optimistically in the overlay (a created duty shows at once with the
   `next_occurrence_at` computed client-side, or "pending" until the server
   answers), and gets retained-op review text in `RetainedOps`.
3. **Repeating view.** A third primary view next to Today and All, with a
   keyboard shortcut. Each row: title, rule label ("Every weekday", "Monthly on
   the 3rd"), next occurrence or "Paused", project. Opening a row shows the
   template editor: title, notes, kind (action/plan), catch-up ("Only the
   latest" / "Every one"), Pause/Resume, End with a confirm step. Copy explains
   that edits reach future occurrences only and that the schedule is fixed.
4. **Create.** A "Repeats" control in the add/edit form. Choosing a repeat
   turns the submit into `duty.create` instead of `task.create`, exactly as
   Android does: rule presets (daily, weekdays, weekly on chosen days, monthly
   on this date, yearly), an optional time, and a start date. Without a time the
   series is all-day (no zone, `dtstart` at 12:00Z); with a time it uses the
   browser's `Intl` zone, skipping a spring-forward gap the way
   `dutySchedule` in `app/.../domain/Schedule.kt` does.
5. **Badges.** Tasks with `duty_id` show a small "Repeats" chip that opens the
   series. Detail view shows the occurrence date.
6. **Tests.** Unit tests for the rule-label and next-occurrence helpers, the
   envelope mapping and overlay replay, and refusal retention; one e2e flow
   (create series, see it listed, pause, resume, end).

Out of scope: occurrence skip/override and template versions (rest of Slice 6),
reminders ([reminders plan](reminders.md)), natural-language "every ..." in
quick-add (comes with the shared parser, [`shared-quickadd-parser.md`](shared-quickadd-parser.md)).

## Rules this follows

- No legacy paths: never `task.legacy-schedule.set` or task `recurrence`.
- Unopinionated: no default series, no suggested routines; the view is a plain
  list the user fills.
- The rule label and next-occurrence helpers are small pure functions. They
  duplicate Android's for now; if the Kotlin Multiplatform module grows past the
  parser, they are good candidates to move there.

## Open questions for Vee

1. **Name.** "Repeating", "Routines" (Android's tab name) or "Series"? Same word
   on both apps is the default.
2. **Custom rules.** Presets only, or also a raw RRULE text box for anything the
   presets can't say (e.g. "every 2nd Tuesday")? The worker validates either.
3. **Make an existing task repeat.** Should a task's edit form offer "Repeats"?
   Today the only path would be a new series starting at the next occurrence,
   with the existing task left as a one-off (no command attaches an existing
   task as the first occurrence; `duty.adopt_task` is internal to legacy
   adoption). Options: offer it with that behavior, add a worker command later,
   or leave it out.
4. **Changing a schedule.** The schedule is fixed per series. Offer a "Change
   schedule" action that ends this series and starts a new one with the same
   template (two commands, clearly labelled), or make the user do it by hand?

## Size

One PR, medium: about a day of client work plus tests. No migration, no worker
deploy, no protocol bump.
