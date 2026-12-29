import { DutyLeadDaysSchema, DutyStepsSchema } from '../dutyTemplate';
import * as v from 'valibot';
import { PREFERENCE_KEYS, DutyIdSchema, FilterIdSchema, ReminderIdSchema, TagIdSchema, SeriesRruleSchema, TimezoneSchema, CommandIdSchema, EventInstantSchema, MinuteInstantSchema, DueDateTimeSchema, RevisionSchema, ProjectIdSchema, TaskIdSchema, TaskTypeSchema, LinkTypeSchema, PrioritySchema, boundedStringSchema, nonEmptyStringSchema, parseSchema } from '../parse';
import { TemporalPointSchema } from '../temporal';
import { AffectedRowsSchema } from './affected';
import { FILTER_COMMAND_SCHEMAS } from './filterCommands';
import { PlanningSettingsSchema } from './planning';
import { ClientRefSchema } from './refs';
import { EstimateMinutesSchema, TagIdsSchema, TAG_COMMAND_SCHEMAS } from './tagCommands';
import {
  DUTY_CATCH_UP, DUTY_STATUSES, DutyRowSchema, FilterRowSchema, ProjectRowSchema,
  REMINDER_NOTES_MAX, REMINDER_TITLE_MAX, ReminderRowSchema,
  TASK_KICKOFF_MAX, TASK_NOTES_MAX, TASK_SESSION_LOG_MAX, TASK_TITLE_MAX,
  TagRowSchema, TaskRowSchema, tagIdsText, TaskLinkRowSchema,
} from './rows';
import { REMINDER_DEFAULT_EXPIRY_MINUTES, REMINDER_MAX_EXPIRY_MINUTES, REMINDER_PAST_DUE, ReminderTriggerSchema } from '../reminders';
import { tagIdsOf } from '../tags';

