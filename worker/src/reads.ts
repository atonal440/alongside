/**
 * Phase B read tools: `find`, `get_context`, `get_history` and `describe_commands`.
 * They replace the list/get read tools (which stay as deprecated aliases) and never write.
 * See docs/plans/mcp-surface.md.
 */
import { parseEntityReadKey, parseLinkKey } from '@shared/wire/versions';
import { CommandError } from './domain/commands';
import { invalidInput } from './domain/temporalFoundation';
import { COMMAND_ENVELOPE_PROPERTIES, COMMAND_VARIANTS } from './commands';
import type { DB } from './db';

export type ReadStore = Pick<
  DB,
  | 'materializeDueDuties'
  | 'listProjects'
  | 'listDuties'
  | 'listReminders'
  | 'listReminderFirings'
  | 'listReadyTasks'
  | 'listAllTasks'
  | 'listAllLinks'
  | 'getPlanningSettings'
  | 'getAllPreferences'
  | 'getLinkSnapshot'
  | 'getEntitySnapshot'
  | 'getProject'
  | 'listDutyInstances'
  | 'getTaskLinks'
  | 'getTask'
  | 'listSubtasks'
  | 'getActionLog'
  | 'listCommandAudit'
>;
import { deadlineBoundary, isDeferred, isFocused, readiness, readinessScore } from '@shared/readiness';
import type { Reminder, Task } from '@shared/types';
import { resolveReminder } from '@shared/reminders';
import type { Timezone } from '@shared/parse';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const SORTS = ['created', 'updated', 'due', 'deadline', 'readiness'] as const;
type Sort = (typeof SORTS)[number];
const DEFAULT_ORDER: Record<Sort, 1 | -1> = { created: -1, updated: -1, due: 1, deadline: 1, readiness: -1 };

