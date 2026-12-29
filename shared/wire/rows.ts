import * as v from 'valibot';
import type { InferOutput } from 'valibot';
import { REMINDER_MAX_EXPIRY_MINUTES, REMINDER_PAST_DUE, REMINDER_STATUSES, ReminderTriggerTextSchema } from '../reminders';
import type { Brand } from '../brand';
import { dutyTemplateEntries } from '../dutyTemplate';
import { err, type Result } from '../result';
import { TemporalPointTextSchema } from '../temporal';
import {
  ActionNameSchema,
  boundedStringSchema,
  DeferKindSchema,
  DueDateTimeSchema,
  DutyIdSchema,
  FilterIdSchema,
  ReminderIdSchema,
  MinuteInstantSchema,
  SeriesRruleSchema,
  TimezoneSchema,
  IsoDateTimeMinuteSchema,
  IsoDateTimeSchema,
  LinkTypeSchema,
  parseSchema,
  PrioritySchema,
  ProjectIdSchema,
  ProjectStatusSchema,
  TagIdSchema,
  TaskIdSchema,
  TaskStatusSchema,
  TaskTypeSchema,
  type NonEmptyString,
  type ProjectId,
  type StoredText,
  type TagId,
  type TaskId,
  type ValidationError,
} from '../parse';

export const TASK_TITLE_MAX = 200;
export const TASK_NOTES_MAX = 10_000;
export const TASK_KICKOFF_MAX = 2_000;
export const TASK_SESSION_LOG_MAX = 10_000;
export const PROJECT_TITLE_MAX = 200;

export const TAG_TITLE_MAX = 50;
export const FILTER_TITLE_MAX = 200;
export const TASK_TAGS_MAX = 20;
export const ESTIMATE_MINUTES_MAX = 60_000;

export const DUTY_STATUSES = ['active', 'paused', 'ended'] as const;
export const DUTY_CATCH_UP = ['next', 'all'] as const;

// The caps above bind new writes (commands, REST, forms). Reading a stored row accepts
// larger text written before a cap tightened so snapshots never break sync.
export const ROW_TEXT_READ_MAX = 1_000_000;

export const RowTaskIdSchema = v.pipe(TaskIdSchema, v.transform((value): TaskId => value));
export const RowProjectIdSchema = v.pipe(ProjectIdSchema, v.transform((value): ProjectId => value));

export const RowTextSchema = v.pipe(
  boundedStringSchema(ROW_TEXT_READ_MAX),
  v.transform((value): StoredText => value),
);

export function rowTitleSchema<const Max extends number>(max: Max) {
  return v.pipe(
    v.string(),
    v.check(value => value.trim().length > 0, 'Expected a non-empty string.'),
    v.check(value => value.trim().length <= max, `Expected at most ${max} characters.`),
    v.transform(value => value as NonEmptyString<Max>),
  );
}

/** Sorts siblings in a tree or list; null sorts by the view's own rule. */
export const RowPositionSchema = v.nullable(v.pipe(v.number(), v.finite()));

export type TagIdsText = Brand<string, 'TagIdsText'>;

/** The single stored spelling of a tag list: no repeats, ascending, so equal lists are equal text. */
export function tagIdsText(ids: Iterable<TagId>): TagIdsText {
  return JSON.stringify([...new Set(ids)].sort()) as TagIdsText;
}

const TagIdsSchema = v.pipe(v.array(TagIdSchema), v.maxLength(TASK_TAGS_MAX));

export function parseTagIdsText(text: string): Result<TagId[], ValidationError[]> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch {
    return err([{ path: [], code: 'invalid_json', message: 'Expected a JSON array of tag ids.' }]);
  }
  return parseSchema(TagIdsSchema, raw);
}

/** A stored tag list: JSON text that is already in the `tagIdsText` spelling. Output stays text. */
export const TagIdsTextSchema = v.pipe(
  v.string(),
  v.check(text => {
    const parsed = parseTagIdsText(text);
    return parsed.ok && tagIdsText(parsed.value) === text;
  }, `Expected canonical JSON of at most ${TASK_TAGS_MAX} tag ids.`),
  v.transform(value => value as TagIdsText),
);

