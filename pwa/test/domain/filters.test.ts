import { describe, expect, test } from 'vitest';
import type { ProjectId, TagId } from '@shared/parse';
import { parseTaskQuery, taskQueryText, type TaskQuery } from '@shared/taskQuery';
import {
  changedQuery, currentFilter, describeQuery, draftFor, EMPTY_QUERY, filtersNaming, isNarrowed, namedByLine, nextPosition, projectsToggled, sameQuery, settledDraft, showing, tagsWith, tidyQuery, toggledIn,
  withoutMissing, withProject,
} from '../../src/domain/filters';
import type { Tag } from '../../src/types';
import { makeFilter, makeProject } from '../helpers/fixtures';
import { tagRow } from '../helpers/syncFixtures';

const query = (fields: Record<string, unknown>): TaskQuery => {
  const parsed = parseTaskQuery({ version: 1, ...fields });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
};
const projects = [makeProject({ id: 'p_home1', title: 'Home' }), makeProject({ id: 'p_shed1', title: 'Shed', parent_id: 'p_home1' })];
const tags = [tagRow('g_phone', 'phone'), tagRow('g_quick', 'quick')] as unknown as Tag[];
const [PHONE, QUICK] = ['g_phone' as TagId, 'g_quick' as TagId];

describe('changing a query', () => {
  test('leaves out what is emptied, so that it can be stored', () => {
    expect(toggledIn(undefined, 'a')).toEqual(['a']);
    expect(toggledIn(['a', 'b'], 'a')).toEqual(['b']);
    expect(toggledIn(['a'], 'a')).toBeUndefined();
    expect(changedQuery(query({ priority: ['high'], text: 'x' }), { priority: undefined })).toStrictEqual({ version: 1, text: 'x' });
    expect(tagsWith({ any: [PHONE], none: [QUICK] }, { any: undefined })).toStrictEqual({ none: [QUICK] });
    expect(tagsWith({ any: [PHONE] }, { any: undefined })).toBeUndefined();
    expect(projectsToggled(query({ projects: { ids: [null], includeSubprojects: true } }), null)).toStrictEqual({ version: 1 });
  });

  test('keeps how the chosen projects are meant', () => {
    const excluding = query({ projects: { ids: ['p_home1'], includeSubprojects: false, exclude: true } });
    expect(projectsToggled(excluding, 'p_shed1' as ProjectId).projects).toEqual({ ids: ['p_home1', 'p_shed1'], includeSubprojects: false, exclude: true });
    const swapped = projectsToggled(projectsToggled(excluding, 'p_home1' as ProjectId), 'p_shed1' as ProjectId, excluding.projects);
    expect(swapped.projects).toEqual({ ids: ['p_shed1'], includeSubprojects: false, exclude: true });
    expect(projectsToggled(EMPTY_QUERY, null).projects).toEqual({ ids: [null], includeSubprojects: true });
  });

  test('the usual order follows the status, and a chosen one stays', () => {
    expect(showing(query({ show: ['done'], sort: 'updated' }), ['ready'])).toStrictEqual({ version: 1, show: ['ready'] });
    expect(showing(query({ show: ['done'], sort: 'title' }), undefined)).toStrictEqual({ version: 1, sort: 'title' });
    expect(showing(query({ show: ['done'], sort: 'date' }), ['done', 'ready']).sort).toBe('date');
  });

  test('spaces typed around the text are not part of it', () => {
    expect(tidyQuery({ version: 1, text: ' milk ' })).toStrictEqual({ version: 1, text: 'milk' });
    expect(tidyQuery({ version: 1, text: '  ' })).toStrictEqual({ version: 1 });
  });

  test('a chosen project takes the place of the projects it names', () => {
    expect(withProject(query({ projects: { ids: ['p_shed1'], includeSubprojects: false } }), 'p_home1').projects).toEqual({ ids: ['p_home1'], includeSubprojects: true });
  });

  test('loses what was deleted', () => {
    const named = query({ projects: { ids: ['p_goner', 'p_home1'], includeSubprojects: true }, tags: { any: ['g_goner'], none: ['g_goner', 'g_quick'] } });
    expect(withoutMissing(named, projects, tags)).toStrictEqual(query({ projects: { ids: ['p_home1'], includeSubprojects: true }, tags: { none: ['g_quick'] } }));
    expect(withoutMissing(query({ projects: { ids: ['p_goner'], includeSubprojects: true } }), projects, tags)).toStrictEqual({ version: 1 });
  });
});

