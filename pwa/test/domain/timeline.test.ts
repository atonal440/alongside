import { describe, expect, test } from 'vitest';
import type { Timezone } from '@shared/parse';
import { agendaDays, planDay, type BoardFilter } from '../../src/domain/board';
import { comingOccurrences, reminderMarks } from '../../src/domain/timeline';
import type { Duty, Reminder } from '../../src/types';
import { makeProject, makeTask } from '../helpers/fixtures';
import { dutyRow, reminderRow } from '../helpers/syncFixtures';

// The day an instant falls on is read in the device's zone.
process.env.TZ = 'UTC';

const NOW = '2026-12-22T11:00:00.000Z';
const TODAY = '2026-12-22';
const UTC = 'UTC' as Timezone;
const ALL: BoardFilter = { projectId: null, query: { version: 1 }, projects: [], tags: [] };
const duty = (id: string, extra: Record<string, unknown> = {}) => dutyRow(id, {
  status: 'active', rrule: 'FREQ=DAILY', dtstart: '2026-12-01T12:00:00Z', timezone: null, next_occurrence_at: '2026-12-23T12:00:00Z', ...extra,
}) as unknown as Duty;
const reminder = (id: string, extra: Record<string, unknown> = {}) => reminderRow(id, { task_id: 't_test1', ...extra }) as unknown as Reminder;
const at = (instant: string) => ({ trigger_json: `{"kind":"at","at":"${instant}"}` });
const days = (duties: Duty[], filter = ALL) => comingOccurrences(duties, filter, NOW).map(o => o.day);

