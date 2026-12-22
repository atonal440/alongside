import { compareSiblings, projectPath } from '@shared/projects';
import { compareTags } from '@shared/tags';
import type { ParsedProjectId } from '@shared/parse/ids';
import type { ProjectId, TagId } from '@shared/parse';
import { readStoredQuery, TASK_QUERY_VERSION, type QueryShow, type QuerySort, type QueryWhen, type TaskQuery } from '@shared/taskQuery';
import type { Project, SavedFilter, Tag } from '../types';
import { formatEstimate, PRIORITY_CHOICES, PRIORITY_LABELS } from './planning';

/** The filter over the task list, and the saved ones. Both are a `TaskQuery` (`shared/taskQuery.ts`), which also decides what matches. */

type Kind = NonNullable<TaskQuery['kinds']>[number];

export const EMPTY_QUERY: TaskQuery = { version: TASK_QUERY_VERSION };

export const SHOW_LABELS: Record<QueryShow, string> = {
  ready: 'Ready', focused: 'In focus', due_soon: 'Due soon', waiting: 'Waiting', deferred: 'Deferred', someday: 'Someday', done: 'Done',
};
export const WHEN_LABELS: Record<QueryWhen, string> = {
  overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', none: 'No date', has_deadline: 'Has a deadline',
};
export const KIND_LABELS: Record<Kind, string> = { action: 'Action', plan: 'Plan', routine: 'From a routine', has_steps: 'Has steps' };
export const SORT_LABELS: Record<QuerySort, string> = { date: 'Due date', priority: 'Priority', created: 'Date added', updated: 'Last change', title: 'Title' };

// ---------- changing a query ----------

/** `query` with some fields changed. A field set to undefined is left out, as a stored query has it. */
export function changedQuery(query: TaskQuery, part: { [Field in keyof TaskQuery]?: TaskQuery[Field] | undefined }): TaskQuery {
  return Object.fromEntries(Object.entries({ ...query, ...part }).filter(([, value]) => value !== undefined)) as TaskQuery;
}

/** `items` with `item` taken out if it is there, or added if it is not. Nothing left is undefined, because a query has no empty lists. */
export function toggledIn<T>(items: readonly T[] | undefined, item: T): T[] | undefined {
  const next = items?.includes(item) ? items.filter(other => other !== item) : [...(items ?? []), item];
  return next.length > 0 ? next : undefined;
}

/** The order a list has when its query names none: what was finished is wanted latest first, and the rest by date. */
export const usualSort = (show: TaskQuery['show']): QuerySort => (show?.length === 1 && show[0] === 'done' ? 'updated' : 'date');

/** With another status. An order that was only the usual one for the old status goes with it. */
export const showing = (query: TaskQuery, show: TaskQuery['show'] | undefined): TaskQuery =>
  changedQuery(query, { show, sort: query.sort === usualSort(query.show) ? undefined : query.sort });

/** Tags with one of the three lists changed. */
export function tagsWith(tags: TaskQuery['tags'], part: { any?: TagId[] | undefined; all?: TagId[] | undefined; none?: TagId[] | undefined }): TaskQuery['tags'] {
  const next = Object.fromEntries(Object.entries({ ...tags, ...part }).filter(([, ids]) => ids !== undefined)) as NonNullable<TaskQuery['tags']>;
  return Object.keys(next).length > 0 ? next : undefined;
}

/** The query with a project (null: tasks in none) put in or taken out. `meaning` says how the first one is meant, such as "not in". */
export function projectsToggled(query: TaskQuery, id: ProjectId | null, meaning?: TaskQuery['projects']): TaskQuery {
  const ids = toggledIn(query.projects?.ids, id as ParsedProjectId | null);
  return changedQuery(query, { projects: ids && { includeSubprojects: true, ...(query.projects ?? meaning), ids } });
}

/** The query as it can be run and stored: the text box may hold spaces, alone or around the words. */
export function tidyQuery(query: TaskQuery): TaskQuery {
  const text = query.text?.trim();
  return changedQuery(query, { text: text === '' ? undefined : text });
}

