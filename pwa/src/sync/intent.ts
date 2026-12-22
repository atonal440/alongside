import * as v from 'valibot';
import {
  DutyIdSchema,
  IsoDateTimeSchema,
  LinkTypeSchema,
  MinuteInstantSchema,
  parseMinuteInstant,
  ReminderIdSchema,
  SeriesRruleSchema,
  TaskTypeSchema,
  TimezoneSchema,
  type IsoDateTime,
  type MinuteInstant,
  type TaskId,
  type TaskStatus,
} from '@shared/parse';
import { ReminderTriggerSchema } from '@shared/reminders';
import {
  DUTY_CATCH_UP,
  DUTY_STATUSES,
  REMINDER_TITLE_MAX,
  RowProjectIdSchema,
  RowTaskIdSchema,
  RowTextSchema,
  rowTitleSchema,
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
const catchUpSchema = v.picklist(DUTY_CATCH_UP);
const dutyStatusSchema = v.picklist(DUTY_STATUSES);
/** A reminder's own text; null shows the task's title. */
const reminderTitleSchema = v.nullable(rowTitleSchema(REMINDER_TITLE_MAX));

export const IntentSchema = v.variant('kind', [
  v.object({ kind: v.literal('task.create'), id: RowTaskIdSchema, title: titleSchema, notes: ntext, kickoffNote: ntext, taskType: TaskTypeSchema }),
  v.object({ kind: v.literal('task.content'), id: RowTaskIdSchema, title: v.optional(titleSchema), notes: v.optional(ntext), kickoffNote: v.optional(ntext), sessionLog: v.optional(ntext) }),
  v.object({ kind: v.literal('task.type'), id: RowTaskIdSchema, taskType: TaskTypeSchema }),
  v.object({ kind: v.literal('task.project'), id: RowTaskIdSchema, projectId: nprojectId }),
  // `recurrence` is retired: only present on ops queued by an older build. buildEnvelope refuses these so they are retained for review instead of silently becoming a due-date edit.
  v.object({ kind: v.literal('task.schedule'), id: RowTaskIdSchema, dueDate: v.optional(ndueDate), dueAllDay: v.optional(v.nullable(v.boolean())), recurrence: v.optional(v.nullable(v.string())) }),
  v.object({ kind: v.literal('task.defer'), id: RowTaskIdSchema, defer: v.variant('kind', [v.object({ kind: v.literal('none') }), v.object({ kind: v.literal('someday') }), v.object({ kind: v.literal('until'), until: MinuteInstantSchema })]) }),
  v.object({ kind: v.literal('task.focus'), id: RowTaskIdSchema, focusedUntil: nminute }),
  v.object({ kind: v.literal('task.reopen'), id: RowTaskIdSchema }),
  v.object({ kind: v.literal('task.complete'), id: RowTaskIdSchema, successorId: v.nullable(RowTaskIdSchema) }),
  v.object({ kind: v.literal('task.delete'), id: RowTaskIdSchema }),
  v.object({ kind: v.literal('link.add'), from: RowTaskIdSchema, to: RowTaskIdSchema, linkType: LinkTypeSchema }),
  v.object({ kind: v.literal('link.remove'), from: RowTaskIdSchema, to: RowTaskIdSchema, linkType: LinkTypeSchema }),
  /** Start a routine (`duty.create`). `replaces` names the routine a "Change schedule" ended just before, so a refused end holds this create back instead of leaving two running. */
  v.object({ kind: v.literal('duty.create'), id: DutyIdSchema, title: titleSchema, notes: ntext, kickoffNote: ntext, taskType: TaskTypeSchema, projectId: nprojectId,
    catchUp: catchUpSchema, rrule: SeriesRruleSchema, dtstart: MinuteInstantSchema, timezone: v.nullable(TimezoneSchema), replaces: v.optional(DutyIdSchema) }),
  /** Rewrite a routine's template for occurrences still to come (`duty.content.set`); its kickoff note and project are kept as the server has them. */
  v.object({ kind: v.literal('duty.content'), id: DutyIdSchema, title: titleSchema, notes: ntext, taskType: TaskTypeSchema, catchUp: catchUpSchema }),
  v.object({ kind: v.literal('duty.status'), id: DutyIdSchema, status: dutyStatusSchema }),
  v.object({ kind: v.literal('reminder.create'), id: ReminderIdSchema, taskId: RowTaskIdSchema, title: reminderTitleSchema, trigger: ReminderTriggerSchema }),
  /** Move a reminder (`reminder.trigger.set`); its past-due policy and expiry are kept as the server has them. */
  v.object({ kind: v.literal('reminder.trigger'), id: ReminderIdSchema, trigger: ReminderTriggerSchema }),
  /** Reword a reminder (`reminder.content.set`); its notes are kept as the server has them. */
  v.object({ kind: v.literal('reminder.title'), id: ReminderIdSchema, title: reminderTitleSchema }),
  v.object({ kind: v.literal('reminder.status'), id: ReminderIdSchema, status: v.picklist(['active', 'cancelled']) }),
  v.object({ kind: v.literal('reminder.acknowledge'), id: ReminderIdSchema }),
  /** Give the workspace its first planning settings, for its time zone. Never changes settings that exist. */
  v.object({ kind: v.literal('planning.zone'), timezone: TimezoneSchema }),
]);

export type Intent = v.InferOutput<typeof IntentSchema>;

export type DutyIntent = Extract<Intent, { kind: 'duty.create' | 'duty.content' | 'duty.status' }>;
export const isDutyIntent = (intent: Intent): intent is DutyIntent => intent.kind.startsWith('duty.');
export type ReminderIntent = Extract<Intent, { kind: `reminder.${string}` }>;
export const isReminderIntent = (intent: Intent): intent is ReminderIntent => intent.kind.startsWith('reminder.');
/** A create has no revision to guard against: its identity has never existed. */
export const isCreateIntent = (intent: Intent): boolean =>
  intent.kind === 'task.create' || intent.kind === 'duty.create' || intent.kind === 'reminder.create' || intent.kind === 'planning.zone';

/** The task, routine or reminder an entity-scoped intent writes, or null for link and planning intents. */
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
  if (isDutyIntent(intent)) return [`duty:${intent.id}`];
  if (isReminderIntent(intent)) return [`reminder:${intent.id}`];
  return [`task:${intent.id}`, ...(intent.kind === 'task.complete' && intent.successorId ? [`task:${intent.successorId}`] : [])];
}

