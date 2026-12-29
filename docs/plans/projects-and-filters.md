# Projects, subprojects and saved filters

Status: built 2026-12-22, and kept as the record of the choices. How it works now is in
[projects.md](../shared/projects.md) and [task-query.md](../shared/task-query.md). It narrows the organization parts of
[power-user-todo.md](power-user-todo.md) (§4 and §8) and the saved-query item of slice 7; where they
differ, this document wins.

## Direction (Vee, 2026-12-22)

- Projects must be more useful **as an organizational view**. They do not hold their own notes.
- Subprojects and saved filters: yes.
- Routines as linked sets of tasks that recur together: the idea stands, but it has not been used yet.
  It stays on the roadmap and is not part of this plan. See [Recurring sets](#recurring-sets).
- Task links are rarely used. They stay as they are: nothing here extends, promotes or removes them.

## Where things stand

| | Worker and MCP | PWA | Android |
| --- | --- | --- | --- |
| Create, rename, archive a project | yes | no | no |
| See projects | flat list | names and ready counts in the menu, archived ones included | grid with counts, archived ones only counted |
| Subprojects | no | no | no |
| Move a task to another project | only if it has no steps | no | same limit as the worker |
| Add, order or detach a step | yes | shows steps only | shows steps only |
| Deadline, start date, time of day, action/plan on a task | yes | shows some, edits only the due day | edits all |
| Filter tasks | `find` arguments | one project, text | show, when, project, kind, text; forgotten on restart |
| Project notes and kickoff note | stored | not shown | not shown |

Three gaps are in the worker, not only in the apps:

- A task with steps cannot change project (`planTaskProjectCommand` refuses it).
- Archiving a project changes a label and nothing else. Its tasks stay in every list and in the `ready`
  preset, although §4 says they should not.
- `project.content.set` requires `notes` and `kickoffNote`, so a rename must resend both.

## Design

### Subprojects

`projects` gains `parent_id` (another project, or null) and `position`, the same shape tasks already use.

1. One parent, no loops, at most **5 levels**. `shared/hierarchy.ts` is generalized to check both trees, in
   commands, import and restore.
2. **A task belongs to exactly one project.** "In a project" in every view and filter means that project
   and everything under it, unless a filter says otherwise.
3. `project.create` takes an optional `parent` and `position`; `project.parent.set` moves or reorders.
   Moving a project moves its subtree without touching any task.
4. **Archiving** hides the project, its subprojects and their open tasks from default lists and from
   `ready`. It is computed from the nearest archived ancestor, not copied onto rows, so reopening
   restores exactly what was there. The rule lives in `shared/readiness.ts` with cases in
   `shared/readiness-parity-cases.json`. `find` returns such tasks only when asked for that project.
   A hidden project cannot be the target of a new or moved task, routine or subproject: the worker refuses
   with a message that says to reopen it, and the pickers leave it out.
5. A routine in an archived tree creates nothing while it is hidden. This too is computed from the ancestor,
   in the scheduler and its alarm, so the routine's own status never changes. It therefore holds however the
   routine got there, and also for projects archived before this ships. After reopening, the routine's
   catch-up setting decides what the next run creates, as it does after a pause. Both Routines screens and
   `find` on duties say "stopped by an archived project" instead of showing a next date.
6. Reminders on hidden tasks still ring, and a hidden task still blocks the tasks waiting on it: archiving
   does not finish work. The archive dialog counts both, and a blocked task names its hidden blocker.
7. Deleting a project that has subprojects is refused, like deleting a task with steps. Otherwise its tasks
   are kept, with no project, as today. Its routines are detached the same way; today they block the
   deletion, even ended ones. Deleting a **hidden** project (archived itself or under an archived one) makes
   its open tasks visible again, so the dialog says how many will reappear, and its active routines are
   paused in the same change so they do not restart unasked.

### Moving a task that has steps

`task.project.set` on a top-level task carries its whole step tree in one atomic change. A step on its own
still cannot leave its parent's project. The one-write-per-command limit that ruled this out in slice 3b
came from D1's statement cap; the Durable Object has no such cap, and `project.delete` already returns
derived task changes.

The queued intent records the step ids it expects to move, as `task.complete` records its successor, so
both sync engines can show the move offline and predict revisions for later edits. Android can already queue
a project move for a task with steps, so both engines and their shared case change in the same PR as the
worker.

Three commands in this round change more than the row they name: this one, deleting a project (tasks and
routines) and deleting a tag (tasks and routines). For each, `validDiffIdentity` and the batch check in
`batchCommands.ts` must accept the extra changes, or the client reads a successful reply as broken, and the
queued intent must record the extra ids. The command sends those ids with the revisions the client expects,
and the worker refuses it as a conflict if they differ, so an edit queued behind it cannot match a changed
row by accident. For assistants the worker fills them in, as it does other revisions. A command from an app without the list is
refused when there are extra rows, so an older Android build keeps today's refusal. Retrying any of the three
rebuilds the list from the current workspace. Each of these gets a shared case. These extra changes keep each task's `updated_at`, which project
deletion does not do today: both apps read it as the time a task was finished, so a bulk change would
otherwise make old finished tasks look like today's. The check must still accept project deletions in the old
form, because stored receipts are validated again when a command is replayed.

### Adding steps from the apps

`task.create` takes an optional `parent` and `position`, and then takes its project from the parent. One
command means a refused or half-sent create can never leave a stray top-level task behind. Reordering and
detaching use the existing `task.parent.set`, which both apps' queues need to learn.

### Project text goes away

*Superseded on 2026-12-22: Vee asked that project notes can never be added or read anywhere. Commands now
refuse them, and rows and exports no longer carry them. See
[Projects have no notes](../shared/projects.md#projects-have-no-notes). Dropping the columns is still Vee's
decision.*

- The apps never show or offer project notes or a kickoff note, and MCP stops advertising them.
  `project.create` and `project.content.set` treat both as optional: leaving one out means none on create, and
  keeps what is stored on edit. This needs a schema of their own, since the task schemas share today's.
- Rows, exports and restores keep the two columns for now, so nothing is lost and older exports still load.
- Dropping the columns is a later migration that deletes text, so **Vee decides and merges it**. Before
  that, list the stored text for Vee and offer to move anything worth keeping into a task.

A project shows computed facts instead: open, overdue and undated counts, its next date, its last activity
and its routines.

### The organizational view

**PWA**

- The menu's Projects section becomes a collapsible tree with open counts, a "New project" action, and
  archived projects behind a toggle.
- Choosing a project narrows any layout, as today, but over its whole subtree. A header shows the path,
  the subprojects as chips, the facts above, and rename, add subproject, move, archive and delete.
- **Group by: date or project.** By project, Outline shows a section per project in tree order, and
  Columns shows one column per project; dragging a card there changes its project. Inside a project the
  sections are its subprojects, with its own tasks first. This is the main answer to "more useful as an
  organizational view". Timeline is always by time.
- Grouped by project, a step appears only under its parent, even when it has its own date. If the parent is
  finished or filtered out, the step gets its own row, which cannot be dragged. Steps of steps are drawn nested
  under theirs, at any depth. Grouped by date, steps are
  listed as they are today.
- Capturing a task inside a project files it there.
- The grouping is a pure function in `domain/board.ts`; layouts only draw it.

**Android**

- The Projects tab becomes the same tree with the same facts, replacing the grid. Its cards already have
  the look; nested rows sit inside the parent's card.
- Opening a project shows its tasks grouped by subproject, with the same project actions.
- Project pickers show the path and indent, and include "New project".

**MCP**

- `find` on tasks and duties takes `include_subprojects`, default true, beside `project_id`. No
  subprojects exist yet, so no current answer changes.
- `find` on projects returns `parent_id` and `position`, and filters by `parent_id`. `get_context` on a
  project adds its path, its subprojects and the facts above.

### Missing PWA task fields

The task editor gains project, deadline, start date, time of day and action/plan. They map to
`task.project.set`, `task.dates.set`, `task.due.set` and `task.type.set`, which exist. `task.dates.set`
needs a queue intent, already present on Android. Typing "every Monday" in the capture box creates a
routine through `duty.create`, with a preview line and a way to keep it as a plain task.

### Saved filters

A saved filter is a name plus a question, and shows up as a view in both apps. It holds no tasks.

```ts
interface SavedFilter { id: `f_${string}`; title: string; position: number | null; query: TaskQuery }

interface TaskQuery {              // stored as versioned JSON, parsed strictly
  version: 1;
  show?: ('ready' | 'focused' | 'due_soon' | 'waiting' | 'deferred' | 'someday' | 'done')[];  // default: every open task
  when?: ('overdue' | 'today' | 'week' | 'later' | 'none' | 'has_deadline')[];
  projects?: { ids: (ProjectId | null)[]; includeSubprojects: boolean; exclude?: boolean };  // null: no project
  kinds?: ('action' | 'plan' | 'routine' | 'has_steps')[];
  tags?: { any?: TagId[]; all?: TagId[]; none?: TagId[] };
  priority?: Priority[];
  maxEstimateMinutes?: number;     // tasks with no estimate do not match
  text?: string;                   // title, notes and project path
  sort?: 'date' | 'priority' | 'created' | 'updated' | 'title';
  group?: 'date' | 'project';
}
```

1. Different fields are combined with **and**, values inside a field with **or**. This is what Android's
   filter sheet already does. Nested and/or groups wait until someone needs one; `version` leaves room.
   It is deliberately simpler than the general query trees §8 describes.
2. Dates are always relative ("this week"), so a filter does not go stale. The apps use the device's time
   zone and the worker uses the workspace's. If the workspace has none, `find` refuses a filter that uses dates and
   asks for one, as `add_task` does.
3. **Steps** match like any other task, so the set of matches is the same everywhere and `find` returns all
   of them. How a matching step is drawn is up to the view: under its parent when that is enough, or on its
   own row with the parent's name when it has its own date, deferral or focus, or its parent is not listed.
   Grouping by project follows its own rule, above.
   The PWA does this today; Android, which lists only top-level tasks, gains it.
4. `text` searches the title, notes and project path. The PWA gains notes and loses nothing; Android and
   `find` gain the project path. Android and the PWA disagree on several terms today, so the shared cases fix one
   meaning for each:
   - **overdue:** the due day, the due time or the deadline has passed.
   - **due soon:** the earlier of due date and deadline is within 3 calendar days, overdue included. Deferred and
     someday tasks are left out.
   - **today:** that same date is today, even when its time has passed; such a task is overdue as well.
   - **this week:** that same date is today or one of the 6 days after it.
   - **later:** that same date is after this week.
   - **waiting:** an unfinished task blocks it.
   - **deferred:** put off until later, or its start date has not come.

   A step uses only its own due date and deadline for these, so one parent's deadline does not fill a list
   with its steps. Start dates and blockers are inherited, as `shared/readiness.ts` already does.
5. A filter that names a deleted project or tag keeps the reference, matches nothing for it, and says so.
   Quietly dropping the condition would make the list wider than what was saved. If the filter **excludes**
   the deleted project or tag, matching nothing would widen it too, so the filter shows no tasks and asks to
   be edited. A hidden project behaves the same in every client: its tasks match only if the filter names that
   project or one inside the hidden tree. The delete dialogs name the filters that use the project or tag.
6. A client that meets a newer `version` lists the filter by name and asks for an update. It never guesses.
   For this to work, the sync, change-diff and export schemas check only that `query_json` is a JSON object
   with a `version`. Only the evaluator parses the rest, because one row that fails its schema stops all syncing.
7. **One meaning everywhere.** `shared/taskQuery.ts` evaluates a query for the worker and the PWA. Android
   ports it, and both run `shared/task-query-cases.json`, as with the parser and the sync engine.

In the apps, the current filter gets a "Save as view" action. Saved filters sit above projects in the PWA
menu and in Android's chip row, and can be renamed, updated, reordered and deleted. Existing filters
(project, text, Android's sheet) become unsaved `TaskQuery` values, so there is one filter system, not two.

MCP gets `filter.set` and `filter.delete`, `find` with `entity: 'filter'`, and `find` on tasks accepts either
`filter_id` or an inline `query`. Because assistants can write filters, "make me a view of quick calls I can
do this week" works without a filter builder.

## Fitting with tags, priority and estimates

Tags, priority and estimates are the other half of this round and need the same tables, so the two share
**one foundation PR**, with one migration and one client protocol bump:

| Where | Column or table | For |
| --- | --- | --- |
| `projects` | `parent_id`, `position` | subprojects |
| `saved_filters` | `id`, `title`, `position`, `query_json`, timestamps | saved filters |
| `tasks` | `priority`, `estimate_minutes`, `tag_ids` | tags, priority and estimates |
| `duties` | `priority`, `estimate_minutes`, `tag_ids` | so each occurrence starts with them |
| `tags` | `id`, `title`, `position`, timestamps | tags |
| `entity_versions`, `sync_feed` | allow `tag` and `filter` | sync |

- SQLite cannot widen a `CHECK` in place, so the last row rebuilds those tables the way migration 002 did.
  Doing it once is the reason to share the migration. The sync triggers for tasks, projects and duties must be
  recreated with row JSON that includes the new columns, and tags and filters need their own. The existing
  row JSON strings are frozen for old migrations, so the new ones are separate; reusing them would sync the
  new columns as empty. It copies existing rows, so **Vee merges it**. All new
  columns are nullable or have a default, and nothing is dropped. The row schemas read a missing new field as
  empty, because old rows stay in the feed, receipts, audit entries, exports and each app's stored copy.
- `tag_ids` is a JSON list on the task, a change from the `task_tags` table in §8. Tagging is then an
  ordinary guarded task edit. The queue holds "add tag" and "remove tag", and the full list is built from the
  current row when it is sent, so retrying a refused edit cannot erase a tag added on another device.
  Deleting a tag removes it from its tasks and routines in the same change.
- The three ideas stay distinct: a **project** is where a task lives (exactly one), a **tag** is what it is
  like (any number, across projects), and a **filter** is a question over both. Projects have no tags,
  priority or estimate of their own. A project may show its remaining estimate: the sum over open tasks without
  open steps, plus how many of those have no estimate. A parent's own estimate is not added to its steps'.
- In capture, `#` is reserved for projects and `@` for tags. Both land with the tags work, in the shared
  parser and its cases.
- Old PWA builds cannot parse the new sync entities, so the read protocol floor rises with the migration,
  as it did for reminders. One bump is enough only if PR 1 also teaches the parsers everything later PRs will
  send: the `tag` and `filter` rows, their change diffs (the feed's audit rows carry them) and the new command
  names.
- Old Android builds skip entity kinds they do not know but still move their sync position past them. Any build
  that starts keeping a new kind must fetch a full snapshot, so the app stores which kinds its copy holds and
  compares on start; tags and filters can then arrive in different builds. It keeps showing and editing the stored copy
  until that snapshot arrives, so updating while offline loses nothing.

## Build order

| PR | Contents | Merge |
| --- | --- | --- |
| 1. Foundation | Migration, row and change-diff schemas, command names, export/import/restore, protocol bump. No visible change | Vee |
| 2. Projects in the worker | `project.parent.set`, `project.create` with a parent, title-only edits, detaching routines on delete, steps in `task.create`, `find` and `get_context` | automatic |
| 3. Both sync engines | Queue support in the PWA and Android for creating, renaming, moving, archiving and deleting projects, and for adding, ordering and detaching steps; creating a task inside a project from the PWA in one command; holding back work that depends on a refused project; moving a task with its steps, in the worker too; shared cases for all of it | automatic |
| 4. Archive rule | Hidden tasks and stopped routines, in the worker and both apps at once, with a simple archived list in each app to open and reopen projects | automatic |
| 5. PWA projects | Tree, project header, group by project, create and edit, add and order steps | automatic |
| 6. PWA task fields | Project, deadline, start date, time, kind; routines from capture | automatic |
| 7. Android projects | Tree, grouped project view, create and edit, add and order steps | automatic |
| 8. Saved filters, shared and worker | `taskQuery.ts`, its cases on both platforms, commands, `find` | automatic |
| 9. Saved filters in both apps | Queue support, save, edit, reorder; existing filters move onto `TaskQuery` | automatic |

- PR 1 comes first for both halves. After it, tags, priority and estimates run beside PRs 2 to 7.
- PRs 8 and 9 come last because the query reads tags, priority and estimates.
- Shared test cases run on both platforms, so a PR that adds one changes both. That is why PRs 3 and 4 are not
  split by app, and why the archive rule ships with a way to find what it hides.
- Worker PRs deploy before the app PRs that use them.
- "Automatic" means the holiday-push terms: clean code review and green checks.
- PRs 3 to 6 touch the menu, the task details and the PWA queue, which the reminders work and the bug hunt
  are changing now. Start them after those merge.

## Done when

- In either app, offline: create a project, add a subproject, move a task with three steps into it, add a
  fourth step, and see the same tree on the other device after sync.
- Grouping by project shows every visible open task exactly once, in tree order, with "No project" last.
- Archiving a parent hides its subtree's tasks from Today and from `ready` and stops its routines; reopening
  brings back the same tasks and running routines.
- An export with subprojects and filters restores to an identical workspace, and an export made before this
  work still restores.
- A saved filter matches the same tasks in the PWA, on Android and through `find` for the same clock and zone.
- No screen or MCP description offers project notes, and no stored note was changed or deleted.

## Recurring sets

> Built since, as steps on the routine: [sets](../worker/duties.md#sets). They hang off the occurrence's one task, so the
> unique index stayed as it is. What follows is how things stood before.

Checked against the code on 2026-12-22. A routine (duty) makes **one** task per occurrence, copying its title,
notes, kind and project. It cannot carry steps, links, reminders or relative dates, so a set of tasks that
recur together is not possible today. Missing:

1. A template on the duty: a small tree of steps, then dependencies between them.
2. Creating the whole set in one transaction, with an identity per template item. The unique index on
   `(duty_id, occurrence_at)` allows only one task per occurrence, so it has to include that item.
3. Rules for editing a template while an occurrence is open (§7 already says: future occurrences only).

The smallest useful version is a routine with steps, such as a weekly clean with five parts. It needs no
links, so it does not depend on linking becoming a habit. It sits with the other recurrence gaps at the end of
the roadmap; using single-task routines first will show whether sets are wanted sooner.

## Left out

Project colors and icons, sections inside a project, project templates, sharing, a task in several projects,
nested filter logic, and merging two projects (moving the tasks and archiving one covers it).
