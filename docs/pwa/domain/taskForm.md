# pwa/src/domain/taskForm.ts

Form boundary parser. Called once at submit time in `EditView` and by capture; inside the app, data past this point is assumed valid. The server is the final authority, but should never see junk from the PWA's own forms.

## `parseTaskForm(input: TaskFormInput): Result<TaskUpdatePatch, FieldErrors>`

Turns the editor's raw fields into a typed `TaskUpdatePatch`, or one message for each field that is wrong. All errors are collected before returning.

- **Text**: an empty optional field is `null`. The title is not trimmed, so opening and saving never rewrites stored whitespace.
- **Due date**: a day alone is all-day, anchored at noon UTC; with a time it is that clock time in the browser's zone. `due_all_day` is `null` when there is no due date, because the worker refuses a flag on an undated task.
- **Start date and deadline** (`available_from`, `deadline`): stored as `TemporalPoint` text. A new one is in the browser's zone. One entered in another zone is shown, and moved, in that zone; the editor names it (`foreignZone`).
- **Unchanged dates stay as stored.** The input carries the original values (`existing…`), and a date whose day and time still read the same (`dueFields`, `pointFields`) is returned untouched.
- **A time without a day means nothing.** The editor disables the time then, but keeps it while the day is being retyped, because browsers report a half-typed date as empty. For the same reason `EditView` asks the inputs themselves (`validity.badInput`) before saving, so a half-typed date is an error and not "no date".
- **Start before deadline** is checked with the worker's own rule (`storedDateRoleProblem`), only when one of the two changed.
- **Defer until** needs a day and becomes 09:00 local time.

## `changedTaskFields(patch, opened): TaskUpdatePatch`

Keeps only the parts of a parsed patch that differ from the task the form was opened on. The due date and its all-day flag travel together, and so do the defer fields, because the server takes each group as one change. The start date and deadline are one command too (`task.dates.set`), but each is compared alone: the sync queue fills in the other from the server's copy when it sends.

## `parseQuickAddTitle(raw: string): Result<NonEmptyString<200>, string>`

Validates a quick-add title from the capture box (`quickadd/capture.ts`). Same rules as the `title` field above. Returns an `err(message)` with a single human-readable string on failure (not a field-errors map).

## Three-layer validation contract

```
Capture box / EditView form
   └─ parseTaskForm / parseQuickAddTitle     ← UX layer: errors shown inline
       └─ applyUpdate / applyDefer (domain)  ← guard layer: re-checks invariants
           └─ worker API                     ← authority layer: final validation
```

The form layer provides user-facing errors. The domain layer re-guards against code paths that bypass the form. The server is the canonical authority and should never receive data that the client deliberately generated.

## See Also

- [[taskMutations]] — `TaskUpdatePatch`, `DeferInput`, `applyUpdate`
- [[EditView]] — main consumer of `parseTaskForm`
- `@shared/parse` — branded primitive types (`NonEmptyString`, `IsoDate`, etc.)
