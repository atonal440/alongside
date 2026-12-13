import * as v from 'valibot';
import type { InferOutput } from 'valibot';
import type { Duty, Project, Reminder, Task, TaskLink } from '../types';
import { REMINDER_MAX_EXPIRY_MINUTES, REMINDER_PAST_DUE, REMINDER_STATUSES, ReminderTriggerTextSchema } from '../reminders';
import type { Result } from '../result';
import { TemporalPointTextSchema } from '../temporal';
import {
  boundedStringSchema,
  DeferKindSchema,
  DueDateTimeSchema,
  DutyIdSchema,
  ReminderIdSchema,
  MinuteInstantSchema,
  SeriesRruleSchema,
  TimezoneSchema,
  IsoDateTimeMinuteSchema,
  IsoDateTimeSchema,
  LinkTypeSchema,
  parseSchema,
  ProjectIdSchema,
  ProjectStatusSchema,
  RruleSchema,
  TaskIdSchema,
  TaskStatusSchema,
  TaskTypeSchema,
  type NonEmptyString,
  type ValidationError,
} from '../parse';

export const TASK_TITLE_MAX = 200;
export const TASK_NOTES_MAX = 10_000;
export const TASK_KICKOFF_MAX = 2_000;
export const TASK_SESSION_LOG_MAX = 10_000;
export const PROJECT_TITLE_MAX = 200;
export const PROJECT_NOTES_MAX = 10_000;
export const PROJECT_KICKOFF_MAX = 2_000;

// The caps above bind new writes (commands, REST, forms). Reading a stored row must accept what
// is already there: rows written before a cap existed or tightened (production had 7.8k-10k
// character kickoff notes against the 2,000 cap) would otherwise make the worker's own snapshot
// fail validation and break sync for every client. This is only a sanity ceiling, well inside
// D1's 2 MB row limit.
export const ROW_TEXT_READ_MAX = 1_000_000;

// Validates non-empty bounded text without trimming; the title in a stored row
// is already clean — trimming would silently corrupt a round-trip.
function rowTitleSchema<const Max extends number>(max: Max) {
  return v.pipe(
    v.string(),
    v.check(value => value.trim().length > 0, 'Expected a non-empty string.'),
    v.check(value => value.trim().length <= max, `Expected at most ${max} characters.`),
    v.transform(value => value as NonEmptyString<Max>),
  );
}

// Canonical task row entries — current wire shape only (no legacy snoozed_until).
// The worker's import pipeline spreads these and overlays optional legacy fields.
//
// duty_id is a plain nullable string for now — the branded DutyId parser lands
// in Stage 3 (`docs/plans/duties/stage-3-duty-domain-and-ops.md`), which should
// tighten this to `v.nullable(DutyIdSchema)`. No duty ever sets it in Stage 1.
function makeTaskRowEntries(text: { notes: number; kickoff: number; sessionLog: number }) {
  return {
    id: TaskIdSchema,
    title: rowTitleSchema(TASK_TITLE_MAX),
    notes: v.nullable(boundedStringSchema(text.notes)),
    status: TaskStatusSchema,
    due_date: v.nullable(DueDateTimeSchema),
    // Null on legacy rows (predates this column); treated as all-day (true)
    // wherever read — see shared/schema.ts's due_all_day comment.
    due_all_day: v.nullable(v.boolean()),
    recurrence: v.nullable(RruleSchema),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
    defer_until: v.nullable(IsoDateTimeSchema),
    defer_kind: DeferKindSchema,
    task_type: TaskTypeSchema,
    project_id: v.nullable(ProjectIdSchema),
    kickoff_note: v.nullable(boundedStringSchema(text.kickoff)),
    session_log: v.nullable(boundedStringSchema(text.sessionLog)),
    focused_until: v.nullable(IsoDateTimeSchema),
    duty_id: v.nullable(v.string()),
    occurrence_at: v.nullable(IsoDateTimeMinuteSchema),
    // Absent in images written before date roles existed; read as unset.
    available_from: v.optional(v.nullable(TemporalPointTextSchema), null),
    deadline: v.optional(v.nullable(TemporalPointTextSchema), null),
    // Hierarchy; absent in images written before it existed.
    parent_id: v.optional(v.nullable(TaskIdSchema), null),
    position: v.optional(v.nullable(v.pipe(v.number(), v.finite())), null),
  };
}

/** Reads accept text already stored; see ROW_TEXT_READ_MAX. */
export const taskRowEntries = makeTaskRowEntries({ notes: ROW_TEXT_READ_MAX, kickoff: ROW_TEXT_READ_MAX, sessionLog: ROW_TEXT_READ_MAX });
/** Rows arriving as new writes (the v1 import) keep the write caps. */
export const taskRowWriteEntries = makeTaskRowEntries({ notes: TASK_NOTES_MAX, kickoff: TASK_KICKOFF_MAX, sessionLog: TASK_SESSION_LOG_MAX });

