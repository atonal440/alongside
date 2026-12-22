import * as v from 'valibot';
import { subtreeIds } from './hierarchy';
import { err, type Result } from './result';
import { parseSchema, PRIORITIES, PrioritySchema, ProjectIdSchema, TagIdSchema, type ValidationError } from './parse';
import { ownDates, projectPath, type FactsClock } from './projects';
import { archivedBy, createReadinessIndex, hasActiveBlocker, isAvailable, isDeferred, isFocused, isReadyIndexed } from './readiness';
import type { Project, SavedFilter, Tag, Task, TaskLink } from './schema';
import { ESTIMATE_MINUTES_MAX, parseTagIdsText } from './wire/rows';

/**
 * A question over all tasks: what a saved filter stores, and what each app's filter sheet builds. Different fields are
 * combined with "and", values inside a field with "or". The Android app has a port (`domain/TaskQuery.kt`), and both run
 * `shared/task-query-cases.json`: change all three together.
 */

export const TASK_QUERY_VERSION = 1;
export const QUERY_SHOW = ['ready', 'focused', 'due_soon', 'waiting', 'deferred', 'someday', 'done'] as const;
export const QUERY_WHEN = ['overdue', 'today', 'week', 'later', 'none', 'has_deadline'] as const;
export const QUERY_KINDS = ['action', 'plan', 'routine', 'has_steps'] as const;
export const QUERY_SORTS = ['date', 'priority', 'created', 'updated', 'title'] as const;
export const QUERY_GROUPS = ['date', 'project'] as const;
export const QUERY_TEXT_MAX = 200;
/** Enough for any real filter; it bounds what a stored one can hold. */
export const QUERY_IDS_MAX = 100;

const listOf = <const Schema extends v.GenericSchema>(item: Schema) => v.pipe(
  v.array(item),
  v.minLength(1, 'List at least one value, or leave the field out.'),
  v.maxLength(QUERY_IDS_MAX, `List at most ${QUERY_IDS_MAX} values.`),
  v.check(values => new Set(values).size === values.length, 'Each value may be listed once.'),
);

export const TaskQuerySchema = v.strictObject({
  version: v.literal(TASK_QUERY_VERSION),
  /** Left out: every unfinished task. */
  show: v.optional(listOf(v.picklist(QUERY_SHOW))),
  when: v.optional(listOf(v.picklist(QUERY_WHEN))),
  /** Null stands for tasks with no project. */
  projects: v.optional(v.strictObject({ ids: listOf(v.nullable(ProjectIdSchema)), includeSubprojects: v.boolean(), exclude: v.optional(v.boolean()) })),
  kinds: v.optional(listOf(v.picklist(QUERY_KINDS))),
  tags: v.optional(v.pipe(
    v.strictObject({ any: v.optional(listOf(TagIdSchema)), all: v.optional(listOf(TagIdSchema)), none: v.optional(listOf(TagIdSchema)) }),
    v.check(tags => tags.any !== undefined || tags.all !== undefined || tags.none !== undefined, 'Give any, all or none, or leave tags out.'),
  )),
  priority: v.optional(listOf(PrioritySchema)),
  /** Tasks with no estimate do not match. */
  maxEstimateMinutes: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(ESTIMATE_MINUTES_MAX))),
  /** Looked for in the title, the notes, the project's path, and `@` with each tag's name. */
  text: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(QUERY_TEXT_MAX))),
  sort: v.optional(v.picklist(QUERY_SORTS)),
  group: v.optional(v.picklist(QUERY_GROUPS)),
});
export type TaskQuery = v.InferOutput<typeof TaskQuerySchema>;
export type QueryShow = (typeof QUERY_SHOW)[number];
export type QueryWhen = (typeof QUERY_WHEN)[number];
export type QuerySort = (typeof QUERY_SORTS)[number];

export const parseTaskQuery = (input: unknown): Result<TaskQuery, ValidationError[]> => parseSchema(TaskQuerySchema, input);

/**
 * Reads a saved filter's `query_json`. Syncing only checks that it is an object with a version, so a filter made by a newer
 * app arrives as `newer`: list it by name and ask for an update rather than guess what it means.
 */
