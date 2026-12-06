# PWA duties screen

Status: built (2026-12-06). See [`docs/pwa/components/views/RoutinesView.md`](../pwa/components/views/RoutinesView.md). Nothing here is implemented yet. Owns the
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
3. **Routines view.** A primary view next to Today and All, with the
   `g o` shortcut. Each row: title, rule label ("Every weekday", "Monthly on
   the 3rd"), next occurrence or "Paused", project. Opening a row shows the
   template editor: title, notes, kind (action/plan), catch-up ("Only the
   latest" / "Every one"), Pause/Resume, End with a confirm step. Copy explains
   that edits reach future occurrences only and that the schedule is fixed.
4. **Create.** (Built as a "New routine" form in the Routines view: the PWA's add
   bar is a single title field, so the full form lives with the list.) A "Repeats" control in the add form. Choosing a repeat
   turns the submit into `duty.create` instead of `task.create`, exactly as
   Android does: rule presets (daily, weekdays, weekly on chosen days, monthly
   on this date, yearly), an optional time, and a start date. Without a time the
   series is all-day (no zone, `dtstart` at 12:00Z, the convention
   [`docs/worker/duties.md`](../worker/duties.md) documents for an all-day
   series through `duty.create`, and what Android sends); with a time it uses the
   browser's `Intl` zone, skipping a spring-forward gap the way
   `dutySchedule` in `app/.../domain/Schedule.kt` does. An "Advanced" field
   takes a raw RRULE instead of a preset (decision 2). The edit form for an
   existing task gets no Repeats control (decision 3).
5. **Change schedule.** See decision 4 below.
6. **Badges.** Tasks with `duty_id` show a small "Repeats" chip that opens the
   series. Detail view shows the occurrence date.
7. **Tests.** Unit tests for the rule-label and next-occurrence helpers, the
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

## Decisions (Vee, 2026-12-06)

1. **Name: "Routines"**, the same word as the Android tab, in the nav, the
   view title and the shortcut help (`g o`, since `g r` is Review).
2. **Presets plus a raw rule box.** The presets cover the common cases; an
   "Advanced" field accepts an RRULE string for anything else (e.g. every 2nd
   Tuesday). The client only checks it is non-empty; the worker's series parser
   is the validator, and its `invalid_input` message is shown inline.
3. **No "make this task repeat" for now.** The task edit form does not get a
   Repeats control; only the add form does. Revisit if a worker command to
   attach an existing task as the first occurrence is added.
4. **"Change schedule" action, clearly labelled.** In the series editor it
   opens the schedule picker prefilled from the current rule and, on confirm,
   sends `duty.status.set` (`ended`) and `duty.create` with the same template
   and the new schedule as two queued commands. Copy says the old series ends
   and a new one starts, and tasks already made stay. If the create is refused,
   the end still stands and the retained-op review says so.

## Size

One PR, medium: about a day of client work plus tests. No migration, no worker
deploy, no protocol bump.
