# shared/types.ts

Thin re-export layer consumed by both the worker and the PWA via the `@shared/types` path alias. The row types (`Task`, `Project`, `TaskLink`, `ActionLog`, `Duty`, `Reminder`, `Tag`, `SavedFilter`) are re-exported from `shared/schema.ts`, which derives them via Valibot `InferOutput` from the branded row schemas in `shared/wire/rows.ts` (matching the `WorkspaceDO` DDL in `worker/src/workspace/migrations/index.ts`, enforced by `worker/src/workspace/tables.ts` and `db.ts`). This file adds the input shapes below.

## Types

**`Task`** — Re-exported from `shared/schema.ts`. Core task entity; see schema doc for fields.

**`Project`** — Re-exported from `shared/schema.ts`. Project entity grouping related tasks.

**`TaskLink`** — Re-exported from `shared/schema.ts`. Directed dependency edge between two tasks.

**`ActionLog`** — Re-exported from `shared/schema.ts`. A single action log row.

**`Duty`**, **`Reminder`** — Re-exported from `shared/schema.ts`. A routine template and a stored reminder row.

**`TaskCreate`** — Input shape for creating a task. `title` required; `notes`, `due_date`, `recurrence`, `task_type`, `project_id`, `kickoff_note` optional.

**`TaskUpdate`** — Input shape for updating a task. All fields optional. Includes `focused_until`, `defer_until`, and `defer_kind`.

**`ProjectCreate`** — Input shape for creating a project. `title` required; `kickoff_note` and `notes` optional.

**`ProjectUpdate`** — Input shape for updating a project. All fields optional (`title`, `notes`, `kickoff_note`, `status`).