/** The query inside one project and what is under it, whatever projects it names itself. */
export const withProject = (query: TaskQuery, projectId: string | null): TaskQuery =>
  projectId === null ? query : { ...query, projects: { ids: [projectId as ParsedProjectId], includeSubprojects: true } };

/** Without the projects and tags that have been deleted. Leaving out something deleted leaves out nothing. */
export function withoutMissing(query: TaskQuery, projects: readonly Pick<Project, 'id'>[], tags: readonly Pick<Tag, 'id'>[]): TaskQuery {
  const projectIds = new Set<string>(projects.map(project => project.id));
  const tagIds = new Set<string>(tags.map(tag => tag.id));
  const known = (ids: readonly TagId[] | undefined) => {
    const left = ids?.filter(id => tagIds.has(id));
    return left?.length ? left : undefined;
  };
  const ids = query.projects?.ids.filter(id => id === null || projectIds.has(id)) ?? [];
  return changedQuery(query, {
    projects: query.projects && ids.length > 0 ? { ...query.projects, ids } : undefined,
    tags: tagsWith(undefined, { any: known(query.tags?.any), all: known(query.tags?.all), none: known(query.tags?.none) }),
  });
}

// ---------- asking about a query ----------

/** Whether it looks for something, rather than at everything or at some projects. */
export const isNarrowed = (query: TaskQuery): boolean =>
  Object.keys(query).some(field => !['version', 'projects', 'sort', 'group'].includes(field));

/** Whether there is anything in it worth saving as a filter. How the list is grouped is remembered anyway. */
export const isWorthSaving = (query: TaskQuery): boolean => isNarrowed(query) || query.projects !== undefined || query.sort !== undefined;

