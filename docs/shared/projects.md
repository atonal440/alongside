# shared/projects.ts

Pure functions over project rows and the tasks in them, for the worker and the PWA. The rules for a valid tree (depth, loops) are in `shared/hierarchy.ts`.

- **`compareSiblings(a, b)`**: display order. Positioned projects first, ascending; the rest oldest first. Saved filters use it too.
- **`subtreeIds(rows, id)`** (in `shared/hierarchy.ts`, for tasks too): IDs of the row and everything under it. "In a project" means in this set, in every view and filter that does not say otherwise.
- **`projectPath(projects, id)`**: the rows from the top level down to the project.
- **`ownDates(task, clock)`**: the days a task's own due date and deadline fall on, and whether one has passed.
- **`projectFacts(tasks, clock)`**: open, done, overdue and undated counts, the next date and the last activity. The caller picks the tasks (usually the subtree's) and supplies `dayOf`, the calendar day an instant falls on for its reader. A task is overdue when its due day, due time or deadline has passed. Inherited deadlines do not count. A step of an open task is never counted as undated.

Stored loops and missing parents end a walk instead of throwing.

## Projects have no notes

A project is a name and a place in the tree. Commands refuse `notes` and `kickoffNote` on one.

Projects used to hold both. The `projects` table still has the `notes` and `kickoff_note` columns, and old sync feed rows, audit entries, receipts and export files can still carry the text. Nothing reads it back:

- `PROJECTS_TABLE` leaves the two columns out, so no query selects or writes them.
- `ProjectRowSchema` drops unknown fields, so the feed, results, conflicts and each app's stored copy lose them on reading.
- `SyncAuditRowSchema` takes them out of `changes_json`, for history, sync and exports.
- `strictProjectRowSchema` lets an older export or receipt load and drops them. A restore therefore clears the two columns.

Editing a project leaves the columns as they are. Dropping them would delete the text for good, so that waits for the owner's decision.