export { ClientRefSchema };
export const MAX_BATCH_COMMANDS = 100;
export const PlanningValuesSchema = v.pipe(v.strictObject({
  timezone: PlanningSettingsSchema.entries.timezone,
  workingHours: PlanningSettingsSchema.entries.workingHours,
  bufferMinutes: PlanningSettingsSchema.entries.bufferMinutes,
}), v.forward(v.check(value => {
  const hours = [...value.workingHours].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start));
  return hours.every((hour, index) => index === 0 || hour.weekday !== hours[index - 1]!.weekday || hour.start >= hours[index - 1]!.end);
}, 'Working-hour intervals on the same weekday must not overlap.'), ['workingHours']));
export type PlanningValues = v.InferOutput<typeof PlanningValuesSchema>;
const textEntries = {
  title: nonEmptyStringSchema(TASK_TITLE_MAX), notes: v.nullable(boundedStringSchema(TASK_NOTES_MAX)), kickoffNote: v.nullable(boundedStringSchema(TASK_KICKOFF_MAX)),
};
const ProjectPinSchema = v.strictObject({ id: ProjectIdSchema, expectedRevision: RevisionSchema });
const TaskPinSchema = v.strictObject({ id: TaskIdSchema, expectedRevision: RevisionSchema });
/** Sort key among siblings, ascending; null sorts last. */
const PositionSchema = v.nullable(v.pipe(v.number(), v.finite()));
/** A project is a name and a place in the tree. It has no text of its own, so notes are refused like any unknown field. */
export const ProjectContentValuesSchema = v.strictObject({ title: textEntries.title });
export const ProjectCreateValuesSchema = v.strictObject({
  title: textEntries.title, parent: v.optional(v.nullable(ProjectPinSchema)), position: v.optional(PositionSchema),
});
/** What a task and a routine's template share. */
const taskTemplateEntries = { ...textEntries, taskType: TaskTypeSchema, project: v.nullable(ProjectPinSchema) };
export const TaskCreateValuesSchema = v.pipe(v.strictObject({
  ...taskTemplateEntries, parent: v.optional(v.nullable(TaskPinSchema)), position: v.optional(PositionSchema),
}),
v.check(value => !value.parent || value.project === null, 'A step takes its project from its parent: leave project null.'),
v.check(value => !!value.parent || (value.position ?? null) === null, 'position orders the steps of a parent: leave it null without one.'));
/** A duty's calendar. Immutable once created: rescheduling or re-zoning is end plus create. */
export const DutyScheduleSchema = v.strictObject({ rrule: SeriesRruleSchema, dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema) });
/** The template every occurrence copies, plus how a long absence is caught up. */
export const DutyContentValuesSchema = v.strictObject({
  ...taskTemplateEntries, catchUp: v.picklist(DUTY_CATCH_UP),
  /** Copied to each occurrence. Left out, a new routine gets the defaults and an edited one keeps what it has. */
  priority: v.optional(PrioritySchema), estimateMinutes: v.optional(v.nullable(EstimateMinutesSchema)), tagIds: v.optional(TagIdsSchema),
  /** The steps made under each occurrence's task, and how many days ahead it appears; the same rule when left out. */
  steps: v.optional(DutyStepsSchema), leadDays: v.optional(DutyLeadDaysSchema),
});
export const PlanningCommandSchema = v.strictObject({
  kind: v.literal('planning.set'), expectedRevision: v.nullable(RevisionSchema), values: PlanningValuesSchema,
});
/** Set one user preference. expectedRevision is the preference's sync revision; null when no row exists yet. */
export const PreferenceSetCommandSchema = v.strictObject({
  kind: v.literal('preference.set'), key: v.picklist(PREFERENCE_KEYS), value: v.pipe(v.string(), v.maxLength(2_000)),
  expectedRevision: v.nullable(RevisionSchema),
});
export const ProjectCreateCommandSchema = v.strictObject({
  kind: v.literal('project.create'), id: ProjectIdSchema, clientRef: v.optional(ClientRefSchema),
  expectedRevision: v.null(), expectedStructuralRevision: RevisionSchema, values: ProjectCreateValuesSchema,
});
export const TaskCreateCommandSchema = v.strictObject({
  kind: v.literal('task.create'), id: TaskIdSchema, clientRef: v.optional(ClientRefSchema),
  expectedRevision: v.null(), expectedStructuralRevision: RevisionSchema, values: TaskCreateValuesSchema,
});
export const DutyCreateCommandSchema = v.strictObject({
  kind: v.literal('duty.create'), id: DutyIdSchema, clientRef: v.optional(ClientRefSchema),
  expectedRevision: v.null(), expectedStructuralRevision: RevisionSchema,
  values: v.strictObject({ ...DutyContentValuesSchema.entries, schedule: DutyScheduleSchema }),
});
export const DutyContentCommandSchema = v.strictObject({
  kind: v.literal('duty.content.set'), id: DutyIdSchema, expectedRevision: RevisionSchema, values: DutyContentValuesSchema,
});
export const DutyStatusCommandSchema = v.strictObject({
  kind: v.literal('duty.status.set'), id: DutyIdSchema, expectedRevision: RevisionSchema, status: v.picklist(DUTY_STATUSES),
});
/** Moves a series along its calendar: the next occurrence becomes the first at or after `notBefore`, which skips any before it or brings skipped ones back. */
export const DutyNextCommandSchema = v.strictObject({
  kind: v.literal('duty.next.set'), id: DutyIdSchema, expectedRevision: RevisionSchema, notBefore: MinuteInstantSchema,
});
/** Makes the task of the next occurrence now, ahead of its date. `occurrenceAt` names that occurrence, so a series that has moved on is refused. */
export const DutyOccurrenceStartCommandSchema = v.strictObject({
  kind: v.literal('duty.occurrence.start'), id: DutyIdSchema, expectedRevision: RevisionSchema, occurrenceAt: MinuteInstantSchema, taskId: TaskIdSchema,
});
/** A reminder's text. A null title shows the task's title. */
export const ReminderContentValuesSchema = v.strictObject({
  title: v.nullable(nonEmptyStringSchema(REMINDER_TITLE_MAX)), notes: v.nullable(boundedStringSchema(REMINDER_NOTES_MAX)),
});
/** When it fires, what to do if that time has already passed when it is armed, and how long an undelivered firing stays sendable. */
export const ReminderTimingValuesSchema = v.strictObject({
  trigger: ReminderTriggerSchema, pastDue: v.picklist(REMINDER_PAST_DUE),
  expiresAfterMinutes: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(REMINDER_MAX_EXPIRY_MINUTES)), REMINDER_DEFAULT_EXPIRY_MINUTES),
});
export const ReminderCreateCommandSchema = v.strictObject({
  kind: v.literal('reminder.create'), id: ReminderIdSchema, clientRef: v.optional(ClientRefSchema),
  expectedRevision: v.null(), expectedStructuralRevision: RevisionSchema,
  values: v.strictObject({ ...ReminderContentValuesSchema.entries, ...ReminderTimingValuesSchema.entries,
    taskId: v.pipe(v.string('A reminder needs a task: set taskId to the task it is about.'), TaskIdSchema) }),
});
export const ReminderContentCommandSchema = v.strictObject({
  kind: v.literal('reminder.content.set'), id: ReminderIdSchema, expectedRevision: RevisionSchema, values: ReminderContentValuesSchema,
});
export const ReminderTriggerCommandSchema = v.strictObject({
  kind: v.literal('reminder.trigger.set'), id: ReminderIdSchema, expectedRevision: RevisionSchema, values: ReminderTimingValuesSchema,
});
export const ReminderStatusCommandSchema = v.strictObject({
  kind: v.literal('reminder.status.set'), id: ReminderIdSchema, expectedRevision: RevisionSchema, status: v.picklist(['active', 'paused', 'cancelled']),
});
export const ReminderSnoozeCommandSchema = v.strictObject({
  kind: v.literal('reminder.snooze'), id: ReminderIdSchema, expectedRevision: RevisionSchema, until: MinuteInstantSchema,
});
export const ReminderAcknowledgeCommandSchema = v.strictObject({
  kind: v.literal('reminder.acknowledge'), id: ReminderIdSchema, expectedRevision: RevisionSchema,
});
export const ProjectContentCommandSchema = v.strictObject({
  kind: v.literal('project.content.set'), id: ProjectIdSchema, expectedRevision: RevisionSchema, values: ProjectContentValuesSchema,
});
/** Moves a project, with everything under it, or reorders it among its siblings. */
export const ProjectParentCommandSchema = v.strictObject({
  kind: v.literal('project.parent.set'), id: ProjectIdSchema, expectedRevision: RevisionSchema,
  expectedStructuralRevision: RevisionSchema, parent: v.nullable(ProjectPinSchema), position: PositionSchema,
});
export const TaskContentCommandSchema = v.strictObject({
  kind: v.literal('task.content.set'), id: TaskIdSchema, expectedRevision: RevisionSchema,
  values: v.strictObject({ ...textEntries, sessionLog: v.nullable(boundedStringSchema(TASK_SESSION_LOG_MAX)) }),
});
export const TaskSchedulingInstantSchema = v.pipe(MinuteInstantSchema,
  v.check(value => Number(value.slice(0, 4)) >= 100, 'Task scheduling instants require normalized UTC years 0100–9999.'));
