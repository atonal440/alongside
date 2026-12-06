import type { Task, TaskLink, Project, Duty } from '../types';
import type { IsoDateTime, NonEmptyString } from '@shared/parse';
import type { PendingOp } from '../api/pendingOps';
import { applyComplete, applyUpdate, newLocalTask, subtasksOf, type TaskUpdatePatch } from '../domain/taskMutations';
import type { CanonicalWorkspace } from './canonical';
import { applyIntentToTask, isDutyIntent, type DutyIntent } from './intent';
import { firstOccurrence, type Schedule } from '../domain/routines';

/**
 * What the user sees: the canonical workspace with the ordered pending-op queue
 * replayed on top. Pure and total — the canonical store and queue are never
 * mutated, and an op that no longer applies is reported, not dropped or thrown.
 */
export type OverlayOutcome =
  | { kind: 'applied' }
  | { kind: 'skipped'; reason: 'task_missing' | 'task_exists' | 'duty_missing' | 'duty_exists' | 'invalid' | 'link_exists' | 'link_missing' | 'endpoint_missing'; message: string };

export interface OverlayView {
  tasks: Task[];
  projects: Project[];
  links: TaskLink[];
  /** Routines (duties), ended ones included. */
  duties: Duty[];
  /** One entry per input op, in queue order. */
  outcomes: OverlayOutcome[];
}

const linkKey = (l: { from_task_id: string; to_task_id: string; link_type: string }) => `${l.from_task_id}\n${l.to_task_id}\n${l.link_type}`;
const skipped = (reason: Extract<OverlayOutcome, { kind: 'skipped' }>['reason'], message: string): OverlayOutcome => ({ kind: 'skipped', reason, message });

export function overlayPendingOps(base: Pick<CanonicalWorkspace, 'entities'>, ops: readonly PendingOp[]): OverlayView {
  const tasks = new Map<string, Task>();
  const links = new Map<string, TaskLink>();
  const projects: Project[] = [];
  const duties = new Map<string, Duty>();
  for (const image of base.entities.values()) {
    if (image.row === null) continue;
    if (image.entity === 'task') tasks.set(image.key, image.row);
    else if (image.entity === 'link') links.set(linkKey(image.row), image.row);
    else if (image.entity === 'project') projects.push(image.row);
    else if (image.entity === 'duty') duties.set(image.key, image.row as Duty);
  }

  const outcomes = ops.map((op): OverlayOutcome => {
    const at = op.created_at as IsoDateTime;
    switch (op.op) {
      case 'task.create': {
        if (tasks.has(op.localId)) return skipped('task_exists', `Task ${op.localId} already exists.`);
        const { body } = op;
        tasks.set(op.localId, {
          ...newLocalTask(body.title as NonEmptyString<200>, at, op.localId),
          notes: body.notes ?? null,
          due_date: body.due_date ?? null,
          due_all_day: body.due_date ? (body.due_all_day ?? null) : null,
          recurrence: body.recurrence ?? null,
          task_type: body.task_type ?? 'action',
          project_id: body.project_id ?? null,
          kickoff_note: body.kickoff_note ?? null,
        } as Task);
        return { kind: 'applied' };
      }
      case 'task.update': {
        const task = tasks.get(op.taskId);
        if (!task) return skipped('task_missing', `Task ${op.taskId} is not in the workspace.`);
        const result = applyUpdate(task, op.body as TaskUpdatePatch, at);
        if (!result.ok) return skipped('invalid', result.error.message);
        tasks.set(op.taskId, result.value.task);
        return { kind: 'applied' };
      }
      case 'task.complete': {
        const task = tasks.get(op.taskId);
        if (!task) return skipped('task_missing', `Task ${op.taskId} is not in the workspace.`);
        if (subtasksOf([...tasks.values()], op.taskId).some(child => child.status === 'pending')) return skipped('invalid', 'Complete the open subtasks first.');
        const result = applyComplete(task, at);
        if (!result.ok) return skipped('invalid', result.error.message);
        tasks.set(op.taskId, result.value.task);
        return { kind: 'applied' };
      }
      case 'task.delete': {
        if (subtasksOf([...tasks.values()], op.taskId).length > 0) return skipped('invalid', 'This task has subtasks; delete or detach them first.');
        if (!tasks.delete(op.taskId)) return skipped('task_missing', `Task ${op.taskId} is not in the workspace.`);
        for (const [key, link] of links) if (link.from_task_id === op.taskId || link.to_task_id === op.taskId) links.delete(key);
        return { kind: 'applied' };
      }
      case 'link.create': {
        const { from_task_id: from, to_task_id: to } = op.body;
        if (!tasks.has(from) || !tasks.has(to)) return skipped('endpoint_missing', 'A linked task is not in the workspace.');
        if (links.has(linkKey(op.body))) return skipped('link_exists', 'The link already exists.');
        links.set(linkKey(op.body), op.body as TaskLink);
        return { kind: 'applied' };
      }
      case 'link.delete':
        return links.delete(linkKey(op.body)) ? { kind: 'applied' } : skipped('link_missing', 'The link is not in the workspace.');
      case 'command': {
        const intent = op.intent;
        if (isDutyIntent(intent)) return applyDutyIntent(duties, intent, at);
        if (intent.kind === 'link.add') {
          if (!tasks.has(intent.from) || !tasks.has(intent.to)) return skipped('endpoint_missing', 'A linked task is not in the workspace.');
          const link: TaskLink = { from_task_id: intent.from, to_task_id: intent.to, link_type: intent.linkType };
          if (links.has(linkKey(link))) return skipped('link_exists', 'The link already exists.');
          links.set(linkKey(link), link);
          return { kind: 'applied' };
        }
        if (intent.kind === 'link.remove') {
          return links.delete(linkKey({ from_task_id: intent.from, to_task_id: intent.to, link_type: intent.linkType })) ? { kind: 'applied' } : skipped('link_missing', 'The link is not in the workspace.');
        }
        if (intent.kind === 'task.create') {
          if (tasks.has(intent.id)) return skipped('task_exists', `Task ${intent.id} already exists.`);
          tasks.set(intent.id, { ...newLocalTask(intent.title as NonEmptyString<200>, at, intent.id), notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType } as Task);
          return { kind: 'applied' };
        }
        const task = tasks.get(intent.id);
        if (!task) return skipped('task_missing', `Task ${intent.id} is not in the workspace.`);
        if (intent.kind === 'task.delete') {
          if (subtasksOf([...tasks.values()], intent.id).length > 0) return skipped('invalid', 'This task has subtasks; delete or detach them first.');
          tasks.delete(intent.id);
          for (const [key, link] of links) if (link.from_task_id === intent.id || link.to_task_id === intent.id) links.delete(key);
          return { kind: 'applied' };
        }
        if (intent.kind === 'task.complete' && subtasksOf([...tasks.values()], intent.id).some(child => child.status === 'pending')) return skipped('invalid', 'Complete the open subtasks first.');
        tasks.set(intent.id, applyIntentToTask(task, intent, at));
        return { kind: 'applied' };
      }
    }
  });

  return { tasks: [...tasks.values()], projects, links: [...links.values()], duties: [...duties.values()], outcomes };
}

