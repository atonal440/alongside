# shared/taskQuery.ts

A `TaskQuery` is a question over all tasks: which ones, in what order. A saved filter stores one as JSON in `saved_filters.query_json`, and `find` runs one for an assistant. `app/.../domain/TaskQuery.kt` is the Android port. Both run `shared/task-query-cases.json`, so a change to the rules starts there.

## The query

Every field but `version` is optional. Different fields must all match; within a field, any value does. Lists are never empty and never repeat a value, and unknown fields are refused.

| Field | Values |
| --- | --- |
| `version` | `1` |
| `show` | `ready`, `focused`, `due_soon`, `waiting`, `deferred`, `someday`, `done`. Left out: every unfinished task. |
| `when` | `overdue`, `today`, `week`, `later`, `none`, `has_deadline` |
| `projects` | `{ids, includeSubprojects, exclude?}`. A `null` id stands for tasks with no project. `exclude: true` finds everything outside. |
| `kinds` | `action`, `plan`, `routine` (made by one), `has_steps` |
| `tags` | `{any?, all?, none?}`, at least one of them |
| `priority` | Any of the priorities |
| `maxEstimateMinutes` | Tasks with no estimate do not match |
| `text` | In the title, the notes, the project's path (`Home / Garden`) or a tag written `@tag`, ignoring case |
| `sort` | `date` (default), `priority`, `created`, `updated`, `title` |
| `group` | `date` or `project`: how a view groups the list. It does not change what is found. |

- **Dates are the task's own.** The day that counts is the earlier of its due date and deadline; a parent's deadline does not count. `week` is today and the next six days, and `later` is after that. `due_soon` is due within three days or late, without what is put off or not open yet.
- **Days are relative**, worked out when the query runs, in the reader's time zone. `queryUsesDates` says whether a query depends on that.
- **`focused`** goes by the focus alone: a task put off while it was focused is still found.
- **`waiting`** means an unfinished task blocks it. `deferred` means put off to a day, or its start date has not come.
- **Archived projects** stay hidden unless the query names the hidden project. Then its tasks are judged as if it were open. Finished tasks always show.
- **Steps** are found on their own, like any task.
- **Order** is total and the same everywhere: `queryOrderKey` gives a key that ascends, with text compared by UTF-16 code unit. By date, tasks with a time come first within their day and undated ones come last. A query without a `sort` is by date; the apps list one for nothing but `done` latest change first instead, until a sort is chosen.

## Deleted projects and tags

A query can outlive what it names. `runTaskQuery` returns those IDs in `missing`, and nothing matches them. If the query *leaves out* something deleted, ignoring that would widen it, so it finds nothing and `needsEdit` is true until someone changes it.

## Reading a stored query

Syncing checks only that `query_json` is an object with a version, because one refused row stops all syncing. `readStoredQuery` does the rest where the query is used: it returns the query, or `newer` (saved by a newer app: show its name and ask for an update), or `unreadable`. A new field or value needs a new `TASK_QUERY_VERSION`.

## Saved filters

`filter.set` creates or replaces one (`{id, expectedRevision, values: {title, position, query}}`) and `filter.delete` removes one. Neither touches a task, both stand alone rather than in a batch, and both are in `shared/wire/filterCommands.ts`. Filters are ordered by `position` like sibling projects.
