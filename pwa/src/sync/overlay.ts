import type { Task, TaskLink, Project, Duty } from '../types';
import type { IsoDateTime } from '@shared/parse';
import type { PendingOp } from '../api/pendingOps';
import { newLocalTask, subtasksOf } from '../domain/taskMutations';
import type { CanonicalWorkspace } from './canonical';
import { applyIntentToTask, isDutyIntent, linkEndpoints, type DutyIntent } from './intent';
import { firstOccurrence } from '../domain/routines';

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
    else if (image.entity === 'duty') duties.set(image.key, image.row);
  }

  const outcomes = ops.map((op): OverlayOutcome => {
    const at = op.created_at;
    const { intent } = op;
    if (isDutyIntent(intent)) return applyDutyIntent(duties, intent, at);
    if (intent.kind === 'link.add') {
      const [from, to] = linkEndpoints(intent);
      if (from === to) return skipped('invalid', 'A task cannot link to itself.');
      if (!tasks.has(from) || !tasks.has(to)) return skipped('endpoint_missing', 'A linked task is not in the workspace.');
      const link: TaskLink = { from_task_id: from, to_task_id: to, link_type: intent.linkType };
      const reversed: TaskLink = { from_task_id: to, to_task_id: from, link_type: intent.linkType };
      if (links.has(linkKey(link)) || (intent.linkType === 'related' && links.has(linkKey(reversed)))) return skipped('link_exists', 'The link already exists.');
      links.set(linkKey(link), link);
      return { kind: 'applied' };
    }
    if (intent.kind === 'link.remove') {
      return links.delete(linkKey({ from_task_id: intent.from, to_task_id: intent.to, link_type: intent.linkType }))
        ? { kind: 'applied' }
        : skipped('link_missing', 'The link is not in the workspace.');
    }
    if (intent.kind === 'task.create') {
      if (tasks.has(intent.id)) return skipped('task_exists', `Task ${intent.id} already exists.`);
      tasks.set(intent.id, { ...newLocalTask(intent.title, at, intent.id), notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType });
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
    if (intent.kind === 'task.complete' && subtasksOf([...tasks.values()], intent.id).some(child => child.status === 'pending')) {
      return skipped('invalid', 'Complete the open subtasks first.');
    }
    tasks.set(intent.id, applyIntentToTask(task, intent, at));
    return { kind: 'applied' };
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
    const schedule = { rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone };
    duties.set(intent.id, {
      id: intent.id, title: intent.title, notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType,
      project_id: intent.projectId, rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone, status: 'active',
      catch_up: intent.catchUp, last_spawned_at: null, next_occurrence_at: firstOccurrence(schedule), created_at: at, updated_at: at,
    });
    return { kind: 'applied' };
  }
  const duty = duties.get(intent.id);
  if (!duty) return skipped('duty_missing', `Routine ${intent.id} is not in the workspace.`);
  if (intent.kind === 'duty.content') {
    duties.set(intent.id, { ...duty, title: intent.title, notes: intent.notes, task_type: intent.taskType, catch_up: intent.catchUp, updated_at: at });
    return { kind: 'applied' };
  }
  if (duty.status === 'ended') return skipped('invalid', 'That routine has ended.');
  if (intent.status === duty.status) return skipped('invalid', `That routine is already ${duty.status}.`);
  duties.set(intent.id, { ...duty, status: intent.status, ...(intent.status === 'ended' ? { next_occurrence_at: null } : {}), updated_at: at });
  return { kind: 'applied' };
}
