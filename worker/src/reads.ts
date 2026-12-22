/**
 * Read tools: `find`, `get_context`, `get_history` and `describe_commands`.
 * Never write.
 */
import { PRIORITIES, type Priority, type TaskId, type Timezone } from '@shared/parse';
import { ESTIMATE_MINUTES_MAX } from '@shared/wire/rows';
import { compareTags, tagIdsOf, tagTitleKey } from '@shared/tags';
import { createReadinessIndex, deadlineBoundary, isDeferred, isFocused, readinessIndexed, readinessScoreIndexed } from '@shared/readiness';
import { resolveReminder } from '@shared/reminders';
import type { Reminder, Task } from '@shared/types';
import { parseEntityReadKey, parseLinkKey } from '@shared/wire/versions';
import { COMMAND_ENVELOPE_PROPERTIES, COMMAND_VARIANTS } from './commands';
import { CommandError } from './domain/commands';
import { invalidInput } from './domain/temporalFoundation';
import type { WorkspaceEngine } from './workspace/WorkspaceEngine';

export type ReadStore = Pick<
  WorkspaceEngine,
  | 'materializeDueDuties'
  | 'listProjects'
  | 'listTags'
  | 'listDuties'
  | 'listReminders'
  | 'listReminderFirings'
  | 'listReadyTasks'
  | 'listAllTasks'
  | 'listTasksWithAncestors'
  | 'listAllLinks'
  | 'countProjectTasks'
  | 'getPlanningSettings'
  | 'getAllPreferences'
  | 'getLinkSnapshot'
  | 'getEntitySnapshot'
  | 'getProject'
  | 'listDutyInstances'
  | 'getActionLog'
  | 'listCommandAudit'
>;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const SORTS = ['created', 'updated', 'due', 'deadline', 'readiness', 'priority'] as const;
type Sort = (typeof SORTS)[number];
const DEFAULT_ORDER: Record<Sort, 1 | -1> = { created: -1, updated: -1, due: 1, deadline: 1, readiness: -1, priority: -1 };

