# Duty materialization (`worker/src/duties.ts`, `domain/duty.ts`, `domain/ops/duty.ts`, `scheduled.ts`)

A duty is a recurring series: `rrule` + `dtstart` + `timezone` define its calendar and never change after creation. Recurrence R1 added the engine that turns a due occurrence into a task; R2 added the commands that create and manage duties and the reads that show them.

## Flow

1. **Gate.** `materializeDueDuties(d1, at)` first runs one indexed read: is any active duty's `next_occurrence_at` at or before `at`? Usually not, and that is the whole cost. Any failure here is caught and reported in the summary so the lazy callers keep working.
2. **Load.** Otherwise it loads up to `DUTIES_PER_RUN` (200) due duties, most overdue first.
3. **Parse.** `dutyFromRow` turns a row into a `DutySeries` and checks it: the rule parses, `until` is not before `dtstart`, the cursor (`last_spawned_at`) is a real occurrence at or after `dtstart`, `next_occurrence_at` is exactly the occurrence after the cursor, and an `ended` duty has no next occurrence. A bad row is logged and skipped; it never blocks other duties and is never marked exhausted by accident.
4. **Plan.** `materializeDutyPlan` is pure. With `catch_up: 'next'` it creates one instance at the newest occurrence at or before now and jumps the cursor there; older open instances are left alone. With `'all'` it creates the backlog oldest first, at most `INSTANCES_PER_DUTY` (50) per run, so the cursor only passes what was created. A series with nothing left becomes `ended`.
5. **Apply.** One atomic plan: instance inserts first, then `duty.update_cursor`. Instance inserts only succeed while the duty is active and the cursor is behind that occurrence, and conflict on `(duty_id, occurrence_at)` as a no-op, so replays, concurrent triggers and stale plans cannot duplicate or regress anything.

An instance copies the duty's title, notes, task type, project, priority, estimate and tags; is due at the occurrence (a timed `due_date`, not all-day); starts with the duty's kickoff note, or the `session_log` of the latest completed instance (the re-entry ramp the legacy spawner carried forward); and carries `duty_id` and `occurrence_at`. Completing an instance never creates the next one: calendar generation is independent of completion.

## Sets

A duty's `steps` (at most 50, each with a title, notes, an estimate and a `dayOffset`) come with every occurrence as subtasks, so a meeting can bring its agenda four days before and its minutes two days after. The rules are in `shared/domain/dutySet.ts`, which the PWA also uses and Android ports (`domain/DutySet.kt`).

- **Notice.** The task is made `max(lead_days, days before the earliest step)` days ahead, so that the first step is not late. That is when the day begins in the duty's zone, or for an all-day duty in the workspace's planning zone (the same clock time that many days earlier when none is set). Without notice it is made on time, as ever.
- **Several at once.** Occurrences still to come whose notice has begun are each made, oldest first and in either `catch_up` mode: only what has passed counts as a backlog. The cursor can therefore be ahead of now.
- **Dates.** A step is all-day and counted from the occurrence's own date in the duty's zone, so a clock change does not move it. `dayOffset: null` has no date. The task is due at the occurrence, or all day on its last step's date when that is later. `occurrence_at` is always the occurrence.
- **Rows.** Only the task carries `duty_id` and `occurrence_at`. Steps have its `parent_id`, a `position` in order, and the duty's project. They go in with `task.insert_step`, which does nothing when the parent was not inserted, so a replay leaves no strays.
- **Edits** reach sets that have not been made yet. Tasks already made keep the steps they have.
- A rule that repeats within a day (`HOURLY`, `MINUTELY`) cannot have notice, and is refused as `invalid_input`.
- **Gate and alarm.** The due gate looks up to 62 days ahead for duties with steps or `lead_days`, and the planner then decides. The alarm is set for when the earliest of them appears.

## Triggers

All three call the same idempotent function; cadence is a latency knob, not a correctness one.

- **Cron.** `scheduled()` (`scheduled.ts`) runs every 15 minutes (`[triggers]` in `wrangler.toml`) and never throws. A rule finer than 15 minutes lags by up to one tick unless a client reads first.
- **Lazy reads.** `find`, `show_tasks`, `GET /api/tasks`, `GET /api/tasks/sync`, the sync snapshot and the first page of a sync delta call `db.materializeDueDuties()` first, so a client never sees a due occurrence missing. `get_context`, single-task reads, writes, delta continuation pages and export do not.
- **Direct.** `DB.materializeDueDuties(at?)` for callers and tests.

## Ops added

`duty.insert`, `duty.replace` and `duty.end_if_active` (the end transition only applies to an active duty, so a stale one is a successful no-op) and the `duty.exists` precheck join the existing `duty.update_cursor` and duty-bound `task.insert` guards in `storage/apply.ts`.

## Commands and reads (R2)

Five standalone commands (`domain/dutyCommands.ts`; they cannot join a batch):