/** What the planning fields of a new task or duty hold until someone sets them. */
export const EMPTY_PLANNING_FIELDS = { priority: 'none', estimate_minutes: null, tag_ids: tagIdsText([]) } as const;

/**
 * Fields tasks and duties share. Rows written before these columns existed stay in the sync feed, receipts,
 * the audit log, exports and each app's stored copy, so a missing field reads as empty.
 */
const planningEntries = {
  priority: v.optional(PrioritySchema, EMPTY_PLANNING_FIELDS.priority),
  estimate_minutes: v.optional(v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(ESTIMATE_MINUTES_MAX))), EMPTY_PLANNING_FIELDS.estimate_minutes),
  tag_ids: v.optional(TagIdsTextSchema, EMPTY_PLANNING_FIELDS.tag_ids),
};

export const taskRowEntries = {
  id: RowTaskIdSchema,
  title: rowTitleSchema(TASK_TITLE_MAX),
  notes: v.nullable(RowTextSchema),
  status: TaskStatusSchema,
  due_date: v.nullable(DueDateTimeSchema),
  due_all_day: v.nullable(v.boolean()),
  recurrence: v.nullable(v.string()),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
  defer_until: v.nullable(IsoDateTimeSchema),
  defer_kind: DeferKindSchema,
  task_type: TaskTypeSchema,
  project_id: v.nullable(RowProjectIdSchema),
  kickoff_note: v.nullable(RowTextSchema),
  session_log: v.nullable(RowTextSchema),
  focused_until: v.nullable(IsoDateTimeSchema),
  duty_id: v.nullable(DutyIdSchema),
  occurrence_at: v.nullable(IsoDateTimeMinuteSchema),
  available_from: v.optional(v.nullable(TemporalPointTextSchema), null),
  deadline: v.optional(v.nullable(TemporalPointTextSchema), null),
  parent_id: v.optional(v.nullable(RowTaskIdSchema), null),
  position: v.optional(RowPositionSchema, null),
  ...planningEntries,
};

export const TaskRowSchema = v.object(taskRowEntries);

export const projectRowEntries = {
  id: RowProjectIdSchema,
  title: rowTitleSchema(PROJECT_TITLE_MAX),
  status: ProjectStatusSchema,
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
  // Absent in rows written before subprojects existed.
  parent_id: v.optional(v.nullable(RowProjectIdSchema), null),
  position: v.optional(RowPositionSchema, null),
};

/** Unknown fields are dropped, which is also what keeps retired project notes in old rows from being read. */
export const ProjectRowSchema = v.object(projectRowEntries);

/**
 * Projects used to hold text of their own. Rows written then are still in receipts, the audit log and older
 * exports. Reading one accepts these fields, whatever they hold, and drops them.
 */
const RETIRED_PROJECT_FIELDS = ['notes', 'kickoff_note'] as const;

function withoutRetiredFields<T extends object>(row: T): Omit<T, (typeof RETIRED_PROJECT_FIELDS)[number]> {
  const kept = { ...row } as Record<string, unknown>;
  for (const field of RETIRED_PROJECT_FIELDS) delete kept[field];
  return kept as Omit<T, (typeof RETIRED_PROJECT_FIELDS)[number]>;
}

/** A project row that refuses unknown fields, apart from the retired ones, which it drops. */
export function strictProjectRowSchema<const Extra extends v.ObjectEntries>(extra: Extra) {
  return v.pipe(
    v.strictObject({ ...projectRowEntries, ...extra, notes: v.optional(v.unknown()), kickoff_note: v.optional(v.unknown()) }),
    v.transform(withoutRetiredFields),
  );
}

/** The text of a recorded change list, without retired project fields. Any other text comes back untouched. */
export function withoutProjectNotes(changesJson: string): string {
  let found = false;
  const changes = JSON.parse(changesJson) as { entity: string; before: { row?: object } | null; after: { row?: object } | null }[];
  for (const change of changes) {
    if (change.entity !== 'project') continue;
    for (const side of [change.before, change.after]) {
      if (!side?.row || !RETIRED_PROJECT_FIELDS.some(field => field in side.row!)) continue;
      side.row = withoutRetiredFields(side.row);
      found = true;
    }
  }
  return found ? JSON.stringify(changes) : changesJson;
}

