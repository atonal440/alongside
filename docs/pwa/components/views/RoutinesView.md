# pwa/src/components/views/RoutinesView.tsx

The Routines view (`g o`): the PWA's screen for duties, the repeating series the worker turns into a task each time an
occurrence comes due ([duties](../../../worker/duties.md)). Same word as the Android Routines tab. Plan and decisions:
[`docs/plans/pwa-duties-screen.md`](../../../plans/pwa-duties-screen.md).

## Layout

- **List.** Live routines, soonest next occurrence first, paused ones after (`liveRoutines`). Each row shows the rule in
  words (`ruleLabel`), "Next …" or a Paused chip, and the project. Ended routines are behind "Show ended".
- **Editor.** Opens beside the list (below it on narrow screens) for the selected routine (`AppState.selectedRoutineId`)
  or for "New routine". Fields: what repeats (title), notes, kind (action/plan), "if some get missed" (catch-up
  `next`/`all`), and for a new routine the project and the [schedule picker](#schedule-picker).
- **Actions.** Save changes (template only; future occurrences), Pause/Resume, Change schedule, End routine (asks
  first; final). An ended routine is read-only.

## Schedule picker

`components/routines/SchedulePicker.tsx`. Presets (every day, every weekday, weekly on chosen days, monthly, yearly,
each with an interval where it makes sense) or an Advanced box for a raw RRULE. Start date and an optional time:
without a time the series is all-day (`timezone` null, `dtstart` at 12:00Z, the documented all-day convention), with
one it repeats at that clock time in the browser's zone, starting the next day if spring-forward skips the time. It
previews the next three occurrences with the shared series engine (`@shared/parse/recurrence`), so an unsupported or
empty rule is caught before anything is queued; the worker still validates.

## Writes

All writes are queued commands (`context/actions.ts`): `createRoutineAction` (`duty.create`), `updateRoutineAction`
(`duty.content.set`, keeping the server's kickoff note and project), `setRoutineStatusAction` (`duty.status.set`).
`changeRoutineScheduleAction` queues an end and then a create with the same template; the create names the old routine
in `replaces`, so if the end is refused the create is retained with it instead of leaving two routines running. The
overlay replays them (`sync/overlay.ts`), computing a new routine's next occurrence with the same engine.

Tasks made by a routine show "Routine" in their meta line, and the detail view has a chip that opens the routine.
