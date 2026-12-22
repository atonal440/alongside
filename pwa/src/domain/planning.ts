import { PRIORITIES, parseSchema, type Priority, type TagId } from '@shared/parse';
import { err, ok, type Result } from '@shared/result';
import { readMarks } from '@shared/quickadd/marks';
import { compareTags, tagIdsOf, tagTitleKey } from '@shared/tags';
import { TagTitleSchema } from '@shared/wire/tagCommands';
import { EMPTY_PLANNING_FIELDS, ESTIMATE_MINUTES_MAX, TASK_TAGS_MAX } from '@shared/wire/rows';
import type { Tag, Task } from '../types';

/** Priority, estimate and tags: how they are written, typed and filtered by. Tasks and routines share all of it. */

export type TagTitle = Tag['title'];

export const PRIORITY_LABELS: Record<Priority, string> = { none: 'No priority', low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };
/** Most pressing first, as they are offered. */
export const PRIORITY_CHOICES: readonly Priority[] = [...PRIORITIES].reverse();

/** "45m", "2h" or "1h 30m". */
export function formatEstimate(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [...(hours > 0 ? [`${hours}h`] : []), ...(rest > 0 || hours === 0 ? [`${rest}m`] : [])].join(' ');
}

const NO_NAMES = { projects: [], tags: [] };

/** An estimate as typed in a form: what quick-add takes after `~`, or a bare number of minutes. Empty is no estimate. */
export function parseEstimate(typed: string): Result<number | null, string> {
  const text = typed.trim();
  if (text === '') return ok(null);
  const { estimateMinutes, rest } = readMarks(`~${/^\d+$/.test(text) ? `${text}m` : text}`, NO_NAMES);
  if (estimateMinutes !== null && rest === '') return ok(estimateMinutes);
  return err(`Write a time such as 45m, 2h or 1h 30m, up to ${ESTIMATE_MINUTES_MAX / 60} hours.`);
}

/** The tags a task or routine carries, in list order. An id whose tag is gone is left out. */
export function tagsOn(row: { tag_ids: string }, tags: readonly Tag[]): Tag[] {
  const ids = tagIdsOf(row);
  return ids.length === 0 ? [] : tags.filter(tag => ids.includes(tag.id)).sort(compareTags);
}

// ---------- picking tags ----------

/** What a tag picker holds: tags that exist, names to make into tags when the form is saved, and text not added yet. */
export interface PickedTags {
  ids: readonly TagId[];
  newTitles: readonly TagTitle[];
  draft: string;
}

/**
 * Add the typed text to the picked tags: the tag of that name, or a new one. Saving a form does this too, so a name
 * typed without pressing Enter is not lost.
 */
export function addDraft(picked: PickedTags, tags: readonly Tag[]): Result<PickedTags, string> {
  const typed = picked.draft.trim().replace(/^@/, '').trim();
  if (typed === '') return ok({ ...picked, draft: '' });
  const title = parseSchema(TagTitleSchema, typed);
  if (!title.ok) return err(title.error[0]?.message ?? 'That can’t be a tag name.');
  const key = tagTitleKey(typed);
  const existing = tags.find(tag => tagTitleKey(tag.title) === key);
  const already = existing ? picked.ids.includes(existing.id) : picked.newTitles.some(other => tagTitleKey(other) === key);
  if (already) return ok({ ...picked, draft: '' });
  if (picked.ids.length + picked.newTitles.length >= TASK_TAGS_MAX) return err(`At most ${TASK_TAGS_MAX} tags.`);
  return ok(existing
    ? { ...picked, ids: [...picked.ids, existing.id], draft: '' }
    : { ...picked, newTitles: [...picked.newTitles, title.value], draft: '' });
}

/** Tags to put on, take off, and make first. An edit is queued as this change, so tags added on another device stay. */
export interface TagChange {
  add: readonly TagId[];
  remove: readonly TagId[];
  create: readonly TagTitle[];
}