/**
 * Replay a routine command as the worker would. A new routine's next occurrence is computed with the same
 * series engine the worker uses, so it lists in the right place before the server has answered.
 */
function applyDutyIntent(duties: Map<string, Duty>, intent: DutyIntent, at: IsoDateTime): OverlayOutcome {
  if (intent.kind === 'duty.create') {
    if (duties.has(intent.id)) return skipped('duty_exists', `Routine ${intent.id} already exists.`);
    const schedule = { rrule: intent.rrule, dtstart: intent.dtstart as IsoDateTime, timezone: intent.timezone as Schedule['timezone'] };
    duties.set(intent.id, {
      id: intent.id, title: intent.title, notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType,
      project_id: intent.projectId, rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone, status: 'active',
      catch_up: intent.catchUp, last_spawned_at: null, next_occurrence_at: firstOccurrence(schedule), created_at: at, updated_at: at,
    } as Duty);
    return { kind: 'applied' };
  }
  const duty = duties.get(intent.id);
  if (!duty) return skipped('duty_missing', `Routine ${intent.id} is not in the workspace.`);
  if (duty.status === 'ended') return skipped('invalid', 'That routine has ended.');
  if (intent.kind === 'duty.content') {
    duties.set(intent.id, { ...duty, title: intent.title, notes: intent.notes, task_type: intent.taskType, catch_up: intent.catchUp, updated_at: at } as Duty);
    return { kind: 'applied' };
  }
  if (intent.status === duty.status) return skipped('invalid', `That routine is already ${duty.status}.`);
  duties.set(intent.id, { ...duty, status: intent.status, ...(intent.status === 'ended' ? { next_occurrence_at: null } : {}), updated_at: at } as Duty);
  return { kind: 'applied' };
}
