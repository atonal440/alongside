import { DutyLeadDaysSchema, DutyStepsSchema } from '@shared/dutyTemplate';
import { TemporalPointTextSchema } from '@shared/temporal';
import * as v from 'valibot';
import {
  DutyIdSchema,
  FilterIdSchema,
  IsoDateTimeSchema,
  LinkTypeSchema,
  MinuteInstantSchema,
  parseMinuteInstant,
  PrioritySchema,
  ProjectStatusSchema,
  ReminderIdSchema,
  SeriesRruleSchema,
  TagIdSchema,
  TaskTypeSchema,
  TimezoneSchema,
  type IsoDateTime,
  type MinuteInstant,
  type TagId,
  type TaskId,
  type TaskStatus,
} from '@shared/parse';
import { ReminderTriggerSchema } from '@shared/reminders';
import { tagIdsOf, withTags } from '@shared/tags';
import { TaskQuerySchema } from '@shared/taskQuery';
import { AffectedRowsSchema } from '@shared/wire/affected';
import { TagTitleSchema } from '@shared/wire/tagCommands';
import {
  DUTY_CATCH_UP,
  DUTY_STATUSES,
  ESTIMATE_MINUTES_MAX,
  FILTER_TITLE_MAX,
  PROJECT_TITLE_MAX,
  REMINDER_TITLE_MAX,
  RowPositionSchema,
  RowProjectIdSchema,
  RowTaskIdSchema,
  RowTextSchema,
  rowTitleSchema,
  TASK_TAGS_MAX,
  TASK_TITLE_MAX,
} from '@shared/wire/rows';
import type { Task } from '../types';
import type { TaskUpdatePatch } from '../domain/taskMutations';

/**
 * What a queued command means, independent of when it is sent. Each intent maps to exactly one
 * server command (`shared/wire/commands.ts`); the envelope is built at send time from the current
 * row and structural revision (`envelope.ts`). Intents are deliberately one-identity-per-command so
 * a multi-field edit becomes several independent, individually reviewable commands.
 */
const ntext = v.nullable(RowTextSchema);
const titleSchema = rowTitleSchema(TASK_TITLE_MAX);
const nprojectId = v.nullable(RowProjectIdSchema);
const ndueDate = v.nullable(IsoDateTimeSchema);
const nminute = v.nullable(MinuteInstantSchema);
const projectTitleSchema = rowTitleSchema(PROJECT_TITLE_MAX);
const filterTitleSchema = rowTitleSchema(FILTER_TITLE_MAX);
/** Rows this change moves besides the one it names, as they were when it was made. Filled in when it is queued (`affected.ts`). */
const affected = v.optional(AffectedRowsSchema);
const catchUpSchema = v.picklist(DUTY_CATCH_UP);
const dutyStatusSchema = v.picklist(DUTY_STATUSES);
const estimateSchema = v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(ESTIMATE_MINUTES_MAX)));
const tagIdsSchema = v.pipe(v.array(TagIdSchema), v.maxLength(TASK_TAGS_MAX));
/** What a routine gives each task it makes. Left out of an edit, the server keeps what the routine has. */
/** A routine's steps and how early it appears; left out, an edit keeps what the server has. */
const dutySet = { steps: v.optional(DutyStepsSchema), leadDays: v.optional(DutyLeadDaysSchema) };
const dutyPlanning = { ...dutySet, priority: v.optional(PrioritySchema), estimateMinutes: v.optional(estimateSchema), tagIds: v.optional(tagIdsSchema) };
/** A reminder's own text; null shows the task's title. */
const reminderTitleSchema = v.nullable(rowTitleSchema(REMINDER_TITLE_MAX));