- `duty.create` with `values: { title, notes, kickoffNote, taskType, project, catchUp, schedule: { rrule, dtstart, timezone }, steps?, leadDays? }` and `expectedStructuralRevision`. The first occurrence at or after `dtstart` becomes `next_occurrence_at`; a schedule with no occurrence, an unsupported rule or an unknown zone is `invalid_input`. `dtstart` is the series anchor instant; `timezone` governs rule expansion. Loose intent defaults `timezone` to the workspace planning zone.
- `duty.content.set` edits the template (title, notes, kickoff, type, project, `catchUp`, and `steps` and `leadDays`, which are kept when left out). It affects future instances only; generated tasks and the schedule are untouched. To change the schedule, end the duty and create a new one.
- `duty.status.set` moves between `active` and `paused`, or to `ended` (clears the next occurrence). `ended` is final and a same-status change is `invalid_transition`. Resuming does not backfill: the cursor and next occurrence are unchanged, so the catch-up mode decides what the next run creates.
- `duty.next.set` with `notBefore` makes the next occurrence the first one at or after that instant, and puts the cursor on the occurrence before it. An instant just after `next_occurrence_at` skips one; a later one skips until then; the instant of a skipped occurrence takes the skip back. It works on active and paused duties, and writes nothing but those two columns, so there is no list of skipped dates. It is `invalid_transition` when the series has nothing from then on (end it instead), when nothing would change, when the occurrence or a later one already has a task (going back to before it would make that one again), and when going back would land on one that has passed, which the next run would make at once.
- `duty.occurrence.start` makes the next occurrence's task now, with its steps and usual due date, and moves the series on, ending it after the last one. `occurrenceAt` must be the current `next_occurrence_at`, so a series that has moved on is refused rather than starting the wrong one; `taskId` is a new ID from the caller. The duty must be active and its project not hidden by archiving. Loose intent fills in both.
- To skip an occurrence that already has a task, delete the task (steps first). The cursor is past it, so it does not come back, unless the series is moved back to before it.
- **Archived projects.** A duty in a project hidden by archiving makes nothing: the run and the alarm both skip it. Its own status and cursor do not change, so reopening the project resumes it as after a pause. Deleting a hidden project pauses its active duties in the same command, because without a project nothing would hold them back.

`find({ entity: 'duty', filter: { status, project_id } })` omits ended duties unless asked and sorts by `created`. `get_context({ entity: 'duty', id })` returns the duty, its project and its 20 most recent instances. `describe_commands({ family: 'duty' })` lists the schemas. Migration 017 lets the legacy command feed carry duty rows; the client protocol is 6 because duty changes now reach the sync feed as action names.

## Adopting legacy recurring tasks (R3)

Completion-driven recurrence (`tasks.recurrence`) has one spawner per record: a pending task with a recurrence and no `duty_id` is on the legacy path (completing it creates the successor); once it has a duty it is on the calendar path and its recurrence is cleared. `adoptLegacyRecurrence` (`duties.ts`, called first by `materializeDueDuties`, so by the cron and every lazy read) moves records from the first to the second. It is idempotent and examines up to 250 tasks per run in id-ordered pages (so unadoptable tasks cannot crowd out adoptable ones; a partial index, migration 018, keeps the check cheap), each as its own atomic `duty.adopt_task` plan (the duty insert and the task update test the same predicate in one batch, so a task that changed after planning produces nothing).

- **Mapping.** The duty copies title, notes, kickoff note, type and project; `rrule` is the legacy rule; `dtstart` is the task's due date (the legacy noon-UTC convention); `timezone` is null; `catch_up` is `next`; id is `d_` plus the task id suffix. Instances of any duty with no timezone anchored at 12:00Z are all-day (the legacy date-only convention, and the way to ask for an all-day series through `duty.create`).
- **On calendar.** When the due date is an occurrence of the rule, the task becomes the duty's current occurrence (`duty_id`, `occurrence_at`) and the cursor sits there.
- **Off calendar.** Otherwise the task stays a one-off (recurrence cleared, no duty) and the series starts at the first occurrence after it, where the legacy successor would have landed.
- **Not adopted.** Tasks with no due date, a timed due date, a rule the series parser rejects, or `COUNT` (its origin is lost) stay on the legacy completion path and are logged each run. Done tasks are ignored.
- **Behavior change to expect.** Legacy rules advanced from the previous due date when a task was completed. Calendar generation is independent of completion: an overdue adopted task stays open while the engine creates the newest due occurrence alongside it, and completing a task creates no successor.

`add_task` and `update_task` refuse a `recurrence` argument (invalid_input, pointing at `duty.create`). `task.legacy-schedule.set` can still write a recurrence on old records and the next run adopts the task, but nothing in the apps or verbs uses it. New series use `duty.create`.

## Not here yet

The `series_occurrences` ledger (moving one occurrence, exceptions, template versions). Skipping does not need it. See `docs/plans/power-user-todo.md` section 7.