export function readStoredQuery(text: string): Result<TaskQuery, 'newer' | 'unreadable'> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return err('unreadable'); }
  const version = raw !== null && typeof raw === 'object' && 'version' in raw ? raw.version : null;
  if (typeof version === 'number' && version > TASK_QUERY_VERSION) return err('newer');
  const query = parseTaskQuery(raw);
  return query.ok ? query : err('unreadable');
}

/** The one spelling a query is stored in, so that every client writes the same text. */
export const taskQueryText = (query: TaskQuery) => JSON.stringify(query) as SavedFilter['query_json'];

/** Whether the answer depends on which day it is for the reader, so that it needs a time zone. */
export const queryUsesDates = (query: TaskQuery): boolean =>
  query.show?.includes('due_soon') === true || query.when?.some(when => when !== 'none' && when !== 'has_deadline') === true;

export interface QueryWorkspace {
  tasks: readonly Task[];
  links: readonly TaskLink[];
  projects: readonly Project[];
  tags: readonly Pick<Tag, 'id' | 'title'>[];
}

export interface QueryResult {
  /** In the query's order. A step is an entry of its own; how it is drawn is up to the view. */
  tasks: Task[];
  /** Named by the query but deleted since. Nothing matches them. */
  missing: { projects: string[]; tags: string[] };
  /** The query leaves out something that was deleted. Ignoring that would widen it, so it matches nothing until it is edited. */
  needsEdit: boolean;
}

type OrderKey = readonly (string | number)[];

/** Everything ascending: what should come first gives the smaller key. Text compares by code unit, so every client agrees. */
export function queryOrderKey(task: Task, sort: QuerySort, clock: FactsClock): OrderKey {
  const newest = (at: string) => -Date.parse(at);
  const byDate = (): OrderKey => {
    const { days } = ownDates(task, clock);
    const day = [...days].sort()[0];
    if (day === undefined) return ['~', ''];
    const timed = task.due_date !== null && task.due_all_day === false && clock.dayOf(task.due_date) === day;
    // Within a day, what has a time comes first.
    return [day, timed ? task.due_date! : '~'];
  };
  switch (sort) {
    case 'date': return [...byDate(), Date.parse(task.created_at), task.id];
    case 'priority': return [-PRIORITIES.indexOf(task.priority), ...byDate(), Date.parse(task.created_at), task.id];
    case 'created': return [newest(task.created_at), task.id];
    case 'updated': return [newest(task.updated_at), task.id];
    case 'title': return [task.title.toLowerCase(), Date.parse(task.created_at), task.id];
  }
}

export function compareOrderKeys(a: OrderKey, b: OrderKey): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
}