describe('comingOccurrences', () => {
  test('runs from the next occurrence through the last day of the strip', () => {
    expect(days([duty('d_a')])).toEqual(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28']);
    expect(days([duty('d_a', { next_occurrence_at: '2026-12-27T12:00:00Z' })])).toEqual(['2026-12-27', '2026-12-28']);
  });

  test('keeps a timed routine on its local clock time', () => {
    const [first] = comingOccurrences([duty('d_a', {
      dtstart: '2026-12-01T17:00:00Z', timezone: 'America/Los_Angeles', next_occurrence_at: '2026-12-22T17:00:00Z',
    })], ALL, NOW);
    expect(first).toMatchObject({ at: expect.stringMatching(/^2026-12-22T17:00/), allDay: false, day: TODAY });
  });

  test('skips routines that make nothing, and ones the filter hides', () => {
    expect(days([duty('d_a', { status: 'paused' }), duty('d_b', { next_occurrence_at: null })])).toEqual([]);
    const home = duty('d_a', { title: 'Water plants', project_id: 'p_home', rrule: 'FREQ=WEEKLY', dtstart: '2026-12-02T12:00:00Z' });
    expect(days([home], { ...ALL, projectId: 'p_home', projects: [makeProject({ id: 'p_home' })] })).toEqual(['2026-12-23']);
    expect(days([home], { ...ALL, projectId: 'p_other' })).toEqual([]);
    expect(days([home], { ...ALL, query: { version: 1, text: 'house' }, projects: [makeProject({ id: 'p_home', title: 'House' })] })).toEqual(['2026-12-23']);
    expect(days([home], { ...ALL, query: { version: 1, text: 'taxes' } })).toEqual([]);
    const archived = [makeProject({ id: 'p_home', status: 'archived' })];
    for (const projectId of [null, 'p_home']) expect(days([home], { ...ALL, projectId, projects: archived })).toEqual([]);
  });

  test('hours in the rule make timed tasks, even in a routine without a zone', () => {
    const found = comingOccurrences([duty('d_a', { rrule: 'FREQ=DAILY;BYHOUR=9,12', next_occurrence_at: '2026-12-28T09:00:00Z' })], ALL, NOW);
    expect(found.map(o => [o.at.slice(0, 16), o.allDay])).toEqual([['2026-12-28T09:00', false], ['2026-12-28T12:00', true]]);
  });

  test('a routine too crowded to list shows only its next one', () => {
    const crowded = { rrule: 'FREQ=DAILY;BYHOUR=9,10,11,12,13,14;BYMINUTE=0,30', timezone: 'UTC', next_occurrence_at: '2026-12-23T09:30:00Z' };
    expect(days([duty('d_a', crowded)])).toEqual(['2026-12-23']);

    expect(days([duty('d_a', { rrule: 'FREQ=MINUTELY', timezone: 'UTC', next_occurrence_at: '2026-12-22T11:01:00Z' })])).toEqual([TODAY]);
  });
});

describe('reminderMarks', () => {
  const task = makeTask({ title: 'Call the bank', due_date: '2026-12-23T12:00:00.000Z', due_all_day: true });

  test('shows a waiting reminder when it rings, under its own title or the task\'s', () => {
    const marks = reminderMarks([reminder('r_a', at('2026-12-22T15:00:00Z')), reminder('r_b', { title: 'Find the card', ...at('2026-12-22T16:00:00Z') })], [task], [], UTC, ALL, NOW);
    expect(marks.map(m => [m.title, m.at, m.taskId])).toEqual([
      ['Call the bank', '2026-12-22T15:00:00Z', 't_test1'], ['Find the card', '2026-12-22T16:00:00Z', 't_test1'],
    ]);
  });

  test('a snoozed reminder sits at the snooze', () => {
    const fire = '2026-12-22T09:00:00Z';
    const [mark] = reminderMarks([reminder('r_a', { ...at(fire), snoozed_until: '2026-12-22T14:00:00Z', snoozed_fire_at: fire })], [task], [], UTC, ALL, NOW);
    expect(mark?.at).toBe('2026-12-22T14:00:00Z');
  });

  test('leaves out reminders that will not ring or that the filter hides', () => {
    const follows = reminder('r_a', { trigger_json: '{"kind":"task_date","role":"target","offset":{"kind":"calendar_days","days":0,"localTime":"09:00"}}' });
    expect(reminderMarks([follows], [task], [], null, ALL, NOW)).toEqual([]);
    expect(reminderMarks([follows], [task], [], UTC, ALL, NOW).map(m => m.at)).toEqual(['2026-12-23T09:00:00Z']);
    expect(reminderMarks([follows], [{ ...task, status: 'done' }], [], UTC, ALL, NOW)).toEqual([]);
    expect(reminderMarks([follows], [task], [], UTC, { ...ALL, query: { version: 1, text: 'taxes' } }, NOW)).toEqual([]);
    expect(reminderMarks([reminder('r_b', { task_id: null })], [task], [], UTC, ALL, NOW)).toEqual([]);
  });
});

describe('a day with reminders and routines', () => {
  const occurrences = comingOccurrences([
    duty('d_day', { rrule: 'FREQ=WEEKLY', dtstart: '2026-12-02T12:00:00Z' }),
    duty('d_hour', { rrule: 'FREQ=WEEKLY', dtstart: '2026-12-02T09:00:00Z', timezone: 'UTC', next_occurrence_at: '2026-12-23T09:00:00Z' }),
  ], ALL, NOW);
  const reminders = reminderMarks([reminder('r_a', at('2026-12-23T09:10:00Z'))], [makeTask()], [], UTC, ALL, NOW);

  test('puts what has a time on the hours and the rest in the list', () => {
    const plan = planDay([], '2026-12-23', NOW, { reminders, occurrences });
    expect(plan.timeline.map(e => [e.kind, e.startMin, e.lane, e.lanes])).toEqual([['occurrence', 540, 0, 2], ['reminder', 550, 1, 2]]);
    expect(plan.coming.map(o => o.dutyId)).toEqual(['d_day']);
    expect(planDay([], TODAY, NOW, { reminders, occurrences })).toMatchObject({ timeline: [], coming: [] });
  });

  test('the strip counts coming tasks, not reminders', () => {
    expect(agendaDays([], NOW, occurrences).slice(0, 2)).toEqual([{ day: TODAY, count: 0 }, { day: '2026-12-23', count: 2 }]);
  });
});
