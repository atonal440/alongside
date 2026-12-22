# shared/projects.ts

Pure functions over project rows and the tasks in them, for the worker and the PWA. The rules for a valid tree (depth, loops) are in `shared/hierarchy.ts`.

- **`compareSiblings(a, b)`**: display order. Positioned projects first, ascending; the rest oldest first.
- **`subtreeIds(rows, id)`** (in `shared/hierarchy.ts`, for tasks too): IDs of the row and everything under it. "In a project" means in this set, in every view and filter that does not say otherwise.
- **`projectPath(projects, id)`**: the rows from the top level down to the project.
- **`projectFacts(tasks, clock)`**: open, done, overdue and undated counts, the next date and the last activity. The caller picks the tasks (usually the subtree's) and supplies `dayOf`, the calendar day an instant falls on for its reader. A task is overdue when its due day, due time or deadline has passed. Inherited deadlines do not count. A step of an open task is never counted as undated.

Stored loops and missing parents end a walk instead of throwing.
