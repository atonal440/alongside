import { describe, expect, test } from 'vitest';
import { TASK_TAGS_MAX } from '@shared/wire/rows';
import {
  addDraft, changedPlanning, describePlanningFilter, formatEstimate, matchesPlanning, NO_PLANNING_FILTER, parseEstimate, planningInput, tagsOn, toggled,
} from '../../src/domain/planning';
import { makeTask } from '../helpers/fixtures';
import { tagRow } from '../helpers/syncFixtures';
import type { Tag } from '../../src/types';

const tag = (id: string, title: string, position: number | null = null) => tagRow(id, title, { position }) as unknown as Tag;
const PHONE = tag('g_phone', 'phone');
const HOME = tag('g_homee', 'Home');
const TAGS = [PHONE, HOME];
const tagged = (...ids: string[]) => makeTask({ tag_ids: JSON.stringify(ids.sort()) });
const draft = (text: string, row = makeTask()) => ({ ...planningInput(row).tags, draft: text });

describe('estimates', () => {
  test.each([[5, '5m'], [60, '1h'], [90, '1h 30m'], [60_000, '1000h']])('%i minutes reads %s, and is read back', (minutes, text) => {
    expect(formatEstimate(minutes)).toBe(text);
    expect(parseEstimate(text)).toEqual({ ok: true, value: minutes });
  });

  test('a bare number is minutes, and empty is no estimate', () => {
    expect(parseEstimate(' 25 ')).toEqual({ ok: true, value: 25 });
    expect(parseEstimate('1.5h')).toEqual({ ok: true, value: 90 });
    expect(parseEstimate(' ')).toEqual({ ok: true, value: null });
  });

  test.each(['0', 'soon', '2h later', '60001', '-5', '1h 30'])('%s is refused', text => {
    expect(parseEstimate(text).ok).toBe(false);
  });
});

test('tags on a row come in list order, without ids whose tag is gone', () => {
  expect(tagsOn(tagged('g_phone', 'g_homee', 'g_gonee'), TAGS)).toEqual([HOME, PHONE]);
  expect(tagsOn(tagged('g_phone', 'g_homee'), [tag('g_phone', 'phone', 1), HOME]).map(t => t.title)).toEqual(['phone', 'Home']);
});

describe('picking tags', () => {
  test('a typed name is the tag that has it, whatever its case, or a new one', () => {
    expect(addDraft(draft('@home '), TAGS)).toEqual({ ok: true, value: { ids: ['g_homee'], newTitles: [], draft: '' } });
    expect(addDraft(draft('Deep work'), TAGS)).toEqual({ ok: true, value: { ids: [], newTitles: ['Deep work'], draft: '' } });
    expect(addDraft({ ids: [], newTitles: ['Deep work' as Tag['title']], draft: 'deep WORK' }, TAGS)).toMatchObject({ value: { newTitles: ['Deep work'] } });
  });

  test('refuses a name that can’t be a tag, and more tags than a task holds', () => {
    expect(addDraft(draft('x'.repeat(51)), TAGS).ok).toBe(false);
    expect(addDraft(draft('@#odd'), TAGS).ok).toBe(false);
    const full = tagged(...Array.from({ length: TASK_TAGS_MAX }, (_, i) => `g_${String(i).padStart(5, '0')}`));
    expect(addDraft(draft('phone', full), TAGS)).toEqual({ ok: false, error: `At most ${TASK_TAGS_MAX} tags.` });
  });
});

describe('changedPlanning', () => {
  const row = makeTask({ priority: 'low', estimate_minutes: 90, tag_ids: '["g_homee"]' });

  test('an untouched form changes nothing', () => {
    expect(changedPlanning(planningInput(row), TAGS, row)).toEqual({ ok: true, value: {} });
    expect(changedPlanning(planningInput(), TAGS)).toEqual({ ok: true, value: {} });
  });

  test('says what to put on, take off and make, counting a name typed but not added', () => {
    const input = { priority: 'high' as const, estimate: '', tags: { ids: [PHONE.id], newTitles: [], draft: 'errand' } };
    expect(changedPlanning(input, TAGS, row)).toEqual({ ok: true, value: { priority: 'high', estimate_minutes: null, tags: { add: ['g_phone'], remove: ['g_homee'], create: ['errand'] } } });
  });

  test('reports each field that can’t be read', () => {
    const result = changedPlanning({ priority: 'low', estimate: 'soon', tags: draft('@@') }, TAGS, row);
    expect(!result.ok && Object.keys(result.error)).toEqual(['estimate', 'tags']);
  });
});

describe('filtering', () => {
  const matches = (over: Partial<typeof NO_PLANNING_FILTER>) => (task: Parameters<typeof matchesPlanning>[0]) => matchesPlanning(task, { ...NO_PLANNING_FILTER, ...over });

  test('fields must all hold, and any value in one will do', () => {
    const task = makeTask({ priority: 'high', estimate_minutes: 30, tag_ids: '["g_phone"]' });
    expect(matches({})(task)).toBe(true);
    expect(matches({ tagIds: [HOME.id, PHONE.id], priorities: ['high', 'urgent'], maxEstimateMinutes: 30 })(task)).toBe(true);
    expect(matches({ tagIds: [PHONE.id], priorities: ['low'] })(task)).toBe(false);
    expect(matches({ maxEstimateMinutes: 15 })(task)).toBe(false);
  });

  test('a task without an estimate is not one that is short', () => {
    expect(matches({ maxEstimateMinutes: 120 })(makeTask())).toBe(false);
  });

  test('is described in a few words', () => {
    expect(describePlanningFilter({ tagIds: [PHONE.id], priorities: ['low', 'urgent'], maxEstimateMinutes: 60 }, TAGS)).toBe('@phone, Urgent, Low, up to 1h');
  });

  test('toggled adds what is missing and removes what is there', () => {
    expect(toggled(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggled(['a', 'b'], 'a')).toEqual(['b']);
  });
});