export const READ_TOOLS = [
  {
    name: 'find',
    description: 'Search tasks, projects, duties or reminders (recurring series; entity "duty" filters by status and project_id, newest first, ended series omitted by default; entity "reminder" filters by status and task_id (null: older reminders made without a task), newest first, acknowledged and cancelled omitted by default, each with its resolution: when it fires next or why it is waiting; entity "inbox" lists reminder firings, newest due first, each with its outcome: notify, inbox_only (it came due before it was set and its policy said inbox only), skipped (same, policy skip) or missed (past its expiry before it could be handled), filterable by outcome and reminder_id). entity "task" filters by statuses (default ["pending"], deferred tasks included), text (case-insensitive over title and notes), project_id, parent_id (a task id: its direct subtasks; null: top-level tasks only) and focused (true: only tasks whose focus has not expired; false: only the rest); preset "ready" restricts to unblocked, non-deferred pending tasks. entity "project" filters by status (default "active"). Order is sort (created, updated, due, deadline or readiness; default created) in the given order (asc or desc; default desc for created, updated and readiness, asc for due and deadline; undated tasks count as latest). due sorts the target date, deadline the hard deadline. Readiness is a heuristic score (order applies to the score only; ties break oldest first) that favors tasks with a kickoff note or session log, recent edits and near due dates or deadlines, and ranks tasks that are not yet available with blocked ones; ask for it only if you want it. Results are deterministic and page with nextCursor.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        entity: { enum: ['task', 'project', 'duty', 'reminder', 'inbox'] },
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
            status: { enum: ['active', 'archived', 'paused', 'ended', 'acknowledged', 'cancelled'], description: 'Project: active (default) or archived. Duty: active, paused or ended (default: active and paused). Reminder: active, paused, acknowledged or cancelled (default: active and paused).' },
          },
        },
        sort: { enum: [...SORTS], description: 'Task only. Defaults to created.' },
        order: { enum: ['asc', 'desc'], description: 'Defaults to desc for created, updated and readiness, asc for due and deadline. Applies to projects too (by creation).' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Defaults to ${DEFAULT_LIMIT}.` },
        cursor: { type: 'string', description: 'The nextCursor from the previous page.' },
      },
      required: ['entity'],
    },
  },
  {
    name: 'get_context',
    description: 'Read one entity. depth 0 returns the row plus entity and structural revisions. The default depth 1 adds the neighborhood for a task (project, prerequisites, dependents, related tasks, reminders) a project (ready tasks, task counts), a duty (its project and the 20 most recent generated tasks) or a reminder (its task, its resolution: when it fires next or why it waits, and its 5 most recent inbox firings); links, settings and preferences have no neighborhood. entity "preferences" returns the stored user preferences (key to value, defaults merged in), which the server never acts on.',
    inputSchema: {
      type: 'object',
      oneOf: [
        ...['task', 'project', 'duty', 'reminder'].map(entity => ({ type: 'object', additionalProperties: false, properties: { entity: { const: entity }, id: { type: 'string' }, depth: { enum: [0, 1] } }, required: ['entity', 'id'] })),
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'link' }, from: { type: 'string' }, to: { type: 'string' }, linkType: { enum: ['blocks', 'related'] }, depth: { enum: [0, 1] } }, required: ['entity', 'from', 'to', 'linkType'] },
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'settings' }, depth: { enum: [0, 1] } }, required: ['entity'] },
        { type: 'object', additionalProperties: false, properties: { entity: { const: 'preferences' } }, required: ['entity'] },
      ],
    },
  },
  {
    name: 'get_history',
    description: 'Recent changes, newest first: action-log entries (what the assistant and the app did, with titles) merged with the command audit (actor, reason and diffs of reliable commands). Each entry has source "action_log" or "command".',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Per source. Defaults to ${DEFAULT_LIMIT}.` } },
    },
  },
  {
    name: 'describe_commands',
    description: 'Schema, an example and the error codes for one command family accepted by preview_changes / apply_changes. Call it before building a command you have not used. Families: task, project, duty (recurring series; standalone only), reminder (timed notifications; a task due date alone never notifies), link, planning, preference.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { family: { enum: ['task', 'project', 'duty', 'reminder', 'link', 'planning', 'preference'] } },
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
    const x = a[i]!; const y = b[i]!;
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

/**
 * Keyset paging over a list already sorted by `keyOf` (ascending when `dir` is 1, descending when -1). The cursor is the sort key of the
 * last item returned, so the next page is whatever sorts after that key even if the item itself was
 * completed, deleted or edited between pages. That holds for an immutable key (creation). With a
 * key an edit can change (updated, due, readiness), an edited row can move across the cursor, so
 * it may appear twice or be missed.
 */
function page<T>(items: T[], limit: number, cursor: unknown, keyOf: (item: T) => SortKey, dir: 1 | -1 = 1, tag?: string): { items: T[]; nextCursor: string | null } {
  let start = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== 'string') throw bad(['cursor'], 'cursor must be a string.');
    const after = decodeCursor(cursor);
    if (tag !== undefined && after[0] !== tag) throw bad(['cursor'], 'cursor does not belong to this search; repeat the search without a cursor.');
    const shape = items.length > 0 ? keyOf(items[0]!) : after;
    if (after.length !== shape.length || after.some((part, i) => typeof part !== typeof shape[i])) throw bad(['cursor'], 'cursor does not belong to this search; repeat the search without a cursor.');
    start = items.findIndex(item => dir * compareKeys(keyOf(item), after) > 0);
    if (start < 0) start = items.length;
  }
  const slice = items.slice(start, start + limit);
  const last = slice[slice.length - 1];
  const nextCursor = last !== undefined && start + limit < items.length
    ? btoa(JSON.stringify(keyOf(last))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    : null;
  return { items: slice, nextCursor };
}