export const IntentSchema = v.variant('kind', [
  v.object({ kind: v.literal('task.create'), id: RowTaskIdSchema, title: titleSchema, notes: ntext, kickoffNote: ntext, taskType: TaskTypeSchema,
    projectId: v.optional(nprojectId), /** Makes it a step, in its parent's project; `projectId` is then ignored. */ parentId: v.optional(v.nullable(RowTaskIdSchema)), position: v.optional(RowPositionSchema) }),
  v.object({ kind: v.literal('task.content'), id: RowTaskIdSchema, title: v.optional(titleSchema), notes: v.optional(ntext), kickoffNote: v.optional(ntext), sessionLog: v.optional(ntext) }),
  v.object({ kind: v.literal('task.type'), id: RowTaskIdSchema, taskType: TaskTypeSchema }),
  v.object({ kind: v.literal('task.priority'), id: RowTaskIdSchema, priority: PrioritySchema }),
  v.object({ kind: v.literal('task.estimate'), id: RowTaskIdSchema, estimateMinutes: estimateSchema }),
  /** Tags put on and taken off. The command replaces the whole list, which is built from the row at send time. */
  v.object({ kind: v.literal('task.tags'), id: RowTaskIdSchema, add: tagIdsSchema, remove: tagIdsSchema }),
  /** Moves a task, with all its steps, to another project or out of one. */
  v.object({ kind: v.literal('task.project'), id: RowTaskIdSchema, projectId: nprojectId, affected }),
  /**
   * Makes a task a step of another, reorders it there, or makes it top level again. `after` names the sibling numbered just before
   * by the same move, so that a refusal there holds this back instead of leaving half a new order.
   */
  v.object({ kind: v.literal('task.parent'), id: RowTaskIdSchema, parentId: v.nullable(RowTaskIdSchema), position: RowPositionSchema, after: v.optional(RowTaskIdSchema) }),
  // `recurrence` is retired: only present on ops queued by an older build. buildEnvelope refuses these so they are retained for review instead of silently becoming a due-date edit.
  v.object({ kind: v.literal('task.schedule'), id: RowTaskIdSchema, dueDate: v.optional(ndueDate), dueAllDay: v.optional(v.nullable(v.boolean())), recurrence: v.optional(v.nullable(v.string())) }),
  /** Sets the hard dates (start and deadline); one left out keeps what the server has. */
  v.object({ kind: v.literal('task.dates'), id: RowTaskIdSchema, availableFrom: v.optional(v.nullable(TemporalPointTextSchema)), deadline: v.optional(v.nullable(TemporalPointTextSchema)) }),
  v.object({ kind: v.literal('task.defer'), id: RowTaskIdSchema, defer: v.variant('kind', [v.object({ kind: v.literal('none') }), v.object({ kind: v.literal('someday') }), v.object({ kind: v.literal('until'), until: MinuteInstantSchema })]) }),
  v.object({ kind: v.literal('task.focus'), id: RowTaskIdSchema, focusedUntil: nminute }),
  v.object({ kind: v.literal('task.reopen'), id: RowTaskIdSchema }),
  v.object({ kind: v.literal('task.complete'), id: RowTaskIdSchema, successorId: v.nullable(RowTaskIdSchema) }),
  v.object({ kind: v.literal('task.delete'), id: RowTaskIdSchema }),
  v.object({ kind: v.literal('link.add'), from: RowTaskIdSchema, to: RowTaskIdSchema, linkType: LinkTypeSchema }),
  v.object({ kind: v.literal('link.remove'), from: RowTaskIdSchema, to: RowTaskIdSchema, linkType: LinkTypeSchema }),
  v.object({ kind: v.literal('project.create'), id: RowProjectIdSchema, title: projectTitleSchema, parentId: v.nullable(RowProjectIdSchema), position: RowPositionSchema }),
  v.object({ kind: v.literal('project.title'), id: RowProjectIdSchema, title: projectTitleSchema }),
  /** Moves a project, with what is under it, or reorders it among its siblings. `after` is as for `task.parent`. */
  v.object({ kind: v.literal('project.parent'), id: RowProjectIdSchema, parentId: v.nullable(RowProjectIdSchema), position: RowPositionSchema, after: v.optional(RowProjectIdSchema) }),
  v.object({ kind: v.literal('project.status'), id: RowProjectIdSchema, status: ProjectStatusSchema }),
  /** Its tasks and routines are kept, with no project. */
  v.object({ kind: v.literal('project.delete'), id: RowProjectIdSchema, affected }),
  /** Start a routine (`duty.create`). `replaces` names the routine a "Change schedule" ended just before, so a refused end holds this create back instead of leaving two running. */
  v.object({ kind: v.literal('duty.create'), id: DutyIdSchema, title: titleSchema, notes: ntext, kickoffNote: ntext, taskType: TaskTypeSchema, projectId: nprojectId,
    catchUp: catchUpSchema, rrule: SeriesRruleSchema, dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema), replaces: v.optional(DutyIdSchema), ...dutyPlanning }),
  /** Rewrite a routine's template for occurrences still to come (`duty.content.set`); its kickoff note and project are kept as the server has them. */
  v.object({ kind: v.literal('duty.content'), id: DutyIdSchema, title: titleSchema, notes: ntext, taskType: TaskTypeSchema, catchUp: catchUpSchema, ...dutyPlanning }),
  v.object({ kind: v.literal('duty.status'), id: DutyIdSchema, status: dutyStatusSchema }),
  /** Skip a routine ahead, or take a skip back (`duty.next.set`). `next` is the occurrence that should come out of it, for the view; null when this device can't tell. */
  v.object({ kind: v.literal('duty.next'), id: DutyIdSchema, notBefore: MinuteInstantSchema, next: v.nullable(MinuteInstantSchema) }),
  /** Make the task of a routine's next occurrence now (`duty.occurrence.start`). `next` is the one after it, null when there is none or this device can't tell. */
  v.object({ kind: v.literal('duty.start'), id: DutyIdSchema, taskId: RowTaskIdSchema, occurrenceAt: MinuteInstantSchema, next: v.nullable(MinuteInstantSchema), ends: v.boolean() }),
  v.object({ kind: v.literal('tag.create'), id: TagIdSchema, title: TagTitleSchema }),
  /** Rename a tag (`tag.content.set`); its position is kept as the server has it. */
  v.object({ kind: v.literal('tag.title'), id: TagIdSchema, title: TagTitleSchema }),
  /**
   * Delete a tag, which also takes it off every task and routine that carries it. `affected` lists those with the
   * revision each is expected at; `queueIntents` fills it in, because the deletion advances them all.
   */
  v.object({ kind: v.literal('tag.delete'), id: TagIdSchema, affected: v.optional(AffectedRowsSchema, []) }),
  v.object({ kind: v.literal('reminder.create'), id: ReminderIdSchema, taskId: RowTaskIdSchema, title: reminderTitleSchema, trigger: ReminderTriggerSchema }),
  /** Move a reminder (`reminder.trigger.set`); its past-due policy and expiry are kept as the server has them. */
  v.object({ kind: v.literal('reminder.trigger'), id: ReminderIdSchema, trigger: ReminderTriggerSchema }),
  /** Reword a reminder (`reminder.content.set`); its notes are kept as the server has them. */
  v.object({ kind: v.literal('reminder.title'), id: ReminderIdSchema, title: reminderTitleSchema }),
  v.object({ kind: v.literal('reminder.status'), id: ReminderIdSchema, status: v.picklist(['active', 'cancelled']) }),
  v.object({ kind: v.literal('reminder.acknowledge'), id: ReminderIdSchema }),
  v.object({ kind: v.literal('filter.create'), id: FilterIdSchema, title: filterTitleSchema, position: RowPositionSchema, query: TaskQuerySchema }),
  /** Renames, moves or rewrites a saved filter; what is left out is kept as the server has it. `after` is as for `task.parent`. */
  v.object({ kind: v.literal('filter.edit'), id: FilterIdSchema, title: v.optional(filterTitleSchema), position: v.optional(RowPositionSchema), query: v.optional(TaskQuerySchema), after: v.optional(FilterIdSchema) }),
  v.object({ kind: v.literal('filter.delete'), id: FilterIdSchema }),
  /** Give the workspace its first planning settings, for its time zone. Never changes settings that exist. */
  v.object({ kind: v.literal('planning.zone'), timezone: TimezoneSchema }),
]);