export const DeferValuesSchema = v.variant('kind', [
  v.strictObject({ kind: v.literal('none') }),
  v.strictObject({ kind: v.literal('someday') }),
  v.strictObject({ kind: v.literal('until'), until: TaskSchedulingInstantSchema }),
]);
export const TaskFocusCommandSchema = v.strictObject({
  kind: v.literal('task.focus.set'), id: TaskIdSchema, expectedRevision: RevisionSchema,
  focusedUntil: v.nullable(TaskSchedulingInstantSchema),
});
export const TaskDeferCommandSchema = v.strictObject({
  kind: v.literal('task.defer.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, defer: DeferValuesSchema,
});
export const TaskReopenCommandSchema = v.strictObject({ kind: v.literal('task.reopen'), id: TaskIdSchema, expectedRevision: RevisionSchema });
export const ProjectArchiveCommandSchema = v.strictObject({ kind: v.literal('project.archive'), id: ProjectIdSchema, expectedRevision: RevisionSchema });
export const ProjectReopenCommandSchema = v.strictObject({ kind: v.literal('project.reopen'), id: ProjectIdSchema, expectedRevision: RevisionSchema });
export const TaskCompleteCommandSchema = v.strictObject({
  kind: v.literal('task.complete'), id: TaskIdSchema, expectedRevision: RevisionSchema,
  expectedStructuralRevision: RevisionSchema,
  successor: v.optional(v.null(), null),
});
/** The task's steps, at every level, come along; `affected` lists them. */
export const TaskProjectCommandSchema = v.strictObject({
  kind: v.literal('task.project.set'), id: TaskIdSchema, expectedRevision: RevisionSchema,
  expectedStructuralRevision: RevisionSchema,
  project: v.nullable(ProjectPinSchema),
  affected: v.optional(AffectedRowsSchema),
});
export const TaskParentCommandSchema = v.strictObject({
  kind: v.literal('task.parent.set'), id: TaskIdSchema, expectedRevision: RevisionSchema,
  expectedStructuralRevision: RevisionSchema,
  parent: v.nullable(TaskPinSchema),
  position: PositionSchema,
});
export const TaskTypeCommandSchema = v.strictObject({
  kind: v.literal('task.type.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, taskType: TaskTypeSchema,
});
const TaskDueInstantSchema = v.pipe(DueDateTimeSchema,
  v.check(value => Number(value.slice(0, 4)) >= 100, 'Task due dates require normalized UTC years 0100–9999.'));
/** The soft target only: due_date and due_all_day. Clearing the date needs dueAllDay null. */
export const TaskDueValuesSchema = v.pipe(v.strictObject({
  dueDate: v.nullable(TaskDueInstantSchema), dueAllDay: v.nullable(v.boolean()),
}), v.check(value => value.dueDate !== null || value.dueAllDay === null, 'Clearing dueDate requires dueAllDay to be null.'));
export const TaskDueCommandSchema = v.strictObject({
  kind: v.literal('task.due.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, values: TaskDueValuesSchema,
});
/** Replaces the availability and deadline roles together; the target stays in task.due.set. */
export const TaskDatesValuesSchema = v.strictObject({ availableFrom: v.nullable(TemporalPointSchema), deadline: v.nullable(TemporalPointSchema) });
export const TaskDatesCommandSchema = v.strictObject({
  kind: v.literal('task.dates.set'), id: TaskIdSchema, expectedRevision: RevisionSchema, values: TaskDatesValuesSchema,
});
export const TaskDeleteCommandSchema = v.strictObject({ kind: v.literal('task.delete'), id: TaskIdSchema, expectedRevision: RevisionSchema, expectedStructuralRevision: RevisionSchema });
/** The project's tasks and routines are kept, with no project; `affected` lists them. */
export const ProjectDeleteCommandSchema = v.strictObject({
  kind: v.literal('project.delete'), id: ProjectIdSchema, expectedRevision: RevisionSchema, expectedStructuralRevision: RevisionSchema,
  affected: v.optional(AffectedRowsSchema),
});
const linkCommandEntries = { from: TaskIdSchema, to: TaskIdSchema, linkType: LinkTypeSchema, expectedStructuralRevision: RevisionSchema };
export const LinkAddCommandSchema = v.pipe(v.strictObject({ ...linkCommandEntries,
  kind: v.literal('link.add'), expectedRevision: v.nullable(RevisionSchema),
}), v.check(value => value.from !== value.to, 'A task cannot link to itself.'),
v.check(value => value.linkType !== 'related' || value.from < value.to, 'Related additions require ascending endpoint IDs.'));
export const LinkRemoveCommandSchema = v.strictObject({ ...linkCommandEntries, kind: v.literal('link.remove'), expectedRevision: RevisionSchema });
export const CommandEnvelopeSchema = v.pipe(v.strictObject({
  contractVersion: v.literal(2), commandId: CommandIdSchema,
  actor: v.picklist(['user', 'llm', 'import']),
  reason: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
  expectedStructuralRevision: v.optional(RevisionSchema),
  commands: v.pipe(v.array(v.variant('kind', [PlanningCommandSchema, PreferenceSetCommandSchema, ProjectCreateCommandSchema, TaskCreateCommandSchema, DutyCreateCommandSchema, DutyContentCommandSchema, DutyStatusCommandSchema, DutyNextCommandSchema, DutyOccurrenceStartCommandSchema, ReminderCreateCommandSchema, ReminderContentCommandSchema, ReminderTriggerCommandSchema, ReminderStatusCommandSchema, ReminderSnoozeCommandSchema, ReminderAcknowledgeCommandSchema, ProjectContentCommandSchema, ProjectParentCommandSchema, TaskContentCommandSchema, TaskFocusCommandSchema, TaskDeferCommandSchema, TaskReopenCommandSchema, ProjectArchiveCommandSchema, ProjectReopenCommandSchema, TaskCompleteCommandSchema, TaskProjectCommandSchema, TaskParentCommandSchema, TaskTypeCommandSchema, TaskDueCommandSchema, TaskDatesCommandSchema, LinkAddCommandSchema, LinkRemoveCommandSchema, TaskDeleteCommandSchema, ProjectDeleteCommandSchema, ...TAG_COMMAND_SCHEMAS, ...FILTER_COMMAND_SCHEMAS])), v.minLength(1), v.maxLength(MAX_BATCH_COMMANDS)),
}), v.check(value => value.commands.length === 1 ? value.expectedStructuralRevision === undefined
  : value.expectedStructuralRevision !== undefined && value.commands.every(command => command.kind !== 'planning.set' && command.kind !== 'preference.set' && !command.kind.startsWith('duty.') && !command.kind.startsWith('reminder.') && command.kind !== 'tag.delete' && !command.kind.startsWith('filter.')),
'Mixed batches require an envelope structural revision; settings, duties, reminders, filters and tag deletion remain standalone.'),
v.check(value => { const refs = value.commands.flatMap(command => 'clientRef' in command && command.clientRef !== undefined ? [command.clientRef] : []); return new Set(refs).size === refs.length; }, 'Client references must be unique within a batch.'));
export type CommandEnvelope = v.InferOutput<typeof CommandEnvelopeSchema>;
export const parseCommandEnvelope = (input: unknown) => parseSchema(CommandEnvelopeSchema, input);
export const PayloadHashSchema = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));
export const PlanningDiffSchema = v.strictObject({
  entity: v.literal('planning_settings'), id: v.literal('workspace'),
  before: v.nullable(PlanningSettingsSchema), after: PlanningSettingsSchema,
});
export const PreferenceDiffSchema = v.strictObject({
  entity: v.literal('preference'), id: v.picklist(PREFERENCE_KEYS),
  before: v.nullable(v.strictObject({ revision: RevisionSchema, value: v.string() })),
  after: v.strictObject({ revision: RevisionSchema, value: v.string() }),
});
export const ProjectChangeDiffSchema = v.strictObject({
  entity: v.literal('project'), id: ProjectIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: ProjectRowSchema })),
  after: v.union([v.strictObject({ revision: RevisionSchema, row: ProjectRowSchema }), v.strictObject({ revision: RevisionSchema, deleted: v.literal(true) })]),
});
export const TaskChangeDiffSchema = v.strictObject({
  entity: v.literal('task'), id: TaskIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: TaskRowSchema })),
  after: v.union([v.strictObject({ revision: RevisionSchema, row: TaskRowSchema }), v.strictObject({ revision: RevisionSchema, deleted: v.literal(true) })]),
});
export const DutyChangeDiffSchema = v.strictObject({
  entity: v.literal('duty'), id: DutyIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: DutyRowSchema })),
  after: v.strictObject({ revision: RevisionSchema, row: DutyRowSchema }),
});
export const ReminderChangeDiffSchema = v.strictObject({
  entity: v.literal('reminder'), id: ReminderIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: ReminderRowSchema })),
  after: v.strictObject({ revision: RevisionSchema, row: ReminderRowSchema }),
});
export const LinkChangeDiffSchema = v.strictObject({
  entity: v.literal('link'), id: v.string(),
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: v.nullable(TaskLinkRowSchema) })),
  after: v.union([v.strictObject({ revision: RevisionSchema, row: TaskLinkRowSchema }), v.strictObject({ revision: RevisionSchema, deleted: v.literal(true) })]),
});
export const TagChangeDiffSchema = v.strictObject({
  entity: v.literal('tag'), id: TagIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: TagRowSchema })),
  after: v.union([v.strictObject({ revision: RevisionSchema, row: TagRowSchema }), v.strictObject({ revision: RevisionSchema, deleted: v.literal(true) })]),
});
export const FilterChangeDiffSchema = v.strictObject({
  entity: v.literal('filter'), id: FilterIdSchema,
  before: v.nullable(v.strictObject({ revision: RevisionSchema, row: FilterRowSchema })),
  after: v.union([v.strictObject({ revision: RevisionSchema, row: FilterRowSchema }), v.strictObject({ revision: RevisionSchema, deleted: v.literal(true) })]),
});
export const ChangeDiffSchema = v.variant('entity', [PlanningDiffSchema, PreferenceDiffSchema, ProjectChangeDiffSchema, TaskChangeDiffSchema, DutyChangeDiffSchema, ReminderChangeDiffSchema, LinkChangeDiffSchema, TagChangeDiffSchema, FilterChangeDiffSchema]);
type ChangeDiff = v.InferOutput<typeof ChangeDiffSchema>;

