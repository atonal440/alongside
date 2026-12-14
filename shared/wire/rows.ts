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

export const DUTY_STATUSES = ['active', 'paused', 'ended'] as const;
export const DUTY_CATCH_UP = ['next', 'all'] as const;

// The caps above bind new writes (commands, REST, forms). Reading a stored row accepts
// larger text written before a cap tightened so snapshots never break sync.
export const ROW_TEXT_READ_MAX = 1_000_000;

function rowTitleSchema<const Max extends number>(max: Max) {
  return v.pipe(
    v.string(),
    v.check(value => value.trim().length > 0, 'Expected a non-empty string.'),
    v.check(value => value.trim().length <= max, `Expected at most ${max} characters.`),
    v.transform(value => value as NonEmptyString<Max>),
  );
}

export const taskRowEntries = {
  id: TaskIdSchema,
  title: rowTitleSchema(TASK_TITLE_MAX),
  notes: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  status: TaskStatusSchema,
  due_date: v.nullable(DueDateTimeSchema),
  due_all_day: v.nullable(v.boolean()),
  recurrence: v.nullable(v.string()),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
  defer_until: v.nullable(IsoDateTimeSchema),
  defer_kind: DeferKindSchema,
  task_type: TaskTypeSchema,
  project_id: v.nullable(ProjectIdSchema),
  kickoff_note: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  session_log: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  focused_until: v.nullable(IsoDateTimeSchema),
  duty_id: v.nullable(DutyIdSchema),
  occurrence_at: v.nullable(IsoDateTimeMinuteSchema),
  available_from: v.optional(v.nullable(TemporalPointTextSchema), null),
  deadline: v.optional(v.nullable(TemporalPointTextSchema), null),
  parent_id: v.optional(v.nullable(TaskIdSchema), null),
  position: v.optional(v.nullable(v.pipe(v.number(), v.finite())), null),
};

export const TaskRowSchema = v.pipe(
  v.object(taskRowEntries),
  v.transform((row): Task => ({ ...row })),
);

export const projectRowEntries = {
  id: ProjectIdSchema,
  title: rowTitleSchema(PROJECT_TITLE_MAX),
  notes: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  kickoff_note: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  status: ProjectStatusSchema,
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
};

export const ProjectRowSchema = v.pipe(
  v.object(projectRowEntries),
  v.transform((row): Project => ({ ...row })),
);

export const taskLinkRowEntries = {
  from_task_id: TaskIdSchema,
  to_task_id: TaskIdSchema,
  link_type: LinkTypeSchema,
};

export const TaskLinkRowSchema = v.pipe(
  v.object(taskLinkRowEntries),
  v.transform((row): TaskLink => ({ ...row })),
);

/** A duty (recurring series). The calendar columns (rrule, dtstart, timezone) never change after creation. */
export const DutyRowSchema = v.strictObject({
  id: DutyIdSchema, title: taskRowEntries.title,
  notes: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)), kickoff_note: v.nullable(boundedStringSchema(ROW_TEXT_READ_MAX)),
  task_type: TaskTypeSchema, project_id: v.nullable(ProjectIdSchema), rrule: SeriesRruleSchema,
  dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema),
  status: v.picklist(DUTY_STATUSES), catch_up: v.picklist(DUTY_CATCH_UP),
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
}), v.check(row => row.task_id !== null || (row.title !== null && row.trigger_json.startsWith('{"kind":"at",')),
  'A reminder without a task needs a title and a fixed time.'),
v.check(row => (row.snoozed_until === null) === (row.snoozed_fire_at === null), 'A snooze names both its time and the firing it delays.'));
export type ParsedReminderRow = InferOutput<typeof ReminderRowSchema>;
export type ParsedTaskRow = InferOutput<typeof TaskRowSchema>;
export type ParsedProjectRow = InferOutput<typeof ProjectRowSchema>;
export type ParsedTaskLinkRow = InferOutput<typeof TaskLinkRowSchema>;

// Compile-time proof that parsed output shapes are assignable to canonical row types.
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
