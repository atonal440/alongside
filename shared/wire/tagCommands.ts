import * as v from 'valibot';
import { ClientRefSchema } from './refs';
import { AffectedRowsSchema } from './affected';
import { PrioritySchema, RevisionSchema, TagIdSchema, TaskIdSchema, nonEmptyStringSchema } from '../parse';
import { ESTIMATE_MINUTES_MAX, TAG_TITLE_MAX, TASK_TAGS_MAX } from './rows';

/** Commands for tags, priority and estimates. `commands.ts` adds them to the envelope. */

export const EstimateMinutesSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1, 'An estimate is at least 1 minute.'),
  v.maxValue(ESTIMATE_MINUTES_MAX, `An estimate is at most ${ESTIMATE_MINUTES_MAX} minutes.`));
/** The whole set of tags on a task or routine, in any order. */
export const TagIdsSchema = v.pipe(v.array(TagIdSchema), v.maxLength(TASK_TAGS_MAX, `At most ${TASK_TAGS_MAX} tags.`),
  v.check(ids => new Set(ids).size === ids.length, 'Each tag may be listed once.'));
/** A tag's name is typed after `@`, so it can't start with a mark or span lines. */
export const TagTitleSchema = v.pipe(nonEmptyStringSchema(TAG_TITLE_MAX),
  v.check(title => !/^[@#]/.test(title), 'A tag name is written without its leading @.'),
  v.check(title => !/[\r\n\t]/.test(title), 'A tag name is a single line.'));
export const TagValuesSchema = v.strictObject({
  title: TagTitleSchema,
  /** Sort key, ascending; null sorts after positioned tags, by name. */
  position: v.nullable(v.pipe(v.number(), v.finite())),
});

export const TaskPriorityCommandSchema = v.strictObject({
  kind: v.literal('task.priority.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, priority: PrioritySchema,
});
export const TaskEstimateCommandSchema = v.strictObject({
  kind: v.literal('task.estimate.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, estimateMinutes: v.nullable(EstimateMinutesSchema),
});
/** Replaces the task's whole set of tags. Every tag must exist. */
export const TaskTagsCommandSchema = v.strictObject({
  kind: v.literal('task.tags.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, tagIds: TagIdsSchema,
});
export const TagCreateCommandSchema = v.strictObject({
  kind: v.literal('tag.create'), id: TagIdSchema, clientRef: v.optional(ClientRefSchema),
  expectedRevision: v.null(), expectedStructuralRevision: RevisionSchema, values: TagValuesSchema,
});
export const TagContentCommandSchema = v.strictObject({
  kind: v.literal('tag.content.set'), id: TagIdSchema, expectedRevision: RevisionSchema, values: TagValuesSchema,
});
/** Deletes a tag and takes it off every task and routine, which `affected` must list. */
export const TagDeleteCommandSchema = v.strictObject({
  kind: v.literal('tag.delete'), id: TagIdSchema, expectedRevision: RevisionSchema, expectedStructuralRevision: RevisionSchema,
  affected: v.optional(AffectedRowsSchema),
});
export const TAG_COMMAND_SCHEMAS = [TaskPriorityCommandSchema, TaskEstimateCommandSchema, TaskTagsCommandSchema,
  TagCreateCommandSchema, TagContentCommandSchema, TagDeleteCommandSchema] as const;
