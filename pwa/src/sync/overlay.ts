import type { Task, TaskLink, Project, Duty, Reminder, SavedFilter, Tag } from '../types';
import type { IsoDateTime, Timezone } from '@shared/parse';
import { archivedBy } from '@shared/readiness';
import { subtreeIds } from '@shared/hierarchy';
import { taskQueryText } from '@shared/taskQuery';
import { REMINDER_DEFAULT_EXPIRY_MINUTES, reminderTriggerText } from '@shared/reminders';
import { tagIdsOf, tagTitleKey, withTags } from '@shared/tags';
import { dutyStepsText, EMPTY_DUTY_TEMPLATE_FIELDS } from '@shared/dutyTemplate';
import { setDue } from '@shared/domain/dutySet';
import { EMPTY_PLANNING_FIELDS, tagIdsText } from '@shared/wire/rows';
import type { PendingOp } from '../api/pendingOps';
import { newLocalTask, subtasksOf } from '../domain/taskMutations';
import type { CanonicalWorkspace } from './canonical';
import { applyIntentToTask, isDutyIntent, isFilterIntent, isProjectIntent, isReminderIntent, isTagIntent, linkEndpoints, type DutyIntent, type FilterIntent, type ProjectIntent, type ReminderIntent, type TagIntent } from './intent';
import { firstOccurrence } from '../domain/routines';

/**
 * What the user sees: the canonical workspace with the ordered pending-op queue
 * replayed on top. Pure and total — the canonical store and queue are never
 * mutated, and an op that no longer applies is reported, not dropped or thrown.
 */
export type OverlayOutcome =
  | { kind: 'applied' }
  | { kind: 'skipped'; reason: 'task_missing' | 'task_exists' | 'project_missing' | 'project_exists' | 'duty_missing' | 'duty_exists' | 'reminder_missing' | 'reminder_exists' | 'tag_missing' | 'tag_exists' | 'filter_missing' | 'filter_exists' | 'invalid' | 'link_exists' | 'link_missing' | 'endpoint_missing'; message: string };

export interface OverlayView {
  tasks: Task[];
  projects: Project[];
  links: TaskLink[];
  /** Routines (duties), ended ones included. */
  duties: Duty[];
  /** Reminders, acknowledged and cancelled ones included. */
  reminders: Reminder[];
  tags: Tag[];
  filters: SavedFilter[];
  /** The workspace's time zone, which all-day dates are read in; null until it is set. */
  planningZone: Timezone | null;
  /** One entry per input op, in queue order. */
  outcomes: OverlayOutcome[];
}

const linkKey = (l: { from_task_id: string; to_task_id: string; link_type: string }) => `${l.from_task_id}\n${l.to_task_id}\n${l.link_type}`;
const skipped = (reason: Extract<OverlayOutcome, { kind: 'skipped' }>['reason'], message: string): OverlayOutcome => ({ kind: 'skipped', reason, message });

