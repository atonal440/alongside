---
tags: [pwa, design]
---

# Task layouts

The tasks screen shows the same open tasks in one of three layouts. It replaced the one-big-card Today view and the separate All Tasks view, which showed too little at a time.

- **Outline** (`OutlineLayout.tsx`): one line per task, grouped by when it is due or by project. From 1000px wide, details stay in a pane beside it.
- **Columns** (`ColumnsLayout.tsx`): Today, This week, Later and No date, where dragging a card changes when it is due; or one column for each project, where dragging changes its project.
- **Timeline** (`TimelineLayout.tsx`): one day by the hour, with untimed and undated tasks in a list beside it. It also shows when reminders ring and, dashed, the tasks routines will make.

The top bar (`layout/TopBar.tsx`) is always there and holds task capture and the menu button. What is typed while a project is chosen is filed in it, unless it is archived. The menu (`layout/MenuDrawer.tsx`) switches layouts, goes to Routines, Tags and Settings, shows projects as a tree with open counts to narrow the tasks to one and what is under it, lists the saved filters with how many tasks each finds, creates projects, lists archived ones behind a toggle to open or reopen, and logs out. An archived project's unfinished tasks appear only when it is the one chosen. The chosen layout, the grouping and the projects folded shut in the menu are remembered per device in `localStorage` (`domain/layout.ts`).

Text that repeats ("water plants every sunday") creates a routine. While it is typed, a line under the box says which routine and when it first happens, with a button to keep the text as a plain task instead (`readRepeat` in `quickadd/capture.ts`). The routine's title is what the parser leaves, not the model's rewording, so that what is made is what was previewed. Marks (`#project`, `@tag`, `!high`, `~30m`) count for routines too. Text that limits the repeat in words the parser doesn't read ("until November 1", "except weekends") is added as a task, because the routine would ignore the limit.

## How it fits together

```text
state.tasks + links ── buildBoard() ──> BoardItem[] ──> OutlineLayout | ColumnsLayout | TimelineLayout
                       domain/board.ts                  (all draw TaskRow or a timeline event)
```

`domain/board.ts` is pure. It decides which bucket a task is in (overdue, today, week, later, undated, deferred, someday), the reading order, which steps are listed, and what a move to another day writes. Layouts only arrange `BoardItem`s, so a new layout is one component plus an entry in `TASK_LAYOUTS` and `LAYOUTS`.

`TasksView.tsx` owns what the layouts share: the filter, the keyboard cursor, the details and the defer dialog. `useTaskActions.ts` builds the one set of actions that every row and the details use.

## Projects

`projects/ProjectHeader.tsx` sits above the tasks while a project is chosen: its path, subprojects and routines as chips, and facts from `projectFacts`. `projects/ProjectDialog.tsx` creates a project, and renames, moves, reorders, archives or deletes one; before the last two it says what they touch (`affectedBy` in `domain/projects.ts`).

**By project** (the chip in the toolbar, or `p`) groups the outline and the columns with `projectColumns` in `domain/board.ts`:

- At the top level there is a column for each top-level project; inside a project, one for its own tasks and one for each direct subproject. Projects deeper down are sections of their column. The outline draws the same sections as one list and leaves out empty ones.
- Every item appears once. A step stays under its parent even when it has its own date. It gets its own row only when its parent is finished or not listed (as under Today, when only the step is due), and that row can't be dragged, because a step shares its parent's project.
- Deferred and someday tasks come last in their section, with a chip that says so.

The timeline is always by time, and finished tasks are always one list, latest first.

Counts of open tasks, in the menu and the header, count a task with its steps as one.

## Filters

What the list is narrowed to is one `TaskQuery` (`docs/shared/task-query.md`), whether it was typed, chosen in the panel or saved, and `runTaskQuery` decides what matches in every layout. `domain/filters.ts` has the rest: changing a query, telling it in words, and the saved ones.

- **State.** `openFilterId` is the saved filter on show and `filterDraft` what was chosen here: a filter of its own, or changes to the open one. `currentFilter` puts them together. Without a draft the saved one is followed, so an edit from another device shows at once. A filter of its own stays when the project changes; changes to a saved one end when it is left.
- **The project** on show is not part of the draft. `withProject` puts it in when the query runs or is saved.
- **The panel** (`tasks/FilterMenu.tsx`) offers most of a query. What it doesn't (excluded projects, all or none of some tags), which an assistant can save, it keeps, and the header tells.
- **A saved filter lists everything it finds**, without the Open, Today, Deferred and Done tabs, in its own order and grouping. The same goes for any filter that says which status to show. Finished tasks come last. The timeline has no place for what is finished or put off, and says how many it leaves out.
- **`filters/FilterHeader.tsx`** saves or discards changes and says when the filter names something deleted or was made by a newer version. `filters/FilterDialog.tsx` names, renames, moves and deletes. Deleting a project or tag says which saved filters name it.
- **On the timeline**, reminders follow their task, and what a routine will make is matched as the task it will be.

## Rules worth knowing

- **A task's day** is its due day, or its hard deadline's day when it has no due date. `BoardItem.day` holds it. Working it out needs a time zone lookup, so `buildBoard` does it once per task and nothing should redo it per comparison.
- **Steps sit under their parent.** A step is also listed by itself when it has its own date, deferral or focus, when its parent is finished (then under Deferred), or when a search matches it.
- **The order of steps and projects** is their `position`, then age for those without one, so something new is added without a position and lands last. `placeAt` in `domain/order.ts` works out the writes for any other place.
- **Moving a card** between days keeps its time of day and ends a deferral. Dropping on Someday or Deferred defers it instead and leaves the date alone. `moveRefusal` explains moves that could not take effect, such as a task whose `available_from` is still ahead.
- **Clearing a date** must also clear `due_all_day`. The server refuses the command otherwise.
- **The keyboard cursor** walks the rows as drawn (`data-task-id` in page order), so `j` and `k` need no per-layout code. While details are open, they move with the cursor.
- **Back** undoes one visible step. Switching layout is not a step, and moving between open details reuses one history entry (`hooks/useHistory.ts`).

- **The timeline shows more than tasks** (`domain/timeline.ts`). Reminders and coming routine occurrences are worked out on the device with the worker's own code (`resolveReminder`, the series engine), not stored. Occurrences are listed from the routine's `next_occurrence_at` on, so none doubles a task already made. A routine that repeats hourly, by the minute, or more than about five times a day shows only its next one, or it would bury the day.
- **Google Calendar events** (`domain/calendar.ts`) sit on the hours too, cut to the day, or in a line above them when they
  fill it. They are not tasks: they don't count on the day strip, projects and filters don't hide them, and a click opens
  Google Calendar. `hooks/useCalendar.ts` keeps them current, and the last copy shows while offline.
- **The keyboard cursor skips** reminders, events and coming occurrences: the task keys have nothing to act on there.
- **While a filter or search is on**, matching steps are listed by themselves. See Filters.
- **A timed task is as tall as its estimate**, and at least half an hour.

## Not covered

- Dragging needs a mouse. On touch, change dates from Defer or Edit.
- A reminder shows as the time it rings next, not every time it rang.