export const READ_TOOLS = [
  {
    name: 'find',
    description: 'Search tasks, projects, duties or reminders (recurring series; entity "duty" filters by status and project_id, newest first, ended series omitted by default; entity "reminder" filters by status and task_id, newest first, acknowledged and cancelled omitted by default, each with its resolution; entity "inbox" lists reminder firings, newest due first, filterable by outcome and reminder_id). entity "tag" lists every tag with its number of open tasks. entity "task" filters by statuses (default ["pending"], deferred tasks included), text (case-insensitive over title and notes), project_id, parent_id (a task id: its direct subtasks; null: top-level tasks only) focused (true/false), tags, priority and max_estimate_minutes; preset "ready" restricts to unblocked, non-deferred pending tasks. entity "project" filters by status (default "active"). Order is sort (created, updated, due, deadline, readiness or priority; default created) in the given order (asc or desc). Results are deterministic and page with nextCursor.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        entity: { enum: ['task', 'project', 'duty', 'reminder', 'inbox', 'tag'] },
        preset: { enum: ['ready'], description: 'Task only. Mutually exclusive with statuses.' },
        filter: {
          type: 'object', additionalProperties: false,
          properties: {
            statuses: { type: 'array', items: { enum: ['pending', 'done'] }, description: 'Task only. Defaults to ["pending"].' },
            text: { type: 'string', description: 'Task only. Matches title and notes.' },
            project_id: { type: 'string', description: 'Task only. Restrict to one project.' },
            task_id: { type: ['string', 'null'], description: 'Reminder only. A task id keeps that task\'s reminders; null keeps older ones made without a task.' },
            outcome: { enum: ['notify', 'inbox_only', 'skipped', 'missed'], description: 'Inbox only. Keep firings with this outcome.' },
            reminder_id: { type: 'string', description: 'Inbox only. Keep one reminder\'s firings.' },
            parent_id: { type: ['string', 'null'], description: 'Task only. A task id keeps its direct subtasks; null keeps top-level tasks.' },
            focused: { type: 'boolean', description: 'Task only. true keeps tasks whose focus has not expired; false keeps the others.' },
            tags: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Task or duty. Tag names or IDs; keeps what carries any of them.' },
            priority: { type: 'array', minItems: 1, items: { enum: [...PRIORITIES] }, description: 'Task or duty. Keeps these priorities.' },
            max_estimate_minutes: { type: 'integer', minimum: 1, maximum: ESTIMATE_MINUTES_MAX, description: 'Task or duty. Keeps those estimated at this many minutes or fewer; the unestimated are left out.' },
            status: { enum: ['active', 'archived', 'paused', 'ended', 'acknowledged', 'cancelled'], description: 'Project: active (default) or archived. Duty: active, paused or ended (default: active and paused). Reminder: active, paused, acknowledged or cancelled (default: active and paused).' },
          },
        },
        sort: { enum: [...SORTS], description: 'Task only. Defaults to created.' },
        order: { enum: ['asc', 'desc'], description: 'Defaults to desc for created, updated, readiness and priority, asc for due and deadline. Applies to projects too (by creation).' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Defaults to ${DEFAULT_LIMIT}.` },
        cursor: { type: 'string', description: 'The nextCursor from the previous page.' },
      },
      required: ['entity'],
    },
  },
  {
    name: 'get_context',
    description: 'Read one entity. depth 0 returns the row plus entity and structural revisions. The default depth 1 adds the neighborhood for a task (project, prerequisites, dependents, related tasks, reminders), a project (ready tasks, task counts), a duty (its project and the 20 most recent generated tasks), a reminder (its task, its resolution and its 5 most recent inbox firings) or a tag (its open tasks and its duties); tags maps the tag IDs in the result to their names; links, settings and preferences have no neighborhood.',
    inputSchema: {
      type: 'object',
      oneOf: [
        ...['task', 'project', 'duty', 'reminder', 'tag'].map(entity => ({ type: 'object', additionalProperties: false, properties: { entity: { const: entity }, id: { type: 'string' }, depth: { enum: [0, 1] } }, required: ['entity', 'id'] })),
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'link' }, from: { type: 'string' }, to: { type: 'string' }, linkType: { enum: ['blocks', 'related'] }, depth: { enum: [0, 1] } }, required: ['entity', 'from', 'to', 'linkType'] },
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'settings' }, depth: { enum: [0, 1] } }, required: ['entity'] },
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'preferences' } }, required: ['entity'] },
      ],
    },
  },
  {
    name: 'get_history',
    description: 'Recent changes, newest first: command audit (actor, reason and diffs of reliable commands) merged with any historical action-log entries. Each entry has source "command" or "action_log".',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Per source. Defaults to ${DEFAULT_LIMIT}.` } },
    },
  },
  {
    name: 'describe_commands',
    description: 'Schema, an example and the error codes for one command family accepted by preview_changes / apply_changes. Call it before building a command you have not used. Families: task, project, duty, reminder, tag, link, planning, preference.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { family: { enum: ['task', 'project', 'duty', 'reminder', 'tag', 'link', 'planning', 'preference'] } },
      required: ['family'],
    },
  },
] as const;

export const READ_TOOL_NAMES: readonly string[] = READ_TOOLS.map(tool => tool.name);

const bad = (path: string[], message: string) => new CommandError(invalidInput([{ code: 'invalid_input', path, message }]), 400);

function object(args: unknown): Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw bad([], 'Expected an input object.');
  return args as Record<string, unknown>;
}
function only(args: Record<string, unknown>, allowed: string[], path: string[] = []): void {
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw bad([...path, key], `Unknown key "${key}".`);
}
function limitOf(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) throw bad(['limit'], `limit must be an integer from 1 to ${MAX_LIMIT}.`);
  return value;
}

function orderOf(value: unknown, fallback: 1 | -1): 1 | -1 {
  if (value === undefined) return fallback;
  if (value !== 'asc' && value !== 'desc') throw bad(['order'], 'order must be "asc" or "desc".');
  return value === 'asc' ? 1 : -1;
}

type SortKey = (string | number)[];

function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    if (order !== 0) return order;
  }
  return 0;
}

function decodeCursor(cursor: string): SortKey {
  try {
    const key: unknown = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')));
    if (Array.isArray(key) && key.length > 0 && key.every(part => typeof part === 'string' || typeof part === 'number')) return key as SortKey;
  } catch { /* fall through to the error below */ }
  throw bad(['cursor'], 'cursor is not a nextCursor from a previous page; repeat the search without a cursor.');
}