/** Text that is the same for two queries that ask the same: the order of fields and of values in a list means nothing. */
function canonicalText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalText).sort().join()}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).map(([field, of]) => `${field}:${canonicalText(of)}`).sort().join()}}`;
  return JSON.stringify(value);
}

export const sameQuery = (a: TaskQuery, b: TaskQuery): boolean => canonicalText(a) === canonicalText(b);

/** What the query keeps, one phrase for each condition, and how it is sorted. */
export function describeQuery(query: TaskQuery, projects: readonly Project[], tags: readonly Tag[]): string[] {
  const either = (words: readonly string[]) => words.join(' or ');
  const labels = <Value extends string>(values: readonly Value[] | undefined, of: Record<Value, string>) =>
    (values ? [either((Object.keys(of) as Value[]).filter(value => values.includes(value)).map(value => of[value]))] : []);
  const projectName = (id: string | null) => (id === null ? 'no project' : projectPath(projects, id).map(project => project.title).join(' / ') || 'a deleted project');
  const tagNames = (ids: readonly TagId[]) => {
    const named = tags.filter(tag => ids.includes(tag.id)).sort(compareTags).map(tag => `@${tag.title}`);
    return [...named, ...ids.filter(id => !tags.some(tag => tag.id === id)).map(() => 'a deleted tag')];
  };
  const { projects: within, tags: tagged, priority, maxEstimateMinutes, text, sort } = query;
  return [
    ...labels(query.show, SHOW_LABELS),
    ...labels(query.when, WHEN_LABELS),
    ...(within ? [`${within.exclude ? 'not in' : 'in'} ${either(within.ids.map(projectName))}${within.includeSubprojects || within.ids.every(id => id === null) ? '' : ' itself'}`] : []),
    ...labels(query.kinds, KIND_LABELS),
    ...(tagged?.any ? [either(tagNames(tagged.any))] : []),
    ...(tagged?.all ? [tagNames(tagged.all).join(' and ')] : []),
    ...(tagged?.none ? [`without ${either(tagNames(tagged.none))}`] : []),
    ...(priority ? [either(PRIORITY_CHOICES.filter(value => priority.includes(value)).map(value => PRIORITY_LABELS[value]))] : []),
    ...(maxEstimateMinutes === undefined ? [] : [`up to ${formatEstimate(maxEstimateMinutes)}`]),
    ...(text === undefined ? [] : [`“${text}”`]),
    ...(sort === undefined ? [] : [`sorted by ${SORT_LABELS[sort].toLowerCase()}`]),
  ];
}

// ---------- saved filters ----------

export const sortedFilters = (filters: readonly SavedFilter[]): SavedFilter[] => [...filters].sort(compareSiblings);

/** The position that puts a new filter last. Without one it follows the others that have none, which come after the rest. */
export const nextPosition = (filters: readonly SavedFilter[]): number | null => filters.some(filter => filter.position === null) ? null :
  filters.reduce((top, filter) => Math.max(top, filter.position ?? 0), 0) + 1;

/** The saved filters whose query names this project or tag, so that deleting it changes what they find. */
export function filtersNaming(id: ProjectId | TagId, filters: readonly SavedFilter[]): SavedFilter[] {
  return sortedFilters(filters).filter(filter => {
    const query = readStoredQuery(filter.query_json);
    if (!query.ok) return false;
    const { projects, tags } = query.value;
    return [...(projects?.ids ?? []), ...(tags?.any ?? []), ...(tags?.all ?? []), ...(tags?.none ?? [])].some(named => named === id);
  });
}

/** One line for a dialog about to delete a project or tag, or none when no saved filter names it. */
export function namedByLine(id: ProjectId | TagId, filters: readonly SavedFilter[]): string[] {
  const names = filtersNaming(id, filters).map(filter => `“${filter.title}”`);
  if (names.length === 0) return [];
  return [`${names.length === 1 ? 'The saved filter' : 'The saved filters'} ${names.join(', ')} ${names.length === 1 ? 'names' : 'name'} it and will need a change.`];
}

/** What narrows the task list now. */
export interface CurrentFilter {
  /** The saved filter that is open. */
  saved: SavedFilter | null;
  /** The filter as it stands, or null when the open one can't be read. */
  query: TaskQuery | null;
  /** Why the open filter can't be read. */
  problem: 'newer' | 'unreadable' | null;
  /** The open filter has changes that are not saved. */
  changed: boolean;
}

/** What to keep as the draft for `query`: none when it is what the open filter already asks, so that the filter is followed again. */
export function draftFor(query: TaskQuery, { saved }: CurrentFilter): TaskQuery | null {
  const stored = saved && readStoredQuery(saved.query_json);
  return stored?.ok && sameQuery(query, stored.value) ? null : query;
}

/**
 * The draft after a change of the open filter, another device's or this one's: none if it asked the same as the filter did
 * before or does now. Kept, such a draft would hide every later change.
 */
export function settledDraft(draft: TaskQuery | null, before: SavedFilter | undefined, now: SavedFilter | undefined): TaskQuery | null {
  if (!draft || !now || before?.query_json === now.query_json) return draft;
  const asks = tidyQuery(draft);
  const same = [before, now].some(filter => {
    const stored = filter && readStoredQuery(filter.query_json);
    return stored?.ok && sameQuery(asks, stored.value);
  });
  return same ? null : draft;
}

/**
 * `filterDraft` is what was chosen on this device: a filter of its own, or changes to the open saved one. While there is none
 * the saved one is followed, so an edit from another device shows at once.
 */
export function currentFilter({ filters, openFilterId, filterDraft, projects, tags }: {
  filters: readonly SavedFilter[];
  openFilterId: string | null;
  filterDraft: TaskQuery | null;
  projects: readonly Project[];
  tags: readonly Tag[];
}): CurrentFilter {
  const saved = filters.find(filter => filter.id === openFilterId) ?? null;
  // A sync can delete a project or tag that is being filtered by; that part ends with it. A saved filter says so instead.
  if (!saved) return { saved, query: filterDraft ? withoutMissing(filterDraft, projects, tags) : EMPTY_QUERY, problem: null, changed: false };
  const stored = readStoredQuery(saved.query_json);
  if (!stored.ok) return { saved, query: null, problem: stored.error, changed: false };
  const query = filterDraft ?? stored.value;
  return { saved, query, problem: null, changed: !sameQuery(tidyQuery(query), stored.value) };
}