/**
 * Identities whose refusal must hold this intent back: what it writes, plus a routine it replaces. Kept apart from
 * `intentWrites` because a replacing create does not advance the old routine's revision.
 */
export function intentHeldBy(intent: Intent): string[] {
  return intent.kind === 'duty.create' && intent.replaces ? [...intentWrites(intent), `duty:${intent.replaces}`] : intentWrites(intent);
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
  if (differs('project_id')) out.push({ kind: 'task.project', id: task.id, projectId: patch.project_id ?? null });

  if (differs('due_date') || differs('due_all_day')) {
    const schedule: Extract<Intent, { kind: 'task.schedule' }> = { kind: 'task.schedule', id: task.id };
    if ('due_date' in patch) schedule.dueDate = patch.due_date ?? null;
    if ('due_all_day' in patch) schedule.dueAllDay = patch.due_all_day ?? null;
    out.push(schedule);
  }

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
  switch (intent.kind) {
    case 'task.content':
      return { ...touched,
        ...(intent.title !== undefined ? { title: intent.title } : {}),
        ...(intent.notes !== undefined ? { notes: intent.notes } : {}),
        ...(intent.kickoffNote !== undefined ? { kickoff_note: intent.kickoffNote } : {}),
        ...(intent.sessionLog !== undefined ? { session_log: intent.sessionLog } : {}) };
    case 'task.type': return { ...touched, task_type: intent.taskType };
    case 'task.project': return { ...touched, project_id: intent.projectId };
    case 'task.schedule':
      return { ...touched,
        ...(intent.dueDate !== undefined ? { due_date: intent.dueDate } : {}),
        ...(intent.dueAllDay !== undefined ? { due_all_day: intent.dueAllDay } : {}) };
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
    case 'task.project': return 'Move task to a project';
    case 'task.schedule': return 'Change due date';
    case 'task.defer': return 'Defer a task';
    case 'task.focus': return 'Focus a task';
    case 'task.reopen': return 'Reopen a task';
    case 'task.complete': return 'Complete a task';
    case 'task.delete': return 'Delete a task';
    case 'link.add': return `Link tasks (${intent.linkType})`;
    case 'link.remove': return `Unlink tasks (${intent.linkType})`;
    case 'duty.create': return intent.replaces ? `Restart routine “${intent.title}” on a new schedule` : `Start routine “${intent.title}”`;
    case 'duty.content': return `Edit routine “${intent.title}”`;
    case 'duty.status': return intent.status === 'ended' ? 'End a routine' : intent.status === 'paused' ? 'Pause a routine' : 'Resume a routine';
    case 'reminder.create': return intent.title ? `Set reminder “${intent.title}”` : 'Set a reminder';
    case 'reminder.trigger': return 'Move a reminder';
    case 'reminder.title': return 'Reword a reminder';
    case 'reminder.status': return intent.status === 'cancelled' ? 'Remove a reminder' : 'Resume a reminder';
    case 'reminder.acknowledge': return 'Dismiss a reminder';
    case 'planning.zone': return `Set the workspace time zone to ${intent.timezone}`;
  }
}
