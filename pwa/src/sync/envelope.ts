import type { Duty, Reminder, SavedFilter, Tag, Task } from '../types';
import type { Result } from '@shared/result';
import { err, ok } from '@shared/result';
import { readStoredQuery } from '@shared/taskQuery';
import { parseTemporalPointText } from '@shared/temporal';
import type { ValidationError } from '@shared/parse';
import { parseCommandEnvelope, type CommandEnvelope } from '@shared/wire/commands';
import type { PendingOp } from '../api/pendingOps';
import { withTags, tagIdsOf } from '@shared/tags';
import { isProjectIntent, linkEndpoints } from './intent';

export type CommandOp = Extract<PendingOp, { op: 'command' }>;

/** What the server said about the target right before sending: its row, and the aggregate revision. */
export interface BuildContext {
  /** Current server row of the task the intent writes (null when it does not exist, e.g. a create). */
  row: Task | null;
  structuralRevision: number;
  /** Current revision of the project a task is being moved into, or a routine's template names, when relevant. */
  projectRevision: number | null;
  /** Current revision of the parent task or project the intent names, when relevant. */
  parentRevision?: number | null;
  /** Current server row of the routine a duty intent writes (null when it does not exist, e.g. a create). */
  duty?: Duty | null;
  /** Current server row of the reminder a reminder intent writes (null when it does not exist, e.g. a create). */
  reminder?: Reminder | null;
  /** Current server row of the tag a tag intent writes (null when it does not exist, e.g. a create). */
  tag?: Tag | null;
  /** Current server row of the saved filter an edit writes. */
  filter?: SavedFilter | null;
}

const missingBase = (): Result<CommandEnvelope, ValidationError[]> => err([{ path: ['base'], code: 'missing_base', message: 'This command has no base revision to guard against.' }]);
const missingRow = (id: string): Result<CommandEnvelope, ValidationError[]> => err([{ path: ['intent', 'id'], code: 'task_missing', message: `Task ${id} does not exist on the server.` }]);

/**
 * Turn a queued intent into the server's command envelope, filling in the guards at send time:
 * the entity revision it was made against (`op.base`, the conflict signal), the current aggregate
 * revision (a graph change elsewhere should not fail an unrelated create), and the current row for
 * commands that replace several fields at once. The result is parsed with the shared envelope
 * schema, so anything the server would reject on shape fails here without a request.
 */