function pageKeyed<T>(
  entries: { item: T; key: SortKey }[],
  limit: number,
  cursor: unknown,
  dir: 1 | -1 = 1,
  tag?: string,
): { items: T[]; nextCursor: string | null } {
  let start = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== 'string') throw bad(['cursor'], 'cursor must be a string.');
    const after = decodeCursor(cursor);
    if (tag !== undefined && after[0] !== tag) throw bad(['cursor'], 'cursor does not belong to this search; repeat the search without a cursor.');
    const shape = entries.length > 0 ? entries[0]!.key : after;
    if (after.length !== shape.length || after.some((part, i) => typeof part !== typeof shape[i])) throw bad(['cursor'], 'cursor does not belong to this search; repeat the search without a cursor.');
    start = entries.findIndex(entry => dir * compareKeys(entry.key, after) > 0);
    if (start < 0) start = entries.length;
  }
  const slice = entries.slice(start, start + limit);
  const last = slice[slice.length - 1];
  const nextCursor = last !== undefined && start + limit < entries.length
    // btoa takes Latin-1 only, and a key can hold a name in any script.
    ? btoa(JSON.stringify(last.key).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    : null;
  return { items: slice.map(entry => entry.item), nextCursor };
}

function sortAndPage<T>(
  raw: readonly T[],
  limit: number,
  cursor: unknown,
  keyOf: (item: T) => SortKey,
  dir: 1 | -1,
  tag: string,
): { items: T[]; nextCursor: string | null } {
  const entries = raw.map(item => ({ item, key: keyOf(item) }));
  entries.sort((a, b) => dir * compareKeys(a.key, b.key));
  return pageKeyed(entries, limit, cursor, dir, tag);
}

async function reminderInputs(db: ReadStore, taskIds: readonly string[]): Promise<{ tasks: Task[]; zone: Timezone | null }> {
  const [tasks, settings] = await Promise.all([
    taskIds.length > 0 ? db.listTasksWithAncestors(taskIds) : Promise.resolve([]),
    db.getPlanningSettings(),
  ]);
  return { tasks, zone: settings?.timezone ?? null };
}

const withResolution = (reminder: Reminder, tasks: readonly Task[], zone: Timezone | null) => ({
  ...reminder,
  resolution: resolveReminder(reminder, tasks, zone),
});

const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((priority, rank) => [priority, rank])) as Record<Priority, number>;

type Effort = Pick<Task, 'tag_ids' | 'priority' | 'estimate_minutes'>;
/** The tag, priority and estimate filters, which tasks and duties share. */
async function effortFilter(filter: Record<string, unknown>, db: ReadStore): Promise<(row: Effort) => boolean> {
  const { tags, priority, max_estimate_minutes: max } = filter;
  if (max !== undefined && (typeof max !== 'number' || !Number.isInteger(max) || max < 1)) throw bad(['filter', 'max_estimate_minutes'], 'max_estimate_minutes must be a whole number of minutes, 1 or more.');
  if (priority !== undefined && (!Array.isArray(priority) || priority.length === 0 || priority.some(value => !PRIORITIES.includes(value as Priority)))) {
    throw bad(['filter', 'priority'], `priority must be a non-empty list of ${PRIORITIES.join(', ')}.`);
  }
  let wanted: Set<string> | null = null;
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.length === 0 || tags.some(value => typeof value !== 'string')) throw bad(['filter', 'tags'], 'tags must be a non-empty list of tag names or IDs.');
    const live = await db.listTags();
    wanted = new Set((tags as string[]).map(value => {
      const key = tagTitleKey(value.replace(/^@/, ''));
      const tag = live.find(candidate => candidate.id === value) ?? live.find(candidate => tagTitleKey(candidate.title) === key);
      if (!tag) throw bad(['filter', 'tags'], `No tag is called "${value}"; find with entity "tag" lists them.`);
      return tag.id;
    }));
  }
  return row => (wanted === null || tagIdsOf(row).some(id => wanted.has(id)))
    && (priority === undefined || (priority as Priority[]).includes(row.priority))
    && (max === undefined || (row.estimate_minutes !== null && row.estimate_minutes <= (max as number)));
}