function validCompletion(changes: ChangeDiff[], serverNow: string): boolean {
  if (changes.length !== 1) return false;
  const [root] = changes;
  if (root?.entity !== 'task' || root.before?.row.status !== 'pending' || !('row' in root.after)) return false;
  const before = root.before.row;
  const completed = { ...before, status: 'done', defer_kind: 'none', defer_until: null, focused_until: null, updated_at: serverNow };
  const completedRow = root.after.row;
  return Object.entries(completed).every(([field, stored]) => completedRow[field as keyof typeof completed] === stored);
}
/** Moving a task to another project moves its steps, at every level, and changes nothing else about them. */
function validProjectMove(root: Extract<ChangeDiff, { entity: 'task' }>, effects: ChangeDiff[]): boolean {
  if (root.before === null || !('row' in root.after)) return false;
  const [from, to] = [root.before.row.project_id, root.after.row.project_id];
  const moved = new Set([root.id, ...effects.map(effect => effect.id)]);
  return effects.every(effect => {
    if (effect.entity !== 'task' || effect.before === null || !('row' in effect.after)) return false;
    const before = effect.before.row;
    if (before.project_id !== from || !before.parent_id || !moved.has(before.parent_id)) return false;
    const expected: Record<string, unknown> = { ...before, project_id: to };
    return Object.entries(effect.after.row).every(([field, stored]) => expected[field] === stored);
  });
}
/** Starting an occurrence early makes that one task with its steps, and leaves the routine past it. */
function validOccurrenceStart(root: Extract<ChangeDiff, { entity: 'duty' }>, effects: ChangeDiff[]): boolean {
  const [made, ...steps] = effects;
  if (made?.entity !== 'task' || made.before !== null || !('row' in made.after) || root.before === null || !('row' in root.after)) return false;
  if (!steps.every(step => step.entity === 'task' && step.before === null && 'row' in step.after && step.after.row.parent_id === made.id && step.after.row.duty_id === null)) return false;
  const occurrence = root.before.row.next_occurrence_at;
  return occurrence !== null && made.after.row.duty_id === root.id && made.after.row.occurrence_at === occurrence && root.after.row.last_spawned_at === occurrence;
}
function validDiffIdentity(value: { serverNow: string; batch?: true | undefined; changeGroups?: number[] | undefined; commandChanges?: number[][] | undefined; changes: v.InferOutput<typeof ChangeDiffSchema>[]; refs: Record<string, string> }): boolean {
  if (value.changes.length === 0) return false;
  if (value.batch !== true && (value.changeGroups !== undefined || value.commandChanges !== undefined)) return false;
  if (value.changeGroups !== undefined && value.commandChanges !== undefined) return false;
  if (value.batch === true) {
    if (value.changes.some(change => change.entity === 'planning_settings' || change.entity === 'preference')) return false;
    // A composed batch (several commands writing one identity) may net down to a single change.
    if (value.commandChanges === undefined && value.changes.length < 2) return false;
    if (value.commandChanges !== undefined) {
      // Each command names the changes it contributed to; some change must be shared, or the
      // batch was not composed and uses changeGroups instead.
      const uses = new Array<number>(value.changes.length).fill(0);
      for (const indexes of value.commandChanges) {
        if (indexes.some((index, at) => index >= value.changes.length || (at > 0 && index <= indexes[at - 1]!))) return false;
        for (const index of indexes) uses[index]!++;
      }
      if (uses.some(count => count === 0) || !uses.some(count => count > 1)) return false;
    } else if (value.changeGroups === undefined) {
      // Receipts from the first mixed-batch release contain only simple images.
      if (value.changes.length > 20 || value.changes.some(change => (change.entity !== 'link' && 'deleted' in change.after) || (change.entity === 'task' && change.before?.row.status === 'pending' && 'row' in change.after && change.after.row.status === 'done'))) return false;
    } else {
      if (value.changeGroups.length < 2 || value.changeGroups.length > MAX_BATCH_COMMANDS || value.changeGroups.reduce((a,b) => a+b,0) !== value.changes.length) return false;
      let offset=0;
      for (const count of value.changeGroups) {
        if (!Number.isSafeInteger(count) || count < 1 || !validDiffIdentity({serverNow:value.serverNow,changes:value.changes.slice(offset,offset+count),refs:{}})) return false;
        offset+=count;
      }
    }
  }
  const identities = new Set<string>();
  const createdIds = new Set<string>();
  for (const change of value.changes) {
    if (identities.has(`${change.entity}:${change.id}`)) return false;
    identities.add(`${change.entity}:${change.id}`);
    if (change.entity === 'planning_settings') return value.changes.length === 1 && Object.keys(value.refs).length === 0;
    if (change.entity === 'preference') {
      // A new preference starts at 1, or one past a retained tombstone; an edit is exactly one step.
      if (change.before !== null && change.after.revision !== change.before.revision + 1) return false;
      return value.changes.length === 1 && Object.keys(value.refs).length === 0;
    }
    if (change.entity === 'link') {
      const row = 'row' in change.after ? change.after.row : change.before?.row;
      if (!row || change.id !== JSON.stringify([row.from_task_id, row.to_task_id, row.link_type])) return false;
      if (change.before === null) { if (change.after.revision !== 1 || !('row' in change.after)) return false; }
      else {
        if (change.after.revision !== change.before.revision + 1) return false;
        if (change.before.row !== null && change.id !== JSON.stringify([change.before.row.from_task_id, change.before.row.to_task_id, change.before.row.link_type])) return false;
        if (!('row' in change.after) && change.before.row === null) return false;
      }
      continue;
    }
    if ('row' in change.after && change.id !== change.after.row.id) return false;
    if (change.before !== null) {
      if (change.id !== change.before.row.id || change.after.revision !== change.before.revision + 1) return false;
    } else {
      if (change.after.revision !== 1 || !('row' in change.after)) return false;
      createdIds.add(change.id);
    }
  }
  if (value.batch !== true) {
    const [root, ...effects] = value.changes;
    if (root?.entity === 'task' && root.before?.row.status === 'pending' && 'row' in root.after && root.after.row.status === 'done') {
      if (!validCompletion(value.changes, value.serverNow)) return false;
    } else if (value.changes.length === 1) {
      // Simple non-completion commands have no derived effects.
    } else if (root?.entity === 'task' && 'deleted' in root.after) {
      if (!effects.every(effect => effect.entity === 'link' && 'deleted' in effect.after && effect.before?.row !== null
        && effect.before !== null && (effect.before.row.from_task_id === root.id || effect.before.row.to_task_id === root.id))) return false;
    } else if (root?.entity === 'project' && 'deleted' in root.after) {
      if (!effects.every(effect => {
        if ((effect.entity !== 'task' && effect.entity !== 'duty') || !('row' in effect.after) || effect.before?.row.project_id !== root.id) return false;
        const { updated_at: updatedAt, ...after }: Record<string, unknown> = effect.after.row;
        const expected: Record<string, unknown> = { ...effect.before.row, project_id: null };
        // Receipts from before detaching kept each task's updated_at carry the time of the deletion.
        return (updatedAt === expected.updated_at || (effect.entity === 'task' && updatedAt === value.serverNow))
          && Object.entries(after).every(([field, stored]) => expected[field] === stored);
      })) return false;
    } else if (root?.entity === 'tag' && 'deleted' in root.after) {
      // Everything that carried the tag loses it and nothing else; updated_at stays, since both apps read it as when a task was finished.
      if (!effects.every(effect => {
        if ((effect.entity !== 'task' && effect.entity !== 'duty') || !('row' in effect.after) || effect.before === null) return false;
        const before = effect.before.row;
        const ids = tagIdsOf(before);
        if (!ids.some(id => id === root.id)) return false;
        const expected: Record<string, unknown> = { ...before, tag_ids: tagIdsText(ids.filter(id => id !== root.id)) };
        const after: Record<string, unknown> = effect.after.row;
        return Object.entries(expected).every(([field, stored]) => after[field] === stored);
      })) return false;
    } else if (root?.entity === 'duty') {
      if (!validOccurrenceStart(root, effects)) return false;
    } else if (root?.entity !== 'task' || !validProjectMove(root, effects)) {
      return false;
    }
  }
  return Object.keys(value.refs).length <= (value.batch ? MAX_BATCH_COMMANDS : 1) && Object.values(value.refs).every(id => createdIds.has(id));
}
const RefsSchema = v.pipe(v.custom<Record<string, string>>(input => input !== null && typeof input === 'object' && !Array.isArray(input)
  && Object.entries(input).every(([key, value]) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)
    && !['constructor', 'prototype', '__proto__'].includes(key) && typeof value === 'string'), 'Expected valid client reference keys and IDs.'),