export function overlayPendingOps(base: Pick<CanonicalWorkspace, 'entities'>, ops: readonly PendingOp[]): OverlayView {
  const tasks = new Map<string, Task>();
  const links = new Map<string, TaskLink>();
  const projects = new Map<string, Project>();
  const duties = new Map<string, Duty>();
  const reminders = new Map<string, Reminder>();
  const tags = new Map<string, Tag>();
  const filters = new Map<string, SavedFilter>();
  let planningZone: Timezone | null = null;
  for (const image of base.entities.values()) {
    if (image.row === null) continue;
    if (image.entity === 'task') tasks.set(image.key, image.row);
    else if (image.entity === 'link') links.set(linkKey(image.row), image.row);
    else if (image.entity === 'project') projects.set(image.key, image.row);
    else if (image.entity === 'duty') duties.set(image.key, image.row);
    else if (image.entity === 'reminder') reminders.set(image.key, image.row);
    else if (image.entity === 'tag') tags.set(image.key, image.row);
    else if (image.entity === 'filter') filters.set(image.key, image.row);
    else if (image.entity === 'planning_settings') planningZone = image.row.timezone;
  }

  const outcomes = ops.map((op): OverlayOutcome => {
    const at = op.created_at;
    const { intent } = op;
    if (isDutyIntent(intent)) return applyDutyIntent(duties, tasks, intent, at);
    if (isProjectIntent(intent)) return applyProjectIntent(projects, tasks, duties, intent, at);
    if (isReminderIntent(intent)) return applyReminderIntent(reminders, tasks, intent, at);
    if (isTagIntent(intent)) return applyTagIntent(tags, tasks, duties, intent, at);
    if (isFilterIntent(intent)) return applyFilterIntent(filters, intent, at);
    if (intent.kind === 'planning.zone') {
      if (planningZone !== null) return skipped('invalid', 'The workspace already has a time zone.');
      planningZone = intent.timezone;
      return { kind: 'applied' };
    }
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
      // Shown even when its project or parent is gone here: the server decides, and a refusal says so.
      const parent = tasks.get(intent.parentId ?? '');
      tasks.set(intent.id, { ...newLocalTask(intent.title, at, intent.id), notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType,
        project_id: parent ? parent.project_id : projects.get(intent.projectId ?? '')?.id ?? null,
        ...(parent ? { parent_id: parent.id, position: intent.position ?? null } : {}) });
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
    if (intent.kind === 'task.project') {
      if (task.parent_id !== null) return skipped('invalid', 'A step stays in its parent’s project.');
      if (intent.projectId !== null && !projects.has(intent.projectId)) return skipped('project_missing', `Project ${intent.projectId} is not in the workspace.`);
      // The steps come along; only the task itself counts as changed.
      for (const id of subtreeIds([...tasks.values()], intent.id)) tasks.set(id, { ...tasks.get(id)!, project_id: intent.projectId });
      tasks.set(intent.id, applyIntentToTask(task, intent, at));
      return { kind: 'applied' };
    }
    if (intent.kind === 'task.parent' && intent.parentId !== null) {
      const parent = tasks.get(intent.parentId);
      if (!parent) return skipped('task_missing', `Task ${intent.parentId} is not in the workspace.`);
      if (parent.project_id !== task.project_id) return skipped('invalid', 'A step must be in the same project as its parent.');
      if (subtreeIds([...tasks.values()], intent.id).has(intent.parentId)) return skipped('invalid', 'A task cannot be under itself.');
    }
    tasks.set(intent.id, applyIntentToTask(task, intent, at));
    return { kind: 'applied' };
  });

  return { tasks: [...tasks.values()], projects: [...projects.values()], links: [...links.values()], duties: [...duties.values()], reminders: [...reminders.values()], tags: [...tags.values()], filters: [...filters.values()], planningZone, outcomes };
}

function applyFilterIntent(filters: Map<string, SavedFilter>, intent: FilterIntent, at: IsoDateTime): OverlayOutcome {
  const filter = filters.get(intent.id);
  if (intent.kind === 'filter.create') {
    if (filter) return skipped('filter_exists', `Saved filter ${intent.id} already exists.`);
    filters.set(intent.id, { id: intent.id, title: intent.title, position: intent.position, query_json: taskQueryText(intent.query), created_at: at, updated_at: at });
    return { kind: 'applied' };
  }
  if (!filter) return skipped('filter_missing', `Saved filter ${intent.id} is not in the workspace.`);
  if (intent.kind === 'filter.delete') filters.delete(intent.id);
  else {
    filters.set(intent.id, { ...filter, updated_at: at,
      ...(intent.title !== undefined ? { title: intent.title } : {}),
      ...(intent.position !== undefined ? { position: intent.position } : {}),
      ...(intent.query !== undefined ? { query_json: taskQueryText(intent.query) } : {}) });
  }
  return { kind: 'applied' };
}

/** Replay a project command as the worker would. */
function applyProjectIntent(projects: Map<string, Project>, tasks: Map<string, Task>, duties: Map<string, Duty>, intent: ProjectIntent, at: IsoDateTime): OverlayOutcome {
  if (intent.kind === 'project.create') {
    if (projects.has(intent.id)) return skipped('project_exists', `Project ${intent.id} already exists.`);
    projects.set(intent.id, { id: intent.id, title: intent.title, status: 'active',
      parent_id: projects.get(intent.parentId ?? '')?.id ?? null, position: intent.position, created_at: at, updated_at: at });
    return { kind: 'applied' };
  }
  const project = projects.get(intent.id);
  if (!project) return skipped('project_missing', `Project ${intent.id} is not in the workspace.`);
  switch (intent.kind) {
    case 'project.title':
      projects.set(intent.id, { ...project, title: intent.title, updated_at: at });
      break;
    case 'project.parent':
      if (intent.parentId !== null && !projects.has(intent.parentId)) return skipped('project_missing', `Project ${intent.parentId} is not in the workspace.`);
      if (intent.parentId !== null && subtreeIds([...projects.values()], intent.id).has(intent.parentId)) return skipped('invalid', 'A project cannot be under itself.');
      projects.set(intent.id, { ...project, parent_id: intent.parentId, position: intent.position, updated_at: at });
      break;
    case 'project.status':
      if (intent.status === project.status) return skipped('invalid', `That project is already ${project.status}.`);
      projects.set(intent.id, { ...project, status: intent.status, updated_at: at });
      break;
    case 'project.delete': {
      if ([...projects.values()].some(other => other.parent_id === intent.id)) return skipped('invalid', 'This project has subprojects; delete or move them first.');
      // What was in it is kept, and does not count as changed.
      for (const [id, task] of tasks) if (task.project_id === intent.id) tasks.set(id, { ...task, project_id: null });
      // Routines that archiving had stopped are paused, or they would restart unasked.
      const hidden = archivedBy([...projects.values()]).has(intent.id);
      for (const [id, duty] of duties) {
        if (duty.project_id === intent.id) duties.set(id, { ...duty, project_id: null, status: hidden && duty.status === 'active' ? 'paused' : duty.status });
      }
      projects.delete(intent.id);
      break;
    }
  }
  return { kind: 'applied' };
}