/** Adds `tags`, the names of the tag IDs anywhere in the result, when there are any. */
async function withTagNames<T extends object>(result: T, db: ReadStore): Promise<T & { tags?: Record<string, string> }> {
  const used = new Set<string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value !== null && typeof value === 'object') for (const [key, field] of Object.entries(value)) {
      if (key === 'tag_ids' && typeof field === 'string') tagIdsOf({ tag_ids: field }).forEach(id => used.add(id));
      else collect(field);
    }
  };
  collect(result);
  if (used.size === 0) return result;
  return { ...result, tags: Object.fromEntries((await db.listTags()).filter(tag => used.has(tag.id)).map(tag => [tag.id, tag.title])) };
}

async function find(args: Record<string, unknown>, db: ReadStore) {
  only(args, ['entity', 'preset', 'filter', 'sort', 'order', 'limit', 'cursor']);
  const limit = limitOf(args.limit);
  const filter = args.filter === undefined ? {} : object(args.filter);
  only(filter, ['statuses', 'text', 'project_id', 'parent_id', 'focused', 'status', 'task_id', 'outcome', 'reminder_id', 'tags', 'priority', 'max_estimate_minutes'], ['filter']);
  if (args.entity !== 'task' && args.entity !== 'duty') for (const key of ['tags', 'priority', 'max_estimate_minutes']) if (key in filter) throw bad(['filter', key], `${key} applies to tasks and duties only.`);
  if (args.entity !== 'reminder' && 'task_id' in filter) throw bad(['filter', 'task_id'], 'task_id applies to reminders only.');
  if (args.entity !== 'inbox') for (const key of ['outcome', 'reminder_id']) if (key in filter) throw bad(['filter', key], `${key} applies to the inbox only.`);

  if (args.entity === 'inbox') {
    if (args.preset !== undefined || args.sort !== undefined || args.order !== undefined) throw bad(['entity'], 'The inbox takes only filter.outcome, filter.reminder_id, limit and cursor; it is newest first.');
    for (const key of Object.keys(filter)) if (key !== 'outcome' && key !== 'reminder_id') throw bad(['filter', key], `${key} does not apply to the inbox.`);
    const outcome = filter.outcome;
    if (outcome !== undefined && !['notify', 'inbox_only', 'skipped', 'missed'].includes(outcome as string)) throw bad(['filter', 'outcome'], 'outcome must be "notify", "inbox_only", "skipped" or "missed".');
    const reminderId = filter.reminder_id;
    if (reminderId !== undefined && typeof reminderId !== 'string') throw bad(['filter', 'reminder_id'], 'reminder_id must be a string.');
    let before: { due_at: string; id: number } | undefined;
    if (args.cursor !== undefined) {
      try {
        const decoded = JSON.parse(atob(String(args.cursor).replace(/-/g, '+').replace(/_/g, '/'))) as unknown;
        if (!Array.isArray(decoded) || decoded[0] !== 'inbox' || typeof decoded[1] !== 'string' || !Number.isSafeInteger(decoded[2])) throw new Error('shape');
        before = { due_at: decoded[1], id: decoded[2] as number };
      } catch { throw bad(['cursor'], 'cursor must be a nextCursor from an earlier inbox page.'); }
    }
    const rows = await db.listReminderFirings({ outcome: outcome as 'notify' | 'inbox_only' | 'skipped' | 'missed' | undefined, reminderId: reminderId as string | undefined, limit: limit + 1, before });
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextCursor = rows.length > limit && last !== undefined
      ? btoa(JSON.stringify(['inbox', last.due_at, last.id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : null;
    return { entity: 'inbox', items, nextCursor };
  }

  if (args.entity === 'tag') {
    if (args.preset !== undefined || args.sort !== undefined || args.order !== undefined || Object.keys(filter).length > 0) throw bad(['entity'], 'Tags take only limit and cursor; they come in the order both apps show them.');
    const open = new Map<string, number>();
    for (const task of await db.listAllTasks(['pending'])) for (const id of tagIdsOf(task)) open.set(id, (open.get(id) ?? 0) + 1);
    const tags = (await db.listTags()).map(tag => ({ ...tag, open_tasks: open.get(tag.id) ?? 0 }));
    // The same order as compareTags, as a key that stays put when another tag comes or goes between pages.
    return { entity: 'tag', ...sortAndPage(tags, limit, args.cursor, tag => ['tag', tag.position === null ? 1 : 0, tag.position ?? 0, tag.title, tag.id], 1, 'tag') };
  }

  if (args.entity === 'reminder') {
    if (args.preset !== undefined) throw bad(['preset'], 'Reminders have no presets.');
    if (args.sort !== undefined) throw bad(['sort'], 'sort applies to tasks only; reminders sort by creation (use order).');
    for (const key of ['statuses', 'text', 'project_id', 'parent_id', 'focused']) if (key in filter) throw bad(['filter', key], `${key} applies to tasks only.`);
    const status = filter.status;
    if (status !== undefined && !['active', 'paused', 'acknowledged', 'cancelled'].includes(status as string)) throw bad(['filter', 'status'], 'status must be "active", "paused", "acknowledged" or "cancelled".');
    const taskFilter = filter.task_id;
    if (taskFilter !== undefined && taskFilter !== null && typeof taskFilter !== 'string') throw bad(['filter', 'task_id'], 'task_id must be a task id, or null for reminders without a task.');
    const dir = orderOf(args.order, -1);
    const tag = `reminder:${dir}`;
    const reminders = (await db.listReminders()).filter(reminder =>
      (status === undefined ? reminder.status === 'active' || reminder.status === 'paused' : reminder.status === status) &&
      (taskFilter === undefined || reminder.task_id === taskFilter),
    );
    const { items, nextCursor } = sortAndPage(reminders, limit, args.cursor, r => [tag, r.created_at, r.id], dir, tag);
    const taskIds = items.map(r => r.task_id).filter((id): id is TaskId => id !== null);
    const { tasks, zone } = await reminderInputs(db, taskIds);
    return { entity: 'reminder', items: items.map(reminder => withResolution(reminder, tasks, zone)), nextCursor };
  }

  if (args.entity === 'project') {
    if (args.preset !== undefined) throw bad(['preset'], 'Projects have no presets.');
    if (args.sort !== undefined) throw bad(['sort'], 'sort applies to tasks only; projects sort by creation (use order).');
    for (const key of ['statuses', 'text', 'project_id', 'parent_id', 'focused']) if (key in filter) throw bad(['filter', key], `${key} applies to tasks only.`);
    const status = filter.status ?? 'active';
    if (status !== 'active' && status !== 'archived') throw bad(['filter', 'status'], 'status must be "active" or "archived".');
    const dir = orderOf(args.order, -1);
    const tag = `project:${dir}`;
    const projects = await db.listProjects(status);
    return { entity: 'project', ...sortAndPage(projects, limit, args.cursor, p => [tag, p.created_at, p.id], dir, tag) };
  }

  if (args.entity === 'duty') {
    if (args.preset !== undefined) throw bad(['preset'], 'Duties have no presets.');
    if (args.sort !== undefined) throw bad(['sort'], 'sort applies to tasks only; duties sort by creation (use order).');
    for (const key of ['statuses', 'text', 'parent_id', 'focused']) if (key in filter) throw bad(['filter', key], `${key} applies to tasks only.`);
    const status = filter.status;
    if (status !== undefined && status !== 'active' && status !== 'paused' && status !== 'ended') throw bad(['filter', 'status'], 'status must be "active", "paused" or "ended".');
    const projectFilter = filter.project_id;
    if (projectFilter !== undefined && typeof projectFilter !== 'string') throw bad(['filter', 'project_id'], 'project_id must be a string.');
    const dir = orderOf(args.order, -1);
    const tag = `duty:${dir}`;
    const matches = await effortFilter(filter, db);
    const duties = (await db.listDuties()).filter(duty => matches(duty) &&
      (status === undefined ? duty.status !== 'ended' : duty.status === status) &&
      (projectFilter === undefined || duty.project_id === projectFilter),
    );
    return withTagNames({ entity: 'duty', ...sortAndPage(duties, limit, args.cursor, d => [tag, d.created_at, d.id], dir, tag) }, db);
  }

  if (args.entity !== 'task') throw bad(['entity'], 'entity must be "task", "project", "duty", "reminder", "tag" or "inbox".');
  if ('status' in filter) throw bad(['filter', 'status'], 'status applies to projects only; use statuses for tasks.');
  const projectId = filter.project_id;
  if (projectId !== undefined && typeof projectId !== 'string') throw bad(['filter', 'project_id'], 'project_id must be a string.');
  const parentId = filter.parent_id;
  if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') throw bad(['filter', 'parent_id'], 'parent_id must be a task id, or null for top-level tasks only.');
  const text = filter.text;
  if (text !== undefined && typeof text !== 'string') throw bad(['filter', 'text'], 'text must be a string.');
  const focused = filter.focused;
  if (focused !== undefined && typeof focused !== 'boolean') throw bad(['filter', 'focused'], 'focused must be true or false.');
  const sort = args.sort === undefined ? 'created' : args.sort;
  if (!SORTS.includes(sort as Sort)) throw bad(['sort'], `sort must be one of ${SORTS.join(', ')}.`);
  const dir = orderOf(args.order, DEFAULT_ORDER[sort as Sort]);

  let tasks: Task[];
  if (args.preset !== undefined) {
    if (args.preset !== 'ready') throw bad(['preset'], 'preset must be "ready".');
    if ('statuses' in filter) throw bad(['filter', 'statuses'], 'The ready preset is pending-only; omit statuses.');
    tasks = await db.listReadyTasks(projectId);
  } else {
    const statuses = filter.statuses ?? ['pending'];
    if (!Array.isArray(statuses) || statuses.length === 0 || statuses.some(status => status !== 'pending' && status !== 'done')) throw bad(['filter', 'statuses'], 'statuses must be a non-empty list of "pending" or "done".');
    tasks = await db.listAllTasks(statuses as Task['status'][]);
    if (projectId !== undefined) tasks = tasks.filter(task => task.project_id === projectId);
  }

  const at = new Date().toISOString();
  if (parentId !== undefined) tasks = tasks.filter(task => (task.parent_id ?? null) === parentId);
  if (focused !== undefined) tasks = tasks.filter(task => isFocused(task, at) === focused);
  tasks = tasks.filter(await effortFilter(filter, db));
  if (text) {
    const q = text.toLowerCase();
    tasks = tasks.filter(task => task.title.toLowerCase().includes(q) || (task.notes?.toLowerCase().includes(q) ?? false));
  }

  const index = sort === 'readiness'
    ? createReadinessIndex(...(await Promise.all([db.listAllTasks(), db.listAllLinks()])))
    : null;
  const tag = `${sort}:${dir}`;
  const keyOf = (task: Task): SortKey => {
    switch (sort) {
      case 'updated': return [tag, task.updated_at, task.id];
      case 'due': return [tag, task.due_date === null ? 1 : 0, task.due_date ?? '', task.created_at, task.id];
      case 'deadline': { const boundary = deadlineBoundary(task); return [tag, boundary === null ? 1 : 0, boundary ?? '', task.created_at, task.id]; }
      case 'readiness': return [tag, (dir === -1 ? -1 : 1) * (isDeferred(task, at) ? 5 : readinessScoreIndexed(task, at, index!)), task.created_at, task.id];
      case 'priority': return [tag, PRIORITY_RANK[task.priority], task.created_at, task.id];
      default: return [tag, task.created_at, task.id];
    }
  };
  const keyDir = sort === 'readiness' ? 1 : dir;
  return withTagNames({ entity: 'task', ...sortAndPage(tasks, limit, args.cursor, keyOf, keyDir, tag) }, db);
}

async function getContext(args: Record<string, unknown>, db: ReadStore) {
  const depth = args.depth === undefined ? 1 : args.depth;
  if (depth !== 0 && depth !== 1) throw bad(['depth'], 'depth must be 0 or 1.');
  const { depth: _depth, ...rest } = args;
  if (rest.entity === 'settings') {
    only(rest, ['entity']);
    return { contractVersion: 2, settings: await db.getPlanningSettings() };
  }
  if (rest.entity === 'preferences') {
    only(rest, ['entity']);
    return { contractVersion: 2, preferences: await db.getAllPreferences() };
  }
  if (rest.entity === 'link') {
    const key = parseLinkKey(rest);
    if (!key.ok) throw new CommandError(invalidInput(key.error), 400);
    return db.getLinkSnapshot(key.value);
  }
  const key = parseEntityReadKey(rest);
  if (!key.ok) throw new CommandError(invalidInput(key.error), 400);
  const snapshot = await db.getEntitySnapshot(key.value);
  if (depth === 0 || snapshot.row === null || snapshot.entity === 'filter') return snapshot;

  if (snapshot.entity === 'reminder') {
    const row = snapshot.row;
    const [{ tasks, zone }, firings] = await Promise.all([
      reminderInputs(db, row.task_id === null ? [] : [row.task_id]),
      db.listReminderFirings({ reminderId: row.id, limit: 5 }),
    ]);
    const task = row.task_id === null ? null : tasks.find(candidate => candidate.id === row.task_id) ?? null;
    return { ...snapshot, context: { task, resolution: resolveReminder(row, tasks, zone), recent_firings: firings } };
  }
  if (snapshot.entity === 'duty') {
    const [project, instances] = await Promise.all([
      snapshot.row.project_id ? db.getProject(snapshot.row.project_id) : null,
      db.listDutyInstances(snapshot.id, 20),
    ]);
    return { ...snapshot, context: { project: project ?? null, recent_instances: instances } };
  }
  if (snapshot.entity === 'tag') {
    const carries = (row: { tag_ids: string }) => tagIdsOf(row).some(id => id === snapshot.id);
    const [tasks, duties] = await Promise.all([db.listAllTasks(['pending']), db.listDuties()]);
    return { ...snapshot, context: { open_tasks: tasks.filter(carries), duties: duties.filter(duty => duty.status !== 'ended' && carries(duty)) } };
  }
  if (snapshot.entity === 'project') {
    const [ready, counts] = await Promise.all([db.listReadyTasks(snapshot.id), db.countProjectTasks(snapshot.id)]);
    return { ...snapshot, context: { ready_tasks: ready, task_counts: counts } };
  }

  // Task neighborhood: load tasks + links once and derive parent, subtasks, links, and readiness in memory.
  const [everyTask, everyLink, project, reminders, settings] = await Promise.all([
    db.listAllTasks(),
    db.listAllLinks(),
    snapshot.row.project_id ? db.getProject(snapshot.row.project_id) : null,
    db.listReminders(snapshot.id),
    db.getPlanningSettings(),
  ]);
  const index = createReadinessIndex(everyTask, everyLink);
  const taskById = index.byId;
  const links = everyLink.filter(link => link.from_task_id === snapshot.id || link.to_task_id === snapshot.id);
  const pick = (predicate: (link: (typeof links)[number]) => boolean, other: 'from_task_id' | 'to_task_id') =>
    links.filter(predicate).flatMap(link => {
      const task = taskById.get(link[other]);
      return task ? [task] : [];
    });
  const parent = snapshot.row.parent_id ? taskById.get(snapshot.row.parent_id) ?? null : null;
  const subtasks = everyTask
    .filter(task => task.parent_id === snapshot.id)
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

  return {
    ...snapshot,
    context: {
      project,
      reminders: reminders.filter(reminder => reminder.status !== 'cancelled').map(reminder => withResolution(reminder, everyTask, settings?.timezone ?? null)),
      readiness: readinessIndexed(snapshot.row, index, new Date().toISOString()),
      parent,
      subtasks,
      prerequisites: pick(link => link.link_type === 'blocks' && link.to_task_id === snapshot.id, 'from_task_id'),
      dependents: pick(link => link.link_type === 'blocks' && link.from_task_id === snapshot.id, 'to_task_id'),
      related: links.filter(link => link.link_type === 'related').flatMap(link => {
        const task = taskById.get(link.from_task_id === snapshot.id ? link.to_task_id : link.from_task_id);
        return task ? [task] : [];
      }),
    },
  };
}

async function getHistory(args: Record<string, unknown>, db: ReadStore) {
  only(args, ['limit']);
  const limit = limitOf(args.limit);
  const [actions, audit] = await Promise.all([db.getActionLog(limit), db.listCommandAudit(limit)]);
  const entries = [
    ...actions.map(entry => ({ source: 'action_log' as const, at: entry.created_at, ...entry })),
    ...audit.map(row => ({ source: 'command' as const, at: row.created_at, command_id: row.command_id, actor: row.actor, reason: row.reason, changes: JSON.parse(row.changes_json) as unknown })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return { entries };
}

const EXAMPLES: Record<string, unknown> = {
  task: { contractVersion: 2, commandId: 'c_example01', actor: 'llm', commands: [{ kind: 'task.focus.set', id: 't_example1', expectedRevision: 3, focusedUntil: '2026-10-03T18:00:00Z' }] },
  project: { contractVersion: 2, commandId: 'c_example02', actor: 'llm', commands: [{ kind: 'project.archive', id: 'p_example1', expectedRevision: 2 }] },
  duty: { contractVersion: 2, commandId: 'c_example06', actor: 'llm', commands: [{ kind: 'duty.create', id: 'd_example1', expectedRevision: null, expectedStructuralRevision: 7, values: { title: 'Check the queue', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next', schedule: { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', dtstart: '2026-10-06T14:00:00Z', timezone: 'America/Chicago' } } }] },
  reminder: { contractVersion: 2, commandId: 'c_example07', actor: 'llm', commands: [{ kind: 'reminder.create', id: 'r_example1', expectedRevision: null, expectedStructuralRevision: 7, values: { title: null, notes: null, taskId: 't_example1', trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: -1, localTime: '09:00' } }, pastDue: 'send_now' } }] },
  tag: { contractVersion: 2, commandId: 'c_example08', actor: 'llm', expectedStructuralRevision: 7, commands: [{ kind: 'tag.create', id: 'g_example1', expectedRevision: null, expectedStructuralRevision: 7, values: { title: 'errands', position: null } }, { kind: 'task.tags.set', id: 't_example1', expectedRevision: 3, tagIds: ['g_example1'] }] },
  link: { contractVersion: 2, commandId: 'c_example03', actor: 'llm', commands: [{ kind: 'link.add', from: 't_example1', to: 't_example2', linkType: 'blocks', expectedRevision: null, expectedStructuralRevision: 7 }] },
  preference: { contractVersion: 2, commandId: 'c_example05', actor: 'user', commands: [{ kind: 'preference.set', key: 'sort_by', value: 'due', expectedRevision: null }] },
  planning: { contractVersion: 2, commandId: 'c_example04', actor: 'user', commands: [{ kind: 'planning.set', expectedRevision: null, values: { timezone: 'America/Chicago', bufferMinutes: 10, workingHours: [{ weekday: 1, start: '09:00', end: '17:00' }] } }] },
};
const FAMILY_ERRORS = {
  common: ['invalid_input', 'unknown_key', 'revision_conflict', 'structural_conflict', 'command_id_conflict', 'capacity_exceeded', 'storage_unavailable'],
  task: ['invalid_state', 'invalid_transition', 'missing_date', 'revision_exhausted'],
  project: ['invalid_state', 'invalid_transition'],
  duty: ['invalid_input', 'invalid_transition'],
  reminder: ['invalid_input', 'invalid_transition', 'unsupported'],
  tag: ['title_taken', 'revision_exhausted'],
  link: ['graph_cycle', 'invalid_state', 'already_applied'],
  planning: ['revision_conflict'],
  preference: ['revision_conflict', 'revision_exhausted'],
} as const;

function describeCommands(args: Record<string, unknown>) {
  only(args, ['family']);
  const family = args.family;
  if (typeof family !== 'string' || !(family in EXAMPLES)) throw bad(['family'], 'family must be one of task, project, duty, reminder, tag, link, planning, preference.');
  return {
    contractVersion: 2,
    family,
    envelope: { description: 'Shared by preview_changes and apply_changes. Standalone commands carry their own guards; 2–100 commands need expectedStructuralRevision.', properties: COMMAND_ENVELOPE_PROPERTIES },
    commands: COMMAND_VARIANTS.filter(variant => variant.properties.kind.const.startsWith(`${family}.`)),
    example: EXAMPLES[family],
    errorCodes: [...FAMILY_ERRORS.common, ...FAMILY_ERRORS[family as keyof typeof FAMILY_ERRORS]],
  };
}

export async function callReadTool(name: string, args: unknown, db: ReadStore, options: { readOnly?: boolean } = {}): Promise<unknown> {
  const input = object(args);
  switch (name) {
    case 'find': if (!options.readOnly) await db.materializeDueDuties(); return find(input, db);
    case 'get_context': return withTagNames(await getContext(input, db), db);
    case 'get_history': return getHistory(input, db);
    case 'describe_commands': return describeCommands(input);
    default: throw new Error(`Unknown read tool: ${name}`);
  }
}