/** Days as numbers would drift across daylight saving; a calendar day plus n is exact in UTC. */
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function runTaskQuery(query: TaskQuery, workspace: QueryWorkspace, clock: FactsClock): QueryResult {
  const { tasks, projects } = workspace;
  // No projects: what archiving hides is left out below, and what is shown anyway is judged as if its project were open.
  const index = createReadinessIndex(tasks, workspace.links);
  const today = clock.dayOf(clock.now);
  const [soon, weekEnd] = [addDays(today, 3), addDays(today, 6)];

  const projectIds = new Set<string>(projects.map(project => project.id));
  const tagIds = new Set<string>(workspace.tags.map(tag => tag.id));
  const tagNames = new Map<string, string>(workspace.tags.map(tag => [tag.id, `@${tag.title}`]));
  const named = query.projects?.ids ?? [];
  const missing = {
    projects: named.filter(id => id !== null).filter(id => !projectIds.has(id)),
    tags: [...new Set([...(query.tags?.any ?? []), ...(query.tags?.all ?? []), ...(query.tags?.none ?? [])])].filter(id => !tagIds.has(id)),
  };
  const excluding = query.projects?.exclude === true;
  const needsEdit = (excluding && missing.projects.length > 0) || (query.tags?.none?.some(id => !tagIds.has(id)) ?? false);
  if (needsEdit) return { tasks: [], missing, needsEdit };

  const archived = archivedBy(projects);
  const covered = (ids: readonly (string | null)[]) => new Set(ids.filter(id => id !== null).filter(id => projectIds.has(id))
    .flatMap(id => (query.projects?.includeSubprojects ? [...subtreeIds(projects, id)] : [id])));
  const inProjects = covered(named);
  // Archiving hides unfinished tasks, unless the query names the hidden project itself.
  const opened = excluding ? new Set<string>() : covered(named.filter(id => id !== null && archived.has(id)));
  const withSteps = new Set(tasks.map(task => task.parent_id));
  const paths = new Map<string, string>();
  const pathOf = (id: string) => {
    let path = paths.get(id);
    if (path === undefined) paths.set(id, path = projectPath(projects, id).map(project => project.title).join(' / '));
    return path;
  };
  const tagsOn = (task: Task) => {
    const parsed = parseTagIdsText(task.tag_ids);
    return new Set<string>(parsed.ok ? parsed.value.filter(id => tagIds.has(id)) : []);
  };
  const text = query.text?.toLowerCase();

  const matches = (task: Task): boolean => {
    const open = task.status === 'pending';
    if (open && task.project_id !== null && archived.has(task.project_id) && !opened.has(task.project_id)) return false;
    if (query.projects !== undefined) {
      const inside = task.project_id === null ? named.includes(null) : inProjects.has(task.project_id);
      if (inside === excluding) return false;
    }
    if (query.priority !== undefined && !query.priority.includes(task.priority)) return false;
    if (query.maxEstimateMinutes !== undefined && (task.estimate_minutes === null || task.estimate_minutes > query.maxEstimateMinutes)) return false;
    if (query.tags !== undefined) {
      const on = tagsOn(task);
      const { any, all, none } = query.tags;
      if ((any && !any.some(id => on.has(id))) || (all && !all.every(id => on.has(id))) || none?.some(id => on.has(id))) return false;
    }
    if (text !== undefined) {
      const fields = [task.title, task.notes ?? '', task.project_id === null ? '' : pathOf(task.project_id), ...[...tagsOn(task)].map(id => tagNames.get(id) ?? '')];
      if (!fields.some(field => field.toLowerCase().includes(text))) return false;
    }
    if (query.kinds !== undefined && !query.kinds.some(kind => {
      switch (kind) {
        case 'action': case 'plan': return task.task_type === kind;
        case 'routine': return task.duty_id !== null || task.recurrence !== null;
        case 'has_steps': return withSteps.has(task.id);
      }
    })) return false;

    const { days, passed } = ownDates(task, clock);
    const day = [...days].sort()[0];
    const someday = task.defer_kind === 'someday';
    const deferred = !someday && (isDeferred(task, clock.now) || !isAvailable(task, clock.now, index));
    const shows = (show: QueryShow): boolean => {
      if (show === 'done') return !open;
      if (!open) return false;
      switch (show) {
        case 'ready': return isReadyIndexed(task, index, clock.now);
        case 'focused': return isFocused(task, clock.now);
        case 'due_soon': return !someday && !deferred && day !== undefined && day <= soon;
        case 'waiting': return hasActiveBlocker(task, index);
        case 'deferred': return deferred;
        case 'someday': return someday;
      }
    };
    if (query.show === undefined ? !open : !query.show.some(shows)) return false;
    return query.when === undefined || query.when.some(when => {
      switch (when) {
        case 'overdue': return open && passed;
        case 'today': return day === today;
        case 'week': return day !== undefined && day >= today && day <= weekEnd;
        case 'later': return day !== undefined && day > weekEnd;
        case 'none': return day === undefined;
        case 'has_deadline': return task.deadline !== null;
      }
    });
  };

  const sort = query.sort ?? 'date';
  const found = tasks.filter(matches).map(task => ({ task, key: queryOrderKey(task, sort, clock) }));
  return { tasks: found.sort((a, b) => compareOrderKeys(a.key, b.key)).map(({ task }) => task), missing, needsEdit };
}