export type Intent = v.InferOutput<typeof IntentSchema>;

export type DutyIntent = Extract<Intent, { kind: `duty.${string}` }>;
export const isDutyIntent = (intent: Intent): intent is DutyIntent => intent.kind.startsWith('duty.');
export type ReminderIntent = Extract<Intent, { kind: `reminder.${string}` }>;
export const isReminderIntent = (intent: Intent): intent is ReminderIntent => intent.kind.startsWith('reminder.');
export type TagIntent = Extract<Intent, { kind: `tag.${string}` }>;
export const isTagIntent = (intent: Intent): intent is TagIntent => intent.kind.startsWith('tag.');
export type ProjectIntent = Extract<Intent, { kind: `project.${string}` }>;
export const isProjectIntent = (intent: Intent): intent is ProjectIntent => intent.kind.startsWith('project.');
export type FilterIntent = Extract<Intent, { kind: `filter.${string}` }>;
export const isFilterIntent = (intent: Intent): intent is FilterIntent => intent.kind.startsWith('filter.');
export type CreateIntent = Extract<Intent, { kind: 'task.create' | 'project.create' | 'duty.create' | 'reminder.create' | 'tag.create' | 'filter.create' }>;
export const createsEntity = (intent: Intent): intent is CreateIntent =>
  intent.kind === 'task.create' || intent.kind === 'project.create' || intent.kind === 'duty.create' || intent.kind === 'reminder.create'
  || intent.kind === 'tag.create' || intent.kind === 'filter.create';