/**
 * Replay a routine command as the worker would. A new routine's next occurrence is computed with the same
 * series engine the worker uses, so it lists in the right place before the server has answered.
 */
function applyDutyIntent(duties: Map<string, Duty>, tasks: Map<string, Task>, intent: DutyIntent, at: IsoDateTime): OverlayOutcome {
  if (intent.kind === 'duty.create') {
    if (duties.has(intent.id)) return skipped('duty_exists', `Routine ${intent.id} already exists.`);
    const schedule = { rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone };
    duties.set(intent.id, {
      id: intent.id, title: intent.title, notes: intent.notes, kickoff_note: intent.kickoffNote, task_type: intent.taskType,
      project_id: intent.projectId, rrule: intent.rrule, dtstart: intent.dtstart, timezone: intent.timezone, status: 'active',
      catch_up: intent.catchUp, last_spawned_at: null, next_occurrence_at: firstOccurrence(schedule), created_at: at, updated_at: at, ...EMPTY_PLANNING_FIELDS, ...EMPTY_DUTY_TEMPLATE_FIELDS, ...dutyPlanning(intent),
    });
    return { kind: 'applied' };
  }
  const duty = duties.get(intent.id);
  if (!duty) return skipped('duty_missing', `Routine ${intent.id} is not in the workspace.`);
  if (intent.kind === 'duty.content') {
    duties.set(intent.id, { ...duty, title: intent.title, notes: intent.notes, task_type: intent.taskType, catch_up: intent.catchUp, updated_at: at, ...dutyPlanning(intent) });
    return { kind: 'applied' };
  }
  if (duty.status === 'ended') return skipped('invalid', 'That routine has ended.');
  if (intent.kind === 'duty.next') {
    if (intent.next !== null && intent.next === duty.next_occurrence_at) return skipped('invalid', 'That is already the next one.');
    duties.set(intent.id, { ...duty, next_occurrence_at: intent.next, updated_at: at });
    return { kind: 'applied' };
  }
  if (intent.kind === 'duty.start') {
    if (tasks.has(intent.taskId)) return skipped('task_exists', `Task ${intent.taskId} already exists.`);
    if (duty.status !== 'active' || duty.next_occurrence_at !== intent.occurrenceAt) return skipped('invalid', 'That is not the next one any more.');
    // As the worker makes it, except that it may carry a note over from the last one.
    tasks.set(intent.taskId, { ...newLocalTask(duty.title, at, intent.taskId), notes: duty.notes, kickoff_note: duty.kickoff_note, task_type: duty.task_type, project_id: duty.project_id,
      ...setDue(duty, intent.occurrenceAt), duty_id: duty.id, occurrence_at: intent.occurrenceAt,
      priority: duty.priority, estimate_minutes: duty.estimate_minutes, tag_ids: duty.tag_ids });
    duties.set(intent.id, { ...duty, next_occurrence_at: intent.next, ...(intent.ends ? { status: 'ended' as const } : {}), updated_at: at });
    return { kind: 'applied' };
  }
  if (intent.status === duty.status) return skipped('invalid', `That routine is already ${duty.status}.`);
  duties.set(intent.id, { ...duty, status: intent.status, ...(intent.status === 'ended' ? { next_occurrence_at: null } : {}), updated_at: at });
  return { kind: 'applied' };
}