export const TaskRowSchema = v.pipe(
  v.object(taskRowEntries),
  v.transform((row): Task => ({ ...row })),
);

function makeProjectRowEntries(text: { notes: number; kickoff: number }) {
  return {
    id: ProjectIdSchema,
    title: rowTitleSchema(PROJECT_TITLE_MAX),
    notes: v.nullable(boundedStringSchema(text.notes)),
    kickoff_note: v.nullable(boundedStringSchema(text.kickoff)),
    status: ProjectStatusSchema,
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  };
}
export const projectRowEntries = makeProjectRowEntries({ notes: ROW_TEXT_READ_MAX, kickoff: ROW_TEXT_READ_MAX });
export const projectRowWriteEntries = makeProjectRowEntries({ notes: PROJECT_NOTES_MAX, kickoff: PROJECT_KICKOFF_MAX });

export const ProjectRowSchema = v.pipe(
  v.object(projectRowEntries),
  v.transform((row): Project => ({ ...row })),
);

/** A project row arriving as a new write (the v1 import). */
export const ProjectRowWriteSchema = v.pipe(
  v.object(projectRowWriteEntries),
  v.transform((row): Project => ({ ...row })),
);

export const TaskLinkRowSchema = v.pipe(
  v.object({
    from_task_id: TaskIdSchema,
    to_task_id: TaskIdSchema,
    link_type: LinkTypeSchema,
  }),
  v.transform((row): TaskLink => ({ ...row })),
);

/** A duty (recurring series). The calendar columns (rrule, dtstart, timezone) never change after creation. */
export const DutyRowSchema = v.strictObject({
  id: DutyIdSchema, title: taskRowEntries.title,
  notes: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)), kickoff_note: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  task_type: TaskTypeSchema, project_id: v.nullable(ProjectIdSchema), rrule: SeriesRruleSchema,
  dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema),
  status: v.picklist(['active', 'paused', 'ended']), catch_up: v.picklist(['next', 'all']),
  last_spawned_at: v.nullable(MinuteInstantSchema), next_occurrence_at: v.nullable(MinuteInstantSchema),
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
});
export type ParsedDutyRow = InferOutput<typeof DutyRowSchema>;
export const REMINDER_TITLE_MAX = 200;
export const REMINDER_NOTES_MAX = 2_000;
/**
 * A reminder. A null title shows the task's title. task_id may name a task that no longer
 * exists (the reminder then waits as task_missing), so sync does not treat it as a live reference.
 */
export const ReminderRowSchema = v.pipe(v.strictObject({
  id: ReminderIdSchema, title: v.nullable(rowTitleSchema(REMINDER_TITLE_MAX)),
  notes: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)), task_id: v.nullable(TaskIdSchema),
  trigger_json: ReminderTriggerTextSchema, status: v.picklist(REMINDER_STATUSES), past_due: v.picklist(REMINDER_PAST_DUE),
  expires_after_minutes: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(REMINDER_MAX_EXPIRY_MINUTES)),
  snoozed_until: v.nullable(MinuteInstantSchema), snoozed_fire_at: v.nullable(MinuteInstantSchema),
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
}), v.check(row => row.task_id !== null || (row.title !== null && JSON.parse(row.trigger_json).kind === 'at'),
  'A reminder without a task needs a title and a fixed time.'),
v.check(row => (row.snoozed_until === null) === (row.snoozed_fire_at === null), 'A snooze names both its time and the firing it delays.'));
export type ParsedReminderRow = InferOutput<typeof ReminderRowSchema>;
export type ParsedTaskRow = InferOutput<typeof TaskRowSchema>;
export type ParsedProjectRow = InferOutput<typeof ProjectRowSchema>;
export type ParsedTaskLinkRow = InferOutput<typeof TaskLinkRowSchema>;

// Compile-time proof that parsed output shapes are assignable to the canonical
// Drizzle row types. If assignability breaks, fix the schema — not the row type.
type Expect<T extends true> = T;
export type AssertTaskRowAssignable = Expect<ParsedTaskRow extends Task ? true : false>;
export type AssertProjectRowAssignable = Expect<ParsedProjectRow extends Project ? true : false>;
export type AssertDutyRowAssignable = Expect<ParsedDutyRow extends Duty ? true : false>;
export type AssertReminderRowAssignable = Expect<ParsedReminderRow extends Reminder ? true : false>;
export type AssertTaskLinkRowAssignable = Expect<ParsedTaskLinkRow extends TaskLink ? true : false>;

export function parseTaskRow(input: unknown): Result<ParsedTaskRow, ValidationError[]> {
  return parseSchema(TaskRowSchema, input);
}

export function parseProjectRow(input: unknown): Result<ParsedProjectRow, ValidationError[]> {
  return parseSchema(ProjectRowSchema, input);
}

export function parseTaskLinkRow(input: unknown): Result<ParsedTaskLinkRow, ValidationError[]> {
  return parseSchema(TaskLinkRowSchema, input);
}