v.record(ClientRefSchema, v.union([TaskIdSchema, ProjectIdSchema, DutyIdSchema, ReminderIdSchema, TagIdSchema, FilterIdSchema])));
const resultEntries = {
  contractVersion: v.literal(2), commandId: CommandIdSchema, payloadHash: PayloadHashSchema,
  serverNow: EventInstantSchema, batch: v.optional(v.literal(true)), changeGroups: v.optional(v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10_000))), v.minLength(2), v.maxLength(MAX_BATCH_COMMANDS))), commandChanges: v.optional(v.pipe(v.array(v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(9_999))), v.minLength(1), v.maxLength(10_000))), v.minLength(2), v.maxLength(MAX_BATCH_COMMANDS))), changes: v.pipe(v.array(ChangeDiffSchema), v.minLength(1), v.maxLength(10_000)),
  warnings: v.pipe(v.array(v.string()), v.maxLength(0)),
  refs: RefsSchema,
};
export const ChangesPreviewSchema = v.pipe(v.strictObject({ ...resultEntries,
  dryRun: v.literal(true), requiredStatements: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER)),
}), v.check(value => validDiffIdentity(value), 'Diff identity, revision and reference map must agree.'));
export const ChangesResultSchema = v.pipe(v.strictObject({ ...resultEntries, applied: v.literal(true) }),
  v.check(value => validDiffIdentity(value), 'Diff identity, revision and reference map must agree.'));
