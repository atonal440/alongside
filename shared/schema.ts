// Canonical row types inferred directly from the Valibot row schemas in shared/wire/rows.ts.
// Runtime SQLite DDL lives in worker/src/workspace/migrations/index.ts.

export type {
  ParsedProjectRow as Project,
  ParsedDutyRow as Duty,
  ParsedTaskRow as Task,
  ParsedTaskLinkRow as TaskLink,
  ParsedActionLogRow as ActionLog,
  ParsedReminderRow as Reminder,
  ParsedTagRow as Tag,
  ParsedFilterRow as SavedFilter,
} from './wire/rows';