/** A create has no revision to guard against: its identity has never existed. */
export const isCreateIntent = (intent: Intent): boolean => createsEntity(intent) || intent.kind === 'planning.zone';

/** The task, project, routine, reminder, tag or saved filter an entity-scoped intent writes, or null for link and planning intents. */
export function intentEntityId(intent: Intent): string | null {
  return 'id' in intent ? intent.id : null;
}

/**
 * The endpoints a link intent writes. A new `related` link is always stored with its ids in ascending order;
 * a removal names the link as it is stored, because one from before that rule may be the other way round.
 */
export function linkEndpoints(intent: Extract<Intent, { kind: 'link.add' | 'link.remove' }>): [from: TaskId, to: TaskId] {
  return intent.kind === 'link.add' && intent.linkType === 'related' && intent.from > intent.to ? [intent.to, intent.from] : [intent.from, intent.to];
}

/** Identity keys (`task:<id>`, `link:<json>`) this intent writes; used to predict revisions. */
export function intentWrites(intent: Intent): string[] {
  if (intent.kind === 'link.add' || intent.kind === 'link.remove') return [linkIdentity(...linkEndpoints(intent), intent.linkType)];
  if (intent.kind === 'planning.zone') return ['planning_settings:workspace'];
  if (isDutyIntent(intent)) return [`duty:${intent.id}`, ...(intent.kind === 'duty.start' ? [`task:${intent.taskId}`] : [])];
  if (isReminderIntent(intent)) return [`reminder:${intent.id}`];
  if (isFilterIntent(intent)) return [`filter:${intent.id}`];
  const moved = 'affected' in intent ? (intent.affected ?? []).map(row => `${row.entity}:${row.id}`) : [];
  if (isTagIntent(intent)) return [`tag:${intent.id}`, ...moved];
  if (isProjectIntent(intent)) return [`project:${intent.id}`, ...moved];
  return [`task:${intent.id}`, ...(intent.kind === 'task.complete' && intent.successorId ? [`task:${intent.successorId}`] : []), ...moved];
}

/** The identity an intent brings into being, if any. Starting a routine's next occurrence makes a task, though it writes the routine first. */
export const intentCreates = (intent: Intent): string | null =>
  intent.kind === 'duty.start' ? `task:${intent.taskId}` : createsEntity(intent) ? intentWrites(intent)[0]! : null;

/** The tags an intent puts on something. */
export const intentTags = (intent: Intent): readonly TagId[] =>
  intent.kind === 'task.tags' ? intent.add : intent.kind === 'duty.create' || intent.kind === 'duty.content' ? intent.tagIds ?? [] : [];

/**
 * Identities that must exist for this intent to make sense: what it is about, plus the project, parent or task it names and the tags it puts on.
 * Rows it moves along (`affected`) are not needed: a retry lists whichever there are.
 */
