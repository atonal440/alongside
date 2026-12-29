# pwa/src/components/views/RoutinesView.tsx

The Routines view: the PWA's screen for duties, the repeating series the worker turns into a task each time an
occurrence comes due ([duties](../../../worker/duties.md)). Same word as the Android Routines tab.

## Layout

- **List.** Live routines, soonest next occurrence first, paused ones after (`liveRoutines`). Each row shows the rule in
  words (`ruleLabel`), "Next …" or a Paused chip, and the project. Ended routines are behind "Show ended".
- **Editor.** Opens beside the list (below it on narrow screens) for the selected routine (`AppState.selectedRoutineId`)
  or for "New routine". Fields: what repeats (title), notes, kind (action/plan), "if some get missed" (catch-up
  `next`/`all`), and for a new routine the project and the [schedule picker](#schedule-picker).
- **Steps** (`components/routines/RoutineSteps.tsx`). What every occurrence starts with: a name and a day each (days
  before, on the day, days after, no date), in order, plus *Show it early by*. A line says when the task will show up and
  when it is due. Notes and estimates a step already has are kept. See [sets](../../../worker/duties.md#sets).
- **From a task.** *Make this repeat* in a task's details opens the new-routine form filled in from it
  (`AppState.routineDraft`, `domain/routineSteps.ts`), its steps counted from its due date. The task stays as it is, so the
  start is the first occurrence after its day, in step with the rule, until another is picked.
- **Next one** (`components/routines/NextOccurrence.tsx`), for a running or paused routine that no archived project stops:
  when it is, *Skip this one*, *Skip until…* (a date, with the occurrence it leads to named on the button), *Do it early*
  (running routines only: makes the task now, with its usual due date) and, after a skip, *Undo* until that date passes.
- **Actions.** Save changes (template only; future occurrences), Pause/Resume, Change schedule, End routine (asks
  first; final). An ended routine is read-only.

## Schedule picker

`components/routines/SchedulePicker.tsx`. Presets (every day, every weekday, weekly on chosen days, monthly, yearly,
each with an interval where it makes sense) or an Advanced box for a raw RRULE. Start date and an optional time:
without a time the series is all-day (`timezone` null, `dtstart` at 12:00Z, the documented all-day convention), with
one it repeats at that clock time in the browser's zone, starting the next day if spring-forward skips the time. It
previews the next three occurrences with the shared series engine (`@shared/parse/recurrence`), so an unsupported or
empty rule is caught before anything is queued; the worker still validates. When tasks are already made for today or later, a changed
schedule starts after them, and picking an earlier start says that some days will have two.

## Writes

All writes are queued commands (`context/actions.ts`): `createRoutineAction` (`duty.create`), `updateRoutineAction`
(`duty.content.set`, keeping the server's kickoff note and project), `setRoutineStatusAction` (`duty.status.set`),
`setRoutineNextAction` (`duty.next.set`) and `startRoutineEarlyAction` (`duty.occurrence.start`).
`changeRoutineScheduleAction` queues an end and then a create with the same template; the create names the old routine
in `replaces`, so if the end is refused the create is retained with it instead of leaving two routines running. The
overlay replays them (`sync/overlay.ts`), computing a new routine's next occurrence with the same engine.

When a routine's task has other steps than the routine, its details offer *Use these steps from now on*
(`components/task/UseSteps.tsx`, `setRoutineStepsAction`), counted from the occurrence's date. Only later ones get them.
It waits until the server has made the task, since the routine's own steps are not there before that.

Tasks made by a routine show "Routine" in their meta line, and the detail view has a chip that opens the routine.
There, *Skip this one* (`components/task/SkipOccurrence.tsx`, `skipOccurrenceAction`) lets go of an open task after asking:
it deletes the task with its steps. When some steps are done it also offers *Finish as it is*, which deletes the steps still
open and completes the task. Either way the routine carries on, and that occurrence is not made again.