describe('asking about a query', () => {
  test('two that ask the same are the same, in whatever order they were put together', () => {
    expect(sameQuery(query({ priority: ['high', 'low'], text: 'a' }), query({ text: 'a', priority: ['low', 'high'] }))).toBe(true);
    expect(sameQuery(query({ priority: ['high'] }), query({ priority: ['low'] }))).toBe(false);
    expect(sameQuery(query({ tags: { any: ['g_phone'] } }), query({ tags: { all: ['g_phone'] } }))).toBe(false);
  });

  test('projects, sorting and grouping alone do not look for anything', () => {
    expect(isNarrowed(query({ projects: { ids: [null], includeSubprojects: true }, sort: 'title', group: 'project' }))).toBe(false);
    expect(isNarrowed(query({ show: ['ready'] }))).toBe(true);
  });

  test('is told in words, with what was deleted', () => {
    expect(describeQuery(query({
      show: ['done', 'ready'], when: ['week'], projects: { ids: ['p_shed1', null], includeSubprojects: true }, kinds: ['plan'], tags: { any: ['g_quick', 'g_phone'], none: ['g_goner'] },
      priority: ['low', 'urgent'], maxEstimateMinutes: 60, text: 'paint', sort: 'updated',
    }), projects, tags)).toEqual([
      'Ready or Done', 'Next 7 days', 'in Home / Shed or no project', 'Plan', '@phone or @quick', 'without a deleted tag', 'Urgent or Low', 'up to 1h', '“paint”', 'sorted by last change',
    ]);
    expect(describeQuery(query({ projects: { ids: ['p_home1'], includeSubprojects: false, exclude: true }, tags: { all: ['g_quick', 'g_phone'] } }), projects, tags))
      .toEqual(['not in Home itself', '@phone and @quick']);
  });
});

describe('saved filters', () => {
  test('a draft gives way once the filter has moved on from what it says', () => {
    const asking = (text: string) => makeFilter({ id: 'f_open1', query_json: taskQueryText(query({ text })) });
    const [milk, eggs] = [asking('milk'), asking('eggs')];
    expect(settledDraft(query({ text: 'eggs' }), milk, eggs)).toBeNull();
    expect(settledDraft({ version: 1, text: 'milk ' }, milk, eggs)).toBeNull();
    const own = query({ text: 'flour' });
    expect(settledDraft(own, milk, eggs)).toBe(own);
    // Not while nothing happened to it: a space being typed would vanish.
    const typing = { version: 1, text: 'milk ' } as const;
    expect(settledDraft(typing, milk, asking('milk'))).toBe(typing);
    expect(settledDraft(own, milk, undefined)).toBe(own);
  });

  const byPhone = makeFilter({ id: 'f_phone', title: 'Calls', position: 2, query_json: taskQueryText(query({ tags: { none: ['g_phone'] } })) });
  const home = makeFilter({ id: 'f_home1', title: 'House', position: null, query_json: taskQueryText(query({ projects: { ids: ['p_home1'], includeSubprojects: true }, tags: { any: ['g_phone'] } })) });
  const newer = makeFilter({ id: 'f_newer', query_json: '{"version":2}' });
  const filters = [home, byPhone, newer];

  test('a new one goes last', () => {
    expect([nextPosition([]), nextPosition([byPhone]), nextPosition(filters)]).toEqual([1, 3, null]);
  });

  test('the ones that name a project or tag are named before it is deleted', () => {
    expect(filtersNaming(PHONE, filters).map(filter => filter.id)).toEqual(['f_phone', 'f_home1']);
    expect(namedByLine('p_home1' as ProjectId, filters)).toEqual(['The saved filter “House” names it and will need a change.']);
    expect(namedByLine(PHONE, filters)).toEqual(['The saved filters “Calls”, “House” name it and will need a change.']);
    expect(namedByLine(QUICK, filters)).toEqual([]);
  });

  const current = (openFilterId: string | null, filterDraft: TaskQuery | null = null) => currentFilter({ filters, openFilterId, filterDraft, projects, tags });

  test('an open one is followed until it is changed here', () => {
    expect(current('f_home1')).toMatchObject({ saved: home, changed: false, problem: null });
    expect(current('f_home1', query({ tags: { any: ['g_phone'] }, projects: { includeSubprojects: true, ids: ['p_home1'] } })).changed).toBe(false);
    expect(current('f_home1', query({ text: 'x' }))).toMatchObject({ changed: true, query: { text: 'x' } });
  });

  test('changing it back leaves nothing changed, so it is followed again', () => {
    const open = current('f_phone');
    expect(draftFor(query({ tags: { none: ['g_phone'] } }), open)).toBeNull();
    // A space being typed is kept.
    expect(draftFor({ version: 1, tags: { none: [PHONE] }, text: ' ' }, open)).not.toBeNull();
    expect(draftFor(EMPTY_QUERY, current(null))).toEqual(EMPTY_QUERY);
  });

  test('one from a newer app is not guessed at, and a deleted one leaves the list as it is', () => {
    expect(current('f_newer')).toMatchObject({ saved: newer, query: null, problem: 'newer' });
    expect(current('f_goner', query({ text: 'x' }))).toEqual({ saved: null, query: { version: 1, text: 'x' }, problem: null, changed: false });
  });
});