export function intentNeeds(intent: Intent): string[] {
  const needs = intentWrites('affected' in intent ? { ...intent, affected: [] } : intent);
  if (intent.kind === 'link.add' || intent.kind === 'link.remove') needs.push(`task:${intent.from}`, `task:${intent.to}`);
  if (intent.kind === 'reminder.create') needs.push(`task:${intent.taskId}`);
  if ('projectId' in intent && intent.projectId) needs.push(`project:${intent.projectId}`);
  if ('parentId' in intent && intent.parentId) needs.push(`${isProjectIntent(intent) ? 'project' : 'task'}:${intent.parentId}`);
  needs.push(...intentTags(intent).map(id => `tag:${id}`));
  return needs;
}

/**
 * Identities whose refusal must hold this intent back: what it writes, plus a routine it replaces, or the sibling
 * whose place it counts on. Kept apart from `intentWrites` because it does not advance that one's revision.
 */
export function intentHeldBy(intent: Intent): string[] {
  const own = intentWrites(intent);
  if (intent.kind === 'duty.create' && intent.replaces) return [...own, `duty:${intent.replaces}`];
  if (intent.kind === 'task.parent' && intent.after) return [...own, `task:${intent.after}`];
  if (intent.kind === 'project.parent' && intent.after) return [...own, `project:${intent.after}`];
  if (intent.kind === 'filter.edit' && intent.after) return [...own, `filter:${intent.after}`];
  return own;
}

/**
 * The same change with one tag's id in place of another's, for a tag that turned out to exist already, or without the
 * tag when `to` is null, except in a saved filter: that would find more without it, so it goes on naming what is gone. A rename or deletion keeps its id: it was meant for this device's new tag, not for the other
 * device's, so it is refused and shown for review.
 */
export function withTagReplaced(intent: Intent, from: TagId, to: TagId | null): Intent {
  const swap = (ids: readonly TagId[]) => [...new Set(ids.flatMap(id => (id !== from ? [id] : to === null ? [] : [to])))];
  if (intent.kind === 'filter.create' || intent.kind === 'filter.edit') {
    const tags = intent.query?.tags;
    if (!intent.query || !tags || to === null) return intent;
    const swapped = Object.fromEntries(Object.entries(tags).map(([list, ids = []]) => [list, swap(ids)])) as typeof tags;
    return { ...intent, query: { ...intent.query, tags: swapped } };
  }
  if (!intentTags(intent).includes(from) && !(intent.kind === 'task.tags' && intent.remove.includes(from))) return intent;
  if (intent.kind === 'task.tags') return { ...intent, add: swap(intent.add), remove: swap(intent.remove) };
  if ((intent.kind === 'duty.create' || intent.kind === 'duty.content') && intent.tagIds) return { ...intent, tagIds: swap(intent.tagIds) };
  return intent;
}

export const linkIdentity = (from: string, to: string, type: string): string => `link:${JSON.stringify([from, to, type])}`;

const minute = (iso: IsoDateTime): MinuteInstant => {
  const parsed = parseMinuteInstant(iso);
  if (!parsed.ok) throw new Error(`Expected a valid ISO instant, got ${iso}`);
  return parsed.value;
};

/**
 * Split a local edit into the commands that carry it. Only fields that actually differ from the
 * task's current values become commands, so saving an unchanged form queues nothing. A defer change
 * clears focus on the server and a focus change clears defer, so each is a single command.
 */