export type ChangesResult = v.InferOutput<typeof ChangesResultSchema>;
export type ChangesPreview = v.InferOutput<typeof ChangesPreviewSchema>;
export const parseChangesResult = (input: unknown) => parseSchema(ChangesResultSchema, input);
export const parseChangesPreview = (input: unknown) => parseSchema(ChangesPreviewSchema, input);
export const PlanningSettingsResponseSchema = v.strictObject({ contractVersion: v.literal(2), settings: v.nullable(PlanningSettingsSchema) });
export const PlanningSettingsExportSchema = v.strictObject({
  contractVersion: v.literal(2), kind: v.literal('planning_settings'), exportedAt: EventInstantSchema,
  values: v.nullable(PlanningValuesSchema),
});
export type PlanningSettingsResponse = v.InferOutput<typeof PlanningSettingsResponseSchema>;
export type PlanningSettingsExport = v.InferOutput<typeof PlanningSettingsExportSchema>;
export const parsePlanningSettingsResponse = (input: unknown) => parseSchema(PlanningSettingsResponseSchema, input);
export const parsePlanningSettingsExport = (input: unknown) => parseSchema(PlanningSettingsExportSchema, input);
export const StoredReceiptSchema = v.strictObject({
  command_id: CommandIdSchema, payload_hash: PayloadHashSchema, result_json: v.string(), created_at: EventInstantSchema,
});
