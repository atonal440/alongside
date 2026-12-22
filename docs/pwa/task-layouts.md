---
tags: [pwa, design]
---

# Task layouts

The tasks screen shows the same open tasks in one of three layouts. It replaced the one-big-card Today view and the separate All Tasks view, which showed too little at a time.

- **Outline** (`OutlineLayout.tsx`): one line per task, grouped by when it is due. From 1000px wide, details stay in a pane beside it.
- **Columns** (`ColumnsLayout.tsx`): Today, This week, Later and No date. Dragging a card changes when it is due.
- **Timeline** (`TimelineLayout.tsx`): one day by the hour, with untimed and undated tasks in a list beside it. It also shows when reminders ring and, dashed, the tasks routines will make.

The top bar (`layout/TopBar.tsx`) is always there and holds task capture and the menu button. The menu (`layout/MenuDrawer.tsx`) switches layouts, goes to Routines, Tags and Settings, narrows to a project and logs out. The chosen layout is remembered per device in `localStorage` (`domain/layout.ts`).

## How it fits together

```text
state.tasks + links ── buildBoard() ──> BoardItem[] ──> OutlineLayout | ColumnsLayout | TimelineLayout
                       domain/board.ts                  (all draw TaskRow or a timeline event)
```

`domain/board.ts` is pure. It decides which bucket a task is in (overdue, today, week, later, undated, deferred, someday), the reading order, which steps are listed, and what a move to another day writes. Layouts only arrange `BoardItem`s, so a new layout is one component plus an entry in `TASK_LAYOUTS` and `LAYOUTS`.

`TasksView.tsx` owns what the layouts share: the filter, the keyboard cursor, the details and the defer dialog. `useTaskActions.ts` builds the one set of actions that every row and the details use.

## Rules worth knowing

- **A task's day** is its due day, or its hard deadline's day when it has no due date. `BoardItem.day` holds it. Working it out needs a time zone lookup, so `buildBoard` does it once per task and nothing should redo it per comparison.
- **Steps sit under their parent.** A step is also listed by itself when it has its own date, deferral or focus, when its parent is finished (then under Deferred), or when a search matches it.
- **Moving a card** keeps its time of day and ends a deferral. Dropping on Someday or Deferred defers it instead and leaves the date alone. `moveRefusal` explains moves that could not take effect, such as a task whose `available_from` is still ahead.
- **Clearing a date** must also clear `due_all_day`. The server refuses the command otherwise.
- **The keyboard cursor** walks the rows as drawn (`data-task-id` in page order), so `j` and `k` need no per-layout code. While details are open, they move with the cursor.
- **Back** undoes one visible step. Switching layout is not a step, and moving between open details reuses one history entry (`hooks/useHistory.ts`).

- **The timeline shows more than tasks** (`domain/timeline.ts`). Reminders and coming routine occurrences are worked out on the device with the worker's own code (`resolveReminder`, the series engine), not stored. Occurrences are listed from the routine's `next_occurrence_at` on, so none doubles a task already made. A routine that repeats hourly, by the minute, or more than about five times a day shows only its next one, or it would bury the day.
- **The keyboard cursor skips** reminders and coming occurrences: the task keys have nothing to act on there.
- **Filters** (`FilterMenu.tsx`, `domain/planning.ts`) narrow every layout by priority, estimate and tags, on top of the project and the text. Different conditions must all hold; any value in one will do. A task without an estimate never counts as short. While a filter or search is on, matching steps are listed by themselves. The text box also finds `@tag`.
- **A timed task is as tall as its estimate**, and at least half an hour.

## Not covered

- Dragging needs a mouse. On touch, change dates from Defer or Edit.
- A reminder shows as the time it rings next, not every time it rang.