export function intentsFromPatch(task: Task, patch: TaskUpdatePatch & { status?: TaskStatus }): Intent[] {
  const out: Intent[] = [];
  const differs = <K extends keyof Task>(key: K): boolean => key in patch && (patch as Record<string, unknown>)[key] !== task[key];

  const content: Extract<Intent, { kind: 'task.content' }> = { kind: 'task.content', id: task.id };
  if (differs('title') && patch.title !== undefined) content.title = patch.title;
  if (differs('notes')) content.notes = patch.notes ?? null;
  if (differs('kickoff_note')) content.kickoffNote = patch.kickoff_note ?? null;
  if (differs('session_log')) content.sessionLog = patch.session_log ?? null;
  if (Object.keys(content).length > 2) out.push(content);

  if (differs('task_type') && patch.task_type !== undefined) out.push({ kind: 'task.type', id: task.id, taskType: patch.task_type });
  if (differs('priority') && patch.priority !== undefined) out.push({ kind: 'task.priority', id: task.id, priority: patch.priority });
  if (differs('estimate_minutes')) out.push({ kind: 'task.estimate', id: task.id, estimateMinutes: patch.estimate_minutes ?? null });
  if (differs('tag_ids') && patch.tag_ids !== undefined) {
    const before = tagIdsOf(task);
    const after = tagIdsOf({ tag_ids: patch.tag_ids });
    out.push({ kind: 'task.tags', id: task.id, add: after.filter(id => !before.includes(id)), remove: before.filter(id => !after.includes(id)) });
  }
  if (differs('project_id')) out.push({ kind: 'task.project', id: task.id, projectId: patch.project_id ?? null });

  if (differs('due_date') || differs('due_all_day')) {
    const schedule: Extract<Intent, { kind: 'task.schedule' }> = { kind: 'task.schedule', id: task.id };
    if ('due_date' in patch) schedule.dueDate = patch.due_date ?? null;
    if ('due_all_day' in patch) schedule.dueAllDay = patch.due_all_day ?? null;
    out.push(schedule);
  }

  const dates: Extract<Intent, { kind: 'task.dates' }> = { kind: 'task.dates', id: task.id };
  if (differs('available_from')) dates.availableFrom = patch.available_from ?? null;
  if (differs('deadline')) dates.deadline = patch.deadline ?? null;
  if (Object.keys(dates).length > 2) out.push(dates);

  if (patch.status === 'pending' && task.status === 'done') out.push({ kind: 'task.reopen', id: task.id });

  // Focusing also clears a defer on the server and deferring clears focus, so each is one command.
  if (patch.focused_until && differs('focused_until')) {
    out.push({ kind: 'task.focus', id: task.id, focusedUntil: minute(patch.focused_until) });
  } else if (differs('defer_kind') || differs('defer_until')) {
    const kind = patch.defer_kind ?? task.defer_kind;
    const until = 'defer_until' in patch ? patch.defer_until : task.defer_until;
    out.push({ kind: 'task.defer', id: task.id, defer: kind === 'until' && until ? { kind: 'until', until: minute(until) } : { kind: kind === 'someday' ? 'someday' : 'none' } });
  } else if (differs('focused_until')) {
    out.push({ kind: 'task.focus', id: task.id, focusedUntil: patch.focused_until ? minute(patch.focused_until) : null });
  }
  return out;
}

/** Apply one task-scoped intent to a task, as the server would, for the optimistic view. */
export function applyIntentToTask(task: Task, intent: Intent, at: IsoDateTime): Task {
  const touched: Task = { ...task, updated_at: at };
  // As on the server: annotating a finished task leaves the time it was finished alone.
  const annotated: Task = task.status === 'done' ? task : touched;
  switch (intent.kind) {
    case 'task.content':
      return { ...touched,
        ...(intent.title !== undefined ? { title: intent.title } : {}),
        ...(intent.notes !== undefined ? { notes: intent.notes } : {}),
        ...(intent.kickoffNote !== undefined ? { kickoff_note: intent.kickoffNote } : {}),
        ...(intent.sessionLog !== undefined ? { session_log: intent.sessionLog } : {}) };
    case 'task.type': return { ...touched, task_type: intent.taskType };
    case 'task.priority': return { ...annotated, priority: intent.priority };
    case 'task.estimate': return { ...annotated, estimate_minutes: intent.estimateMinutes };
    case 'task.tags': return { ...annotated, tag_ids: withTags(task, intent.add, intent.remove) };
    case 'task.project': return { ...touched, project_id: intent.projectId };
    case 'task.parent': return { ...touched, parent_id: intent.parentId, position: intent.parentId === null ? null : intent.position };
    case 'task.schedule':
      return { ...touched,
        ...(intent.dueDate !== undefined ? { due_date: intent.dueDate } : {}),
        ...(intent.dueAllDay !== undefined ? { due_all_day: intent.dueAllDay } : {}) };
    case 'task.dates':
      return { ...touched,
        ...(intent.availableFrom !== undefined ? { available_from: intent.availableFrom } : {}),
        ...(intent.deadline !== undefined ? { deadline: intent.deadline } : {}) };
    case 'task.defer':
      return { ...touched, defer_kind: intent.defer.kind, defer_until: intent.defer.kind === 'until' ? intent.defer.until : null,
        ...(intent.defer.kind === 'none' ? {} : { focused_until: null }) };
    case 'task.focus':
      return { ...touched, focused_until: intent.focusedUntil, ...(intent.focusedUntil ? { defer_kind: 'none', defer_until: null } : {}) };
    case 'task.reopen': return { ...touched, status: 'pending', defer_kind: 'none', defer_until: null, focused_until: null };
    case 'task.complete': return { ...touched, status: 'done', defer_kind: 'none', defer_until: null, focused_until: null };
    default: return task;
  }
}