export const taskLinkRowEntries = {
  from_task_id: RowTaskIdSchema,
  to_task_id: RowTaskIdSchema,
  link_type: LinkTypeSchema,
};

export const TaskLinkRowSchema = v.object(taskLinkRowEntries);

/** A duty (recurring series). The calendar columns (rrule, dtstart, timezone) never change after creation. */
export const DutyRowSchema = v.strictObject({
  id: DutyIdSchema, title: taskRowEntries.title,
  notes: v.nullable(RowTextSchema), kickoff_note: v.nullable(RowTextSchema),
  task_type: TaskTypeSchema, project_id: v.nullable(RowProjectIdSchema), rrule: SeriesRruleSchema,
  dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema),
  status: v.picklist(DUTY_STATUSES), catch_up: v.picklist(DUTY_CATCH_UP),
  last_spawned_at: v.nullable(MinuteInstantSchema), next_occurrence_at: v.nullable(MinuteInstantSchema),
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
  ...planningEntries,
  ...dutyTemplateEntries,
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
  notes: v.nullable(RowTextSchema), task_id: v.nullable(RowTaskIdSchema),
  trigger_json: ReminderTriggerTextSchema, status: v.picklist(REMINDER_STATUSES), past_due: v.picklist(REMINDER_PAST_DUE),
  expires_after_minutes: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(REMINDER_MAX_EXPIRY_MINUTES)),
  snoozed_until: v.nullable(MinuteInstantSchema), snoozed_fire_at: v.nullable(MinuteInstantSchema),
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
}), v.check(row => row.task_id !== null || (row.title !== null && row.trigger_json.startsWith('{"kind":"at",')),
  'A reminder without a task needs a title and a fixed time.'),
v.check(row => (row.snoozed_until === null) === (row.snoozed_fire_at === null), 'A snooze names both its time and the firing it delays.'));
export type ParsedReminderRow = InferOutput<typeof ReminderRowSchema>;

export const TagRowSchema = v.strictObject({
  id: TagIdSchema, title: rowTitleSchema(TAG_TITLE_MAX), position: RowPositionSchema,
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
});
export type ParsedTagRow = InferOutput<typeof TagRowSchema>;

/**
 * A saved filter. `query_json` is checked only for being an object with a `version`: a client that does not
 * know that version must still be able to sync and list the filter, so parsing the query is left to whoever
 * evaluates it.
 */
export const FilterRowSchema = v.strictObject({
  id: FilterIdSchema, title: rowTitleSchema(FILTER_TITLE_MAX), position: RowPositionSchema,
  query_json: v.pipe(boundedStringSchema(ROW_TEXT_READ_MAX), v.check(text => {
    try { return v.safeParse(v.object({ version: v.pipe(v.number(), v.safeInteger(), v.minValue(1)) }), JSON.parse(text)).success; } catch { return false; }
  }, 'Expected a JSON object with a version.')),
  created_at: IsoDateTimeSchema, updated_at: IsoDateTimeSchema,
});
export type ParsedFilterRow = InferOutput<typeof FilterRowSchema>;
export type ParsedTaskRow = InferOutput<typeof TaskRowSchema>;
export type ParsedProjectRow = InferOutput<typeof ProjectRowSchema>;
export type ParsedTaskLinkRow = InferOutput<typeof TaskLinkRowSchema>;

const positiveId = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
export const ActionLogRowSchema = v.strictObject({
  id: positiveId,
  tool_name: ActionNameSchema,
  task_id: v.nullable(RowTaskIdSchema),
  duty_id: v.nullable(DutyIdSchema),
  title: boundedStringSchema(500),
  detail: v.nullable(boundedStringSchema(2_000)),
  created_at: IsoDateTimeSchema,
});
export type ParsedActionLogRow = InferOutput<typeof ActionLogRowSchema>;

export function parseTaskRow(input: unknown): Result<ParsedTaskRow, ValidationError[]> {
  return parseSchema(TaskRowSchema, input);
}

export function parseProjectRow(input: unknown): Result<ParsedProjectRow, ValidationError[]> {
  return parseSchema(ProjectRowSchema, input);
}

export function parseTaskLinkRow(input: unknown): Result<ParsedTaskLinkRow, ValidationError[]> {
  return parseSchema(TaskLinkRowSchema, input);
}