export function buildEnvelope(op: CommandOp, ctx: BuildContext): Result<CommandEnvelope, ValidationError[]> {
  const { intent, base } = op;
  const S = ctx.structuralRevision;
  const wrap = (command: Record<string, unknown>) => parseCommandEnvelope({ contractVersion: 2, commandId: op.commandId, actor: 'user', commands: [command] });
  const project = (id: string | null) => (id === null ? null : { id, expectedRevision: ctx.projectRevision ?? 0 });
  const parent = (id: string | null) => (id === null ? null : { id, expectedRevision: ctx.parentRevision ?? 0 });
  // An empty list is left out, which every version of the worker reads the same way.
  const affected = 'affected' in intent && intent.affected?.length ? { affected: intent.affected } : {};
  if (intent.kind === 'task.create') {
    // A step takes its project from its parent.
    const place = intent.parentId ? { project: null, parent: parent(intent.parentId), position: intent.position ?? null } : { project: project(intent.projectId ?? null) };
    return wrap({ kind: 'task.create', id: intent.id, expectedRevision: null, expectedStructuralRevision: S,
      values: { title: intent.title, notes: intent.notes, kickoffNote: intent.kickoffNote, taskType: intent.taskType, ...place } });
  }
  if (intent.kind === 'project.create') {
    return wrap({ kind: 'project.create', id: intent.id, expectedRevision: null, expectedStructuralRevision: S,
      values: { title: intent.title, parent: parent(intent.parentId), position: intent.position } });
  }
  const planning = (from: { priority?: unknown; estimateMinutes?: unknown; tagIds?: unknown; steps?: unknown; leadDays?: unknown }) => ({
    ...(from.priority === undefined ? {} : { priority: from.priority }),
    ...(from.estimateMinutes === undefined ? {} : { estimateMinutes: from.estimateMinutes }),
    ...(from.tagIds === undefined ? {} : { tagIds: from.tagIds }),
    ...(from.steps === undefined ? {} : { steps: from.steps }),
    ...(from.leadDays === undefined ? {} : { leadDays: from.leadDays }),
  });
  if (intent.kind === 'tag.create') {
    return wrap({ kind: 'tag.create', id: intent.id, expectedRevision: null, expectedStructuralRevision: S, values: { title: intent.title, position: null } });
  }
  if (intent.kind === 'duty.create') {
    return wrap({ kind: 'duty.create', id: intent.id, expectedRevision: null, expectedStructuralRevision: S,
      values: { title: intent.title, notes: intent.notes, kickoffNote: intent.kickoffNote, taskType: intent.taskType, project: project(intent.projectId),
        catchUp: intent.catchUp, schedule: { rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone }, ...planning(intent) } });
  }
  if (intent.kind === 'link.add') {
    // A link identity never seen before has no revision to guard (null); a tombstone has one.
    const [from, to] = linkEndpoints(intent);
    return wrap({ kind: 'link.add', from, to, linkType: intent.linkType, expectedRevision: base, expectedStructuralRevision: S });
  }
  if (intent.kind === 'reminder.create') {
    // A reminder that syncs after its time still rings: late beats never.
    return wrap({ kind: 'reminder.create', id: intent.id, expectedRevision: null, expectedStructuralRevision: S,
      values: { title: intent.title, notes: null, taskId: intent.taskId, trigger: intent.trigger, pastDue: 'send_now' } });
  }
  if (intent.kind === 'planning.zone') {
    return wrap({ kind: 'planning.set', expectedRevision: null, values: { timezone: intent.timezone, workingHours: [], bufferMinutes: 0 } });
  }
  if (intent.kind === 'filter.create') {
    return wrap({ kind: 'filter.set', id: intent.id, expectedRevision: null, values: { title: intent.title, position: intent.position, query: intent.query } });
  }
  if (base === null) return missingBase();
  if (intent.kind === 'link.remove') {
    return wrap({ kind: 'link.remove', from: intent.from, to: intent.to, linkType: intent.linkType, expectedRevision: base, expectedStructuralRevision: S });
  }
  if (isProjectIntent(intent)) {
    const target = { id: intent.id, expectedRevision: base };
    switch (intent.kind) {
      case 'project.title': return wrap({ kind: 'project.content.set', ...target, values: { title: intent.title } });
      case 'project.status': return wrap({ kind: intent.status === 'archived' ? 'project.archive' : 'project.reopen', ...target });
      case 'project.parent':
        return wrap({ kind: 'project.parent.set', ...target, expectedStructuralRevision: S, parent: parent(intent.parentId), position: intent.position });
      case 'project.delete': return wrap({ kind: 'project.delete', ...target, expectedStructuralRevision: S, ...affected });
    }
  }
  if (intent.kind === 'duty.status') return wrap({ kind: 'duty.status.set', id: intent.id, expectedRevision: base, status: intent.status });
  if (intent.kind === 'duty.next') return wrap({ kind: 'duty.next.set', id: intent.id, expectedRevision: base, notBefore: intent.notBefore });
  if (intent.kind === 'duty.start') return wrap({ kind: 'duty.occurrence.start', id: intent.id, expectedRevision: base, occurrenceAt: intent.occurrenceAt, taskId: intent.taskId });
  if (intent.kind === 'duty.content') {
    const duty = ctx.duty ?? null;
    if (duty === null) return err([{ path: ['intent', 'id'], code: 'duty_missing', message: `Routine ${intent.id} does not exist on the server.` }]);
    return wrap({ kind: 'duty.content.set', id: intent.id, expectedRevision: base, values: { title: intent.title, notes: intent.notes,
      kickoffNote: duty.kickoff_note, taskType: intent.taskType, project: project(duty.project_id), catchUp: intent.catchUp, ...planning(intent) } });
  }
  if (intent.kind === 'tag.delete') {
    return wrap({ kind: 'tag.delete', id: intent.id, expectedRevision: base, expectedStructuralRevision: S, affected: intent.affected });
  }
  if (intent.kind === 'tag.title') {
    const tag = ctx.tag ?? null;
    if (tag === null) return err([{ path: ['intent', 'id'], code: 'tag_missing', message: `Tag ${intent.id} does not exist on the server.` }]);
    return wrap({ kind: 'tag.content.set', id: intent.id, expectedRevision: base, values: { title: intent.title, position: tag.position } });
  }
  if (intent.kind === 'reminder.status') return wrap({ kind: 'reminder.status.set', id: intent.id, expectedRevision: base, status: intent.status });
  if (intent.kind === 'reminder.acknowledge') return wrap({ kind: 'reminder.acknowledge', id: intent.id, expectedRevision: base });
  if (intent.kind === 'reminder.trigger' || intent.kind === 'reminder.title') {
    const reminder = ctx.reminder ?? null;
    if (reminder === null) return err([{ path: ['intent', 'id'], code: 'reminder_missing', message: `Reminder ${intent.id} does not exist on the server.` }]);
    return intent.kind === 'reminder.title'
      ? wrap({ kind: 'reminder.content.set', id: intent.id, expectedRevision: base, values: { title: intent.title, notes: reminder.notes } })
      : wrap({ kind: 'reminder.trigger.set', id: intent.id, expectedRevision: base,
        values: { trigger: intent.trigger, pastDue: reminder.past_due, expiresAfterMinutes: reminder.expires_after_minutes } });
  }
  if (intent.kind === 'filter.delete') return wrap({ kind: 'filter.delete', id: intent.id, expectedRevision: base });
  if (intent.kind === 'filter.edit') {
    const filter = ctx.filter ?? null;
    if (filter === null) return err([{ path: ['intent', 'id'], code: 'filter_missing', message: `Saved filter ${intent.id} does not exist on the server.` }]);
    // The command replaces all three. A query from a newer app can't be sent back as it is, so then the edit is refused.
    const query = intent.query !== undefined ? ok(intent.query) : readStoredQuery(filter.query_json);
    if (!query.ok) return err([{ path: ['intent'], code: 'unreadable_query', message: "This version of the app can't read that filter, so it wasn't changed. Reload to update." }]);
    return wrap({ kind: 'filter.set', id: intent.id, expectedRevision: base,
      values: { title: intent.title ?? filter.title, position: intent.position !== undefined ? intent.position : filter.position, query: query.value } });
  }
  const row = ctx.row;
  if (row === null) return missingRow(intent.id);
  const id = intent.id;
  switch (intent.kind) {
    case 'task.content':
      return wrap({ kind: 'task.content.set', id, expectedRevision: base, values: {
        title: intent.title ?? row.title, notes: intent.notes !== undefined ? intent.notes : row.notes,
        kickoffNote: intent.kickoffNote !== undefined ? intent.kickoffNote : row.kickoff_note,
        sessionLog: intent.sessionLog !== undefined ? intent.sessionLog : row.session_log } });
    case 'task.type': return wrap({ kind: 'task.type.set', id, expectedRevision: base, taskType: intent.taskType });
    case 'task.priority': return wrap({ kind: 'task.priority.set', id, expectedRevision: base, priority: intent.priority });
    case 'task.estimate': return wrap({ kind: 'task.estimate.set', id, expectedRevision: base, estimateMinutes: intent.estimateMinutes });
    case 'task.tags': return wrap({ kind: 'task.tags.set', id, expectedRevision: base, tagIds: tagIdsOf({ tag_ids: withTags(row, intent.add, intent.remove) }) });
    case 'task.project':
      return wrap({ kind: 'task.project.set', id, expectedRevision: base, expectedStructuralRevision: S,
        project: project(intent.projectId), ...affected });
    case 'task.parent':
      return wrap({ kind: 'task.parent.set', id, expectedRevision: base, expectedStructuralRevision: S,
        parent: parent(intent.parentId), position: intent.parentId === null ? null : intent.position });
    case 'task.dates': {
      // The command replaces both dates, so the one not being changed goes along as the server has it.
      const point = (text: string | null) => {
        if (text === null) return ok(null);
        const parsed = parseTemporalPointText(text);
        return parsed.ok ? parsed : err([{ path: ['intent'], code: 'unreadable_date', message: "One of the task's dates couldn't be read, so its dates weren't changed." }]);
      };
      const availableFrom = point(intent.availableFrom === undefined ? row.available_from : intent.availableFrom);
      if (!availableFrom.ok) return availableFrom;
      const deadline = point(intent.deadline === undefined ? row.deadline : intent.deadline);
      if (!deadline.ok) return deadline;
      return wrap({ kind: 'task.dates.set', id, expectedRevision: base, values: { availableFrom: availableFrom.value, deadline: deadline.value } });
    }
    case 'task.schedule':
      // An op queued by an older build may still carry a recurrence edit. It can no longer be sent, and
      // dropping it would acknowledge a different edit, so refuse it and let it be retained for review.
      if (intent.recurrence !== undefined) return err([{ path: ['intent', 'recurrence'], code: 'recurrence_retired', message: 'Task recurrence is no longer editable. Create a repeating series (duty) instead.' }]);
      return wrap({ kind: 'task.due.set', id, expectedRevision: base, values: {
        dueDate: intent.dueDate !== undefined ? intent.dueDate : row.due_date,
        dueAllDay: intent.dueAllDay !== undefined ? intent.dueAllDay : row.due_all_day } });
    case 'task.defer': return wrap({ kind: 'task.defer.set', id, expectedRevision: base, defer: intent.defer });
    case 'task.focus': return wrap({ kind: 'task.focus.set', id, expectedRevision: base, focusedUntil: intent.focusedUntil });
    case 'task.reopen': return wrap({ kind: 'task.reopen', id, expectedRevision: base });
    case 'task.complete':
      return wrap({ kind: 'task.complete', id, expectedRevision: base, expectedStructuralRevision: S, successor: null });
    case 'task.delete': return wrap({ kind: 'task.delete', id, expectedRevision: base, expectedStructuralRevision: S });
  }
}