/** A short human description for the "Needs attention" list. */
export function describeIntent(intent: Intent): string {
  switch (intent.kind) {
    case 'task.create': return `Create “${intent.title}”`;
    case 'task.content': return `Edit task ${['title', 'notes', 'kickoffNote', 'sessionLog'].filter(f => f in intent).join(', ')}`;
    case 'task.type': return 'Change task type';
    case 'task.priority': return 'Change a task’s priority';
    case 'task.estimate': return 'Change a task’s estimate';
    case 'task.tags': return 'Change a task’s tags';
    case 'task.project': return intent.projectId === null ? 'Take a task out of its project' : 'Move task to a project';
    case 'task.parent': return intent.parentId === null ? 'Make a step its own task' : 'Move a step';
    case 'task.schedule': return 'Change due date';
    case 'task.dates': return intent.availableFrom === undefined ? 'Change deadline' : intent.deadline === undefined ? 'Change start date' : 'Change start date and deadline';
    case 'task.defer': return 'Defer a task';
    case 'task.focus': return 'Focus a task';
    case 'task.reopen': return 'Reopen a task';
    case 'task.complete': return 'Complete a task';
    case 'task.delete': return 'Delete a task';
    case 'project.create': return `Create project “${intent.title}”`;
    case 'project.title': return `Rename a project to “${intent.title}”`;
    case 'project.parent': return 'Move a project';
    case 'project.status': return intent.status === 'archived' ? 'Archive a project' : 'Reopen a project';
    case 'project.delete': return 'Delete a project';
    case 'link.add': return `Link tasks (${intent.linkType})`;
    case 'link.remove': return `Unlink tasks (${intent.linkType})`;
    case 'duty.create': return intent.replaces ? `Restart routine “${intent.title}” on a new schedule` : `Start routine “${intent.title}”`;
    case 'duty.content': return `Edit routine “${intent.title}”`;
    case 'duty.status': return intent.status === 'ended' ? 'End a routine' : intent.status === 'paused' ? 'Pause a routine' : 'Resume a routine';
    case 'duty.next': return 'Change when a routine is next';
    case 'duty.start': return 'Do a routine early';
    case 'tag.create': return `Create tag “${intent.title}”`;
    case 'tag.title': return `Rename a tag to “${intent.title}”`;
    case 'tag.delete': return 'Delete a tag';
    case 'reminder.create': return intent.title ? `Set reminder “${intent.title}”` : 'Set a reminder';
    case 'reminder.trigger': return 'Move a reminder';
    case 'reminder.title': return 'Reword a reminder';
    case 'reminder.status': return intent.status === 'cancelled' ? 'Remove a reminder' : 'Resume a reminder';
    case 'reminder.acknowledge': return 'Dismiss a reminder';
    case 'filter.create': return `Save filter “${intent.title}”`;
    case 'filter.edit': return intent.title !== undefined ? `Rename a saved filter to “${intent.title}”` : intent.query !== undefined ? 'Change a saved filter' : 'Move a saved filter';
    case 'filter.delete': return 'Delete a saved filter';
    case 'planning.zone': return `Set the workspace time zone to ${intent.timezone}`;
  }
}