async function find(args: Record<string, unknown>, db: ReadStore) {
  only(args, ['entity', 'preset', 'filter', 'sort', 'order', 'limit', 'cursor']);
  const limit = limitOf(args.limit);
  const filter = args.filter === undefined ? {} : object(args.filter);
  only(filter, ['statuses', 'text', 'project_id', 'parent_id', 'focused', 'status', 'task_id', 'outcome', 'reminder_id'], ['filter']);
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
    const rows = await db.listReminderFirings({ outcome: outcome as never, reminderId: reminderId as string | undefined, limit: limit + 1, before });
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextCursor = rows.length > limit && last !== undefined
      ? btoa(JSON.stringify(['inbox', last.due_at, last.id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : null;
    return { entity: 'inbox', items, nextCursor };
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
    const reminderKey = (reminder: { created_at: string; id: string }): SortKey => [`reminder:${dir}`, reminder.created_at, reminder.id];
    // Acknowledged and cancelled reminders are history: omitted unless asked for.
    const reminders = (await db.listReminders()).filter(reminder => (status === undefined ? reminder.status === 'active' || reminder.status === 'paused' : reminder.status === status)
      && (taskFilter === undefined || reminder.task_id === taskFilter))
      .sort((a, b) => dir * compareKeys(reminderKey(a), reminderKey(b)));
    const { items, nextCursor } = page(reminders, limit, args.cursor, reminderKey, dir, `reminder:${dir}`);
    const { tasks, zone } = await reminderInputs(db, null);
    return { entity: 'reminder', items: items.map(reminder => withResolution(reminder, tasks, zone)), nextCursor };
  }
  if (args.entity === 'project') {
    if (args.preset !== undefined) throw bad(['preset'], 'Projects have no presets.');
    if (args.sort !== undefined) throw bad(['sort'], 'sort applies to tasks only; projects sort by creation (use order).');
    for (const key of ['statuses', 'text', 'project_id', 'parent_id', 'focused']) if (key in filter) throw bad(['filter', key], `${key} applies to tasks only.`);
    const status = filter.status ?? 'active';
    if (status !== 'active' && status !== 'archived') throw bad(['filter', 'status'], 'status must be "active" or "archived".');
    const dir = orderOf(args.order, -1);
    const projectKey = (project: { created_at: string; id: string }): SortKey => [`project:${dir}`, project.created_at, project.id];
    const projects = (await db.listProjects(status)).slice().sort((a, b) => dir * compareKeys(projectKey(a), projectKey(b)));
    return { entity: 'project', ...(({ items, nextCursor }) => ({ items, nextCursor }))(page(projects, limit, args.cursor, projectKey, dir, `project:${dir}`)) };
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
    const dutyKey = (duty: { created_at: string; id: string }): SortKey => [`duty:${dir}`, duty.created_at, duty.id];
    // Ended series are history: omitted unless asked for.
    const duties = (await db.listDuties()).filter(duty => (status === undefined ? duty.status !== 'ended' : duty.status === status) && (projectFilter === undefined || duty.project_id === projectFilter))
      .sort((a, b) => dir * compareKeys(dutyKey(a), dutyKey(b)));
    return { entity: 'duty', ...(({ items, nextCursor }) => ({ items, nextCursor }))(page(duties, limit, args.cursor, dutyKey, dir, `duty:${dir}`)) };
  }
  if (args.entity !== 'task') throw bad(['entity'], 'entity must be "task", "project", "duty", "reminder" or "inbox".');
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
  // One timestamp for the focus filter and the readiness keys, so the order and the cursor keys
  // agree exactly. Scores drift with edits and the clock, so a readiness page boundary can still
  // shift slightly between calls, but a cursor never errors and never loops.
  const at = new Date().toISOString();
  if (parentId !== undefined) tasks = tasks.filter(task => (task.parent_id ?? null) === parentId);
  if (focused !== undefined) tasks = tasks.filter(task => isFocused(task, at) === focused);
  // Readiness needs the link graph so a blocked task scores as blocked, not as actionable.
  const [links, everyTask] = sort === 'readiness' ? await Promise.all([db.listAllLinks(), db.listAllTasks()]) : [[], []];
  // The first key part tags the sort and direction so a cursor from a different ordering is rejected.
  const tag = `${sort}:${dir}`;
  const keyOf = (task: Task): SortKey => {
    switch (sort) {
      case 'updated': return [tag, task.updated_at, task.id];
      case 'due': return [tag, task.due_date === null ? 1 : 0, task.due_date ?? '', task.created_at, task.id];
      // The hard deadline's boundary instant: the end of a date deadline's local day.
      case 'deadline': { const boundary = deadlineBoundary(task); return [tag, boundary === null ? 1 : 0, boundary ?? '', task.created_at, task.id]; }
      // Deferred tasks aren't actionable now, so they rank with blocked ones (the scorer's floor).
      case 'readiness': return [tag, (dir === -1 ? -1 : 1) * (isDeferred(task, at) ? 5 : readinessScore(task, at, links, everyTask)), task.created_at, task.id];
      default: return [tag, task.created_at, task.id];
    }
  };
  // Readiness folds the direction into the score, so ties break oldest first either way (as
  // the old get_ready_tasks did); the other sorts flip the whole key.
  const keyDir = sort === 'readiness' ? 1 : dir;
  tasks = tasks.slice().sort((a, b) => keyDir * compareKeys(keyOf(a), keyOf(b)));
  if (text) {
    const q = text.toLowerCase();
    tasks = tasks.filter(task => task.title.toLowerCase().includes(q) || (task.notes?.toLowerCase().includes(q) ?? false));
  }
  const { items, nextCursor } = page(tasks, limit, args.cursor, keyOf, keyDir, tag);
  return { entity: 'task', items, nextCursor };
}

/** Everything a reminder's firing time can depend on. All tasks, so ancestors are always present. */
async function reminderInputs(db: ReadStore, _taskId: string | null): Promise<{ tasks: Task[]; zone: Timezone | null }> {
  const [tasks, settings] = await Promise.all([db.listAllTasks(), db.getPlanningSettings()]);
  return { tasks, zone: settings?.timezone ?? null };
}
const withResolution = (reminder: Reminder, tasks: readonly Task[], zone: Timezone | null) => ({ ...reminder, resolution: resolveReminder(reminder, tasks, zone) });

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
  if (depth === 0 || snapshot.row === null) return snapshot;
  if (snapshot.entity === 'reminder') {
    const row = snapshot.row;
    const { tasks, zone } = await reminderInputs(db, row.task_id);
    const task = row.task_id === null ? null : tasks.find(candidate => candidate.id === row.task_id) ?? null;
    const firings = await db.listReminderFirings({ reminderId: row.id, limit: 5 });
    return { ...snapshot, context: { task, resolution: resolveReminder(row, tasks, zone), recent_firings: firings } };
  }
  if (snapshot.entity === 'duty') {
    const [project, instances] = await Promise.all([snapshot.row.project_id ? db.getProject(snapshot.row.project_id) : null, db.listDutyInstances(snapshot.id, 20)]);
    return { ...snapshot, context: { project: project ?? null, recent_instances: instances } };
  }
  if (snapshot.entity === 'project') {
    const [ready, pending, done] = await Promise.all([db.listReadyTasks(snapshot.id), db.listAllTasks(['pending']), db.listAllTasks(['done'])]);
    const count = (tasks: Task[]) => tasks.filter(task => task.project_id === snapshot.id).length;
    return { ...snapshot, context: { ready_tasks: ready, task_counts: { pending: count(pending), done: count(done) } } };
  }
  const links = await db.getTaskLinks(snapshot.id);
  const ids = new Set(links.flatMap(link => [link.from_task_id, link.to_task_id]));
  ids.delete(snapshot.id);
  const related = new Map((await Promise.all([...ids].map(id => db.getTask(id)))).flatMap(task => task ? [[task.id, task] as const] : []));
  const pick = (predicate: (link: (typeof links)[number]) => boolean, other: 'from_task_id' | 'to_task_id') =>
    links.filter(predicate).flatMap(link => { const task = related.get(link[other]); return task ? [task] : []; });
  const project = snapshot.row.project_id ? await db.getProject(snapshot.row.project_id) : null;
  const parent = snapshot.row.parent_id ? await db.getTask(snapshot.row.parent_id) ?? null : null;
  const subtasks = await db.listSubtasks(snapshot.id);
  const [everyTask, everyLink, reminders, settings] = await Promise.all([db.listAllTasks(), db.listAllLinks(), db.listReminders(snapshot.id), db.getPlanningSettings()]);
  return { ...snapshot, context: {
    project,
    reminders: reminders.filter(reminder => reminder.status !== 'cancelled').map(reminder => withResolution(reminder, everyTask, settings?.timezone ?? null)),
    readiness: readiness(snapshot.row, everyLink, everyTask, new Date().toISOString()),
    parent,
    subtasks,
    prerequisites: pick(link => link.link_type === 'blocks' && link.to_task_id === snapshot.id, 'from_task_id'),
    dependents: pick(link => link.link_type === 'blocks' && link.from_task_id === snapshot.id, 'to_task_id'),
    related: links.filter(link => link.link_type === 'related').flatMap(link => { const task = related.get(link.from_task_id === snapshot.id ? link.to_task_id : link.from_task_id); return task ? [task] : []; }),
  } };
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
  link: ['graph_cycle', 'invalid_state', 'already_applied'],
  planning: ['revision_conflict'],
  preference: ['revision_conflict', 'revision_exhausted'],
} as const;

function describeCommands(args: Record<string, unknown>) {
  only(args, ['family']);
  const family = args.family;
  if (typeof family !== 'string' || !(family in EXAMPLES)) throw bad(['family'], 'family must be one of task, project, duty, reminder, link, planning, preference.');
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
    case 'get_context': return getContext(input, db);
    case 'get_history': return getHistory(input, db);
    case 'describe_commands': return describeCommands(input);
    default: throw new Error(`Unknown read tool: ${name}`);
  }
}