const dutyPlanning = (intent: Extract<DutyIntent, { kind: 'duty.create' | 'duty.content' }>): Partial<Duty> => ({
  ...(intent.steps === undefined ? {} : { steps: dutyStepsText(intent.steps) }),
  ...(intent.leadDays === undefined ? {} : { lead_days: intent.leadDays }),
  ...(intent.priority === undefined ? {} : { priority: intent.priority }),
  ...(intent.estimateMinutes === undefined ? {} : { estimate_minutes: intent.estimateMinutes }),
  ...(intent.tagIds === undefined ? {} : { tag_ids: tagIdsText(intent.tagIds) }),
});

/** Replay a tag command as the worker would (`worker/src/domain/tagCommands.ts`). */
function applyTagIntent(tags: Map<string, Tag>, tasks: Map<string, Task>, duties: Map<string, Duty>, intent: TagIntent, at: IsoDateTime): OverlayOutcome {
  const current = tags.get(intent.id);
  if (intent.kind === 'tag.delete') {
    if (!current) return skipped('tag_missing', `Tag ${intent.id} is not in the workspace.`);
    tags.delete(intent.id);
    for (const task of tasks.values()) if (tagIdsOf(task).includes(intent.id)) tasks.set(task.id, { ...task, tag_ids: withTags(task, [], [intent.id]) });
    for (const duty of duties.values()) if (tagIdsOf(duty).includes(intent.id)) duties.set(duty.id, { ...duty, tag_ids: withTags(duty, [], [intent.id]) });
    return { kind: 'applied' };
  }
  if (intent.kind === 'tag.create' ? current : !current) {
    return current ? skipped('tag_exists', `Tag ${intent.id} already exists.`) : skipped('tag_missing', `Tag ${intent.id} is not in the workspace.`);
  }
  const taken = [...tags.values()].some(tag => tag.id !== intent.id && tagTitleKey(tag.title) === tagTitleKey(intent.title));
  // Two devices may each have made this tag. A create still shows, so what already carries the new one has a name until they are merged.
  if (taken && intent.kind === 'tag.title') return skipped('tag_exists', `There is already a tag called “${intent.title}”.`);
  tags.set(intent.id, current ? { ...current, title: intent.title, updated_at: at } : { id: intent.id, title: intent.title, position: null, created_at: at, updated_at: at });
  return { kind: 'applied' };
}

/** Replay a reminder command as the worker would (`worker/src/domain/reminderCommands.ts`). */
function applyReminderIntent(reminders: Map<string, Reminder>, tasks: ReadonlyMap<string, Task>, intent: ReminderIntent, at: IsoDateTime): OverlayOutcome {
  if (intent.kind === 'reminder.create') {
    if (reminders.has(intent.id)) return skipped('reminder_exists', `Reminder ${intent.id} already exists.`);
    if (!tasks.has(intent.taskId)) return skipped('task_missing', `Task ${intent.taskId} is not in the workspace.`);
    reminders.set(intent.id, {
      id: intent.id, title: intent.title, notes: null, task_id: intent.taskId, trigger_json: reminderTriggerText(intent.trigger), status: 'active',
      past_due: 'send_now', expires_after_minutes: REMINDER_DEFAULT_EXPIRY_MINUTES, snoozed_until: null, snoozed_fire_at: null, created_at: at, updated_at: at,
    });
    return { kind: 'applied' };
  }
  const reminder = reminders.get(intent.id);
  if (!reminder) return skipped('reminder_missing', `Reminder ${intent.id} is not in the workspace.`);
  if (reminder.status === 'cancelled') return skipped('invalid', 'That reminder was removed.');
  const unsnoozed = { snoozed_until: null, snoozed_fire_at: null };
  switch (intent.kind) {
    case 'reminder.title':
      reminders.set(intent.id, { ...reminder, title: intent.title, updated_at: at });
      break;
    case 'reminder.trigger':
      // A new time re-arms a dismissed reminder.
      reminders.set(intent.id, { ...reminder, trigger_json: reminderTriggerText(intent.trigger), ...unsnoozed,
        status: reminder.status === 'acknowledged' ? 'active' : reminder.status, updated_at: at });
      break;
    case 'reminder.status':
      if (intent.status === reminder.status) return skipped('invalid', `That reminder is already ${reminder.status}.`);
      reminders.set(intent.id, { ...reminder, status: intent.status, ...unsnoozed, updated_at: at });
      break;
    case 'reminder.acknowledge':
      if (reminder.status !== 'active') return skipped('invalid', `That reminder is ${reminder.status}.`);
      reminders.set(intent.id, { ...reminder, status: 'acknowledged', ...unsnoozed, updated_at: at });
      break;
  }
  return { kind: 'applied' };
}