function tagChange(picked: PickedTags, row: { tag_ids: string }): TagChange | null {
  const before = tagIdsOf(row);
  const add = picked.ids.filter(id => !before.includes(id));
  const remove = before.filter(id => !picked.ids.includes(id));
  return add.length + remove.length + picked.newTitles.length === 0 ? null : { add, remove, create: picked.newTitles };
}

// ---------- the fields of a form ----------

export type PlanningFields = Pick<Task, 'priority' | 'estimate_minutes' | 'tag_ids'>;

/** The three fields as a task or routine form holds them while they are edited. */
export interface PlanningInput {
  priority: Priority;
  estimate: string;
  tags: PickedTags;
}

export const planningInput = (row: PlanningFields = EMPTY_PLANNING_FIELDS): PlanningInput => ({
  priority: row.priority,
  estimate: row.estimate_minutes === null ? '' : formatEstimate(row.estimate_minutes),
  tags: { ids: tagIdsOf(row), newTitles: [], draft: '' },
});

export type PlanningErrors = Partial<Record<'estimate' | 'tags', string>>;

/** What a form changed since it was opened on `row`. Fields left alone are left out, so another device's edit to them survives. */
export function changedPlanning(input: PlanningInput, tags: readonly Tag[], row: PlanningFields = EMPTY_PLANNING_FIELDS):
  Result<{ priority?: Priority; estimate_minutes?: number | null; tags?: TagChange }, PlanningErrors> {
  const estimate = parseEstimate(input.estimate);
  const picked = addDraft(input.tags, tags);
  if (!estimate.ok || !picked.ok) return err({ ...(estimate.ok ? {} : { estimate: estimate.error }), ...(picked.ok ? {} : { tags: picked.error }) });
  const change = tagChange(picked.value, row);
  return ok({
    ...(input.priority !== row.priority ? { priority: input.priority } : {}),
    ...(estimate.value !== row.estimate_minutes ? { estimate_minutes: estimate.value } : {}),
    ...(change ? { tags: change } : {}),
  });
}

// ---------- filtering ----------

/** What the task list can be narrowed by besides project and text. Different fields must all hold; any value in a field will do. */
export interface PlanningFilter {
  tagIds: readonly TagId[];
  priorities: readonly Priority[];
  /** Tasks without an estimate don't match. */
  maxEstimateMinutes: number | null;
}

export const NO_PLANNING_FILTER: PlanningFilter = { tagIds: [], priorities: [], maxEstimateMinutes: null };

/** How many of its conditions a filter uses. */
export const planningFilterSize = (filter: PlanningFilter): number =>
  filter.tagIds.length + filter.priorities.length + (filter.maxEstimateMinutes === null ? 0 : 1);

/** What a filter keeps, in a few words. */
export function describePlanningFilter({ tagIds, priorities, maxEstimateMinutes }: PlanningFilter, tags: readonly Tag[]): string {
  return [
    ...tags.filter(tag => tagIds.includes(tag.id)).sort(compareTags).map(tag => `@${tag.title}`),
    ...PRIORITY_CHOICES.filter(priority => priorities.includes(priority)).map(priority => PRIORITY_LABELS[priority]),
    ...(maxEstimateMinutes === null ? [] : [`up to ${formatEstimate(maxEstimateMinutes)}`]),
  ].join(', ');
}

export function matchesPlanning(row: PlanningFields, { tagIds, priorities, maxEstimateMinutes }: PlanningFilter): boolean {
  return (priorities.length === 0 || priorities.includes(row.priority))
    && (maxEstimateMinutes === null || (row.estimate_minutes !== null && row.estimate_minutes <= maxEstimateMinutes))
    && (tagIds.length === 0 || tagIdsOf(row).some(id => tagIds.includes(id)));
}

/** `items` with `item` taken out if it is there, or added if it is not. */
export const toggled = <T,>(items: readonly T[], item: T): T[] => (items.includes(item) ? items.filter(other => other !== item) : [...items, item]);
