import { describe, expect, test } from 'vitest';
import { agendaDays, buildBoard, buildDone, dueChip, dueMove, hourRange, moveRefusal, planDay, projectColumns, projectSections, shiftDay, todayKey, type BoardItem, type TimelineEvent } from '../../src/domain/board';
import { tagRow } from '../helpers/syncFixtures';
import type { Tag } from '../../src/types';
import type { TaskQuery } from '@shared/taskQuery';
import { makeLink, makeProject, makeTask } from '../helpers/fixtures';

// Monday 21 December 2026, 11:05 local. Dates below are built in local time so the tests hold in any zone.
const NOW = new Date(2026, 11, 21, 11, 5).toISOString();
const TODAY = todayKey(NOW);
const at = (dayOffset: number, hour = 12, minute = 0) => new Date(2026, 11, 21 + dayOffset, hour, minute).toISOString();
const allDay = (dayOffset: number) => ({ due_date: `${shiftDay(TODAY, dayOffset)}T12:00:00Z`, due_all_day: true });
const timed = (dayOffset: number, hour: number, minute = 0) => ({ due_date: at(dayOffset, hour, minute), due_all_day: false });
const board = (tasks: ReturnType<typeof makeTask>[], links: ReturnType<typeof makeLink>[] = [], projectId: string | null = null) =>
  buildBoard(tasks, links, NOW, { projectId, query: asking(''), projects: projectId === null ? [] : [makeProject({ id: projectId })], tags: [] });
/** A query with this text, if any. */
const asking = (text: string): TaskQuery => ({ version: 1, ...(text === '' ? {} : { text }) });
const bucketOf = (task: ReturnType<typeof makeTask>) => board([task])[0]?.bucket;

describe('shiftDay', () => {
  test('moves by calendar days across month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('archived projects', () => {
  const projects = [
    makeProject({ id: 'p_home', title: 'Home', status: 'archived', parent_id: null }),
    makeProject({ id: 'p_garden', title: 'Garden', parent_id: 'p_home' }),
    makeProject({ id: 'p_work', title: 'Work', parent_id: null }),
  ];
  const tasks = [
    makeTask({ id: 't_weeds', project_id: 'p_garden', ...allDay(0) }),
    makeTask({ id: 't_dug', project_id: 'p_garden', status: 'done' }),
    makeTask({ id: 't_mail', project_id: 'p_work' }),
  ];
  const listed = (projectId: string | null, query = '') => buildBoard(tasks, [], NOW, { projectId, query: asking(query), projects, tags: [] }).map(i => i.task.id);

  test('hide the open tasks of their whole tree, even from a search, and keep finished ones', () => {
    expect(listed(null)).toEqual(['t_mail']);
    expect(listed(null, 'garden')).toEqual([]);
    expect(buildDone(tasks, [], NOW, { projectId: null, query: asking(''), projects, tags: [] }).map(i => i.task.id)).toEqual(['t_dug']);
  });

  test('show their tasks, by date as usual, when one of them is opened', () => {
    expect(listed('p_home')).toEqual(['t_weeds']);
    expect(listed('p_garden')).toEqual(['t_weeds']);
    expect(buildBoard(tasks, [], NOW, { projectId: 'p_home', query: asking(''), projects, tags: [] })[0]?.bucket).toBe('today');
  });
});

describe('grouping by project', () => {
  const projects = [
    makeProject({ id: 'p_home', title: 'Home', position: 2 }),
    makeProject({ id: 'p_garden', title: 'Garden', parent_id: 'p_home' }),
    makeProject({ id: 'p_beds', title: 'Beds', parent_id: 'p_garden' }),
    makeProject({ id: 'p_work', title: 'Work', position: 1 }),
    makeProject({ id: 'p_old', title: 'Old', status: 'archived' }),
  ];
  const tasks = [
    makeTask({ id: 't_loose' }),
    makeTask({ id: 't_later', project_id: 'p_home', defer_kind: 'someday' }),
    makeTask({ id: 't_home', project_id: 'p_home' }),
    makeTask({ id: 't_step', project_id: 'p_home', parent_id: 't_home', ...allDay(0) }),
    makeTask({ id: 't_deep', title: 'Deep', project_id: 'p_home', parent_id: 't_step', ...allDay(1) }),
    makeTask({ id: 't_beds', project_id: 'p_beds', ...allDay(0) }),
    makeTask({ id: 't_over', project_id: 'p_work', status: 'done' }),
    makeTask({ id: 't_left', project_id: 'p_work', parent_id: 't_over' }),
    makeTask({ id: 't_gone', project_id: 'p_old' }),
  ];
  const by = (projectId: string | null, query = '') => {
    const filter = { projectId, query: asking(query), projects, tags: [] };
    return { filter, items: buildBoard(tasks, [], NOW, filter) };
  };
  const sections = (projectId: string | null, query = '', keep: (item: BoardItem) => boolean = () => true) => {
    const { filter, items } = by(projectId, query);
    return projectSections(items.filter(keep), tasks, filter).map(s => [s.title, ...s.items.map(i => i.task.id)]);
  };

  test('lists every task once in tree order: steps under their parent, put-off tasks last, no project at the end', () => {
    expect(sections(null)).toEqual([['Work', 't_left'], ['Home', 't_home', 't_later'], ['Home / Garden / Beds', 't_beds'], ['No project', 't_loose']]);
  });

  test('inside a project, its own tasks come first and paths start below it', () => {
    expect(sections('p_home')).toEqual([['Home', 't_home', 't_later'], ['Garden / Beds', 't_beds']]);
    expect(sections('p_old')).toEqual([['Old', 't_gone']]);
  });

  test('a step gets its own row when what it is under is filtered out', () => {
    expect(sections(null, 'deep')).toEqual([['Home', 't_deep']]);
    // Both match, so both are listed, as they are by date.
    expect(sections('p_home', 'home')[0]).toEqual(['Home', 't_step', 't_deep', 't_home', 't_later']);
    expect(sections(null, '', item => item.bucket === 'today')).toEqual([['Home', 't_step'], ['Home / Garden / Beds', 't_beds']]);
  });

  test('columns are the projects one level down, empty ones included', () => {
    const { filter, items } = by(null);
    const shape = (columns: ReturnType<typeof projectColumns>) => columns.map(c => [c.title, ...c.sections.map(s => s.title)]);
    expect(shape(projectColumns(items, tasks, filter))).toEqual([['Work', 'Work'], ['Home', 'Home', 'Garden', 'Garden / Beds'], ['No project', 'No project']]);
    expect(shape(projectColumns([], tasks, by('p_home').filter))).toEqual([['Home', 'Home'], ['Garden', 'Garden', 'Beds']]);
  });
});

describe('buildBoard buckets', () => {
  test('places an open task by its due day', () => {
    expect(bucketOf(makeTask({ ...allDay(-1) }))).toBe('overdue');
    expect(bucketOf(makeTask({ ...allDay(0) }))).toBe('today');
    expect(bucketOf(makeTask({ ...timed(0, 9) }))).toBe('today');
    expect(bucketOf(makeTask({ ...allDay(1) }))).toBe('week');
    expect(bucketOf(makeTask({ ...allDay(6) }))).toBe('week');
    expect(bucketOf(makeTask({ ...allDay(7) }))).toBe('later');
    expect(bucketOf(makeTask())).toBe('undated');
  });

  test('deferred and someday tasks leave the date buckets', () => {
    expect(bucketOf(makeTask({ ...allDay(0), defer_kind: 'until', defer_until: '2099-01-01T00:00:00.000Z' }))).toBe('deferred');
    expect(bucketOf(makeTask({ ...allDay(0), available_from: '{"kind":"instant","at":"2099-01-01T09:00:00Z","timezone":"UTC"}' }))).toBe('deferred');
    expect(bucketOf(makeTask({ ...allDay(0), defer_kind: 'someday' }))).toBe('someday');
  });

  test('keeps steps under their parent instead of listing them', () => {
    const items = board([
      makeTask({ id: 't_parent', title: 'Parent' }),
      makeTask({ id: 't_b', title: 'B', parent_id: 't_parent', position: 2 }),
      makeTask({ id: 't_a', title: 'A', parent_id: 't_parent', position: 1 }),
    ]);
    expect(items.map(i => i.task.id)).toEqual(['t_parent']);
    expect(items[0]?.steps.map(s => s.id)).toEqual(['t_a', 't_b']);
  });

  test('also lists a step that has its own date, with its parent', () => {
    const items = board([
      makeTask({ id: 't_parent', title: 'Parent' }),
      makeTask({ id: 't_step', parent_id: 't_parent', ...allDay(0) }),
    ]);
    expect(items.map(i => [i.task.id, i.bucket, i.parent?.id])).toEqual([['t_step', 'today', 't_parent'], ['t_parent', 'undated', undefined]]);
  });

  test('lists a step that a search matches, or that is deferred itself', () => {
    const tasks = [
      makeTask({ id: 't_trip', title: 'Plan trip' }),
      makeTask({ id: 't_passport', title: 'Renew passport', parent_id: 't_trip', position: 1 }),
      makeTask({ id: 't_hotel', title: 'Book hotel', parent_id: 't_trip', position: 2, defer_kind: 'someday' }),
      makeTask({ id: 't_visa', title: 'Passport photos', parent_id: 't_trip', status: 'done' }),
    ];
    const filter = { projectId: null, query: asking('passport'), projects: [], tags: [] };
    expect(buildBoard(tasks, [], NOW, filter).map(i => i.task.id)).toEqual(['t_passport']);
    expect(buildDone(tasks, [], NOW, filter).map(i => i.task.id)).toEqual(['t_visa']);
    expect(board(tasks).map(i => [i.task.id, i.bucket])).toEqual(expect.arrayContaining([['t_trip', 'undated'], ['t_hotel', 'someday']]));
    expect(board(tasks)).toHaveLength(2);
  });

  test('an open step of a finished task is listed as deferred, not lost', () => {
    const items = board([
      makeTask({ id: 't_parent', status: 'done' }),
      makeTask({ id: 't_step', parent_id: 't_parent', ...allDay(0) }),
    ]);
    expect(items.map(i => [i.task.id, i.bucket])).toEqual([['t_step', 'deferred']]);
  });

  test('a task with only a deadline sits on its deadline day', () => {
    expect(bucketOf(makeTask({ deadline: JSON.stringify({ kind: 'date', date: shiftDay(TODAY, -1), timezone: 'UTC' }) }))).toBe('overdue');
  });

  test('the filter matches titles and project names', () => {
    const tasks = [makeTask({ id: 't_a', title: 'Call dentist' }), makeTask({ id: 't_b', title: 'Mow', project_id: 'p_home' })];
    const found = (query: string) => buildBoard(tasks, [], NOW, { projectId: null, query: asking(query), projects: [makeProject({ id: 'p_home', title: 'Home' })], tags: [] }).map(i => i.task.id);
    expect(found('DENT')).toEqual(['t_a']);
    expect(found('home')).toEqual(['t_b']);
  });

  test('the filter matches tag names, and lists the steps that match it', () => {
    const tags = [tagRow('g_phone', 'phone') as unknown as Tag];
    const tasks = [makeTask({ id: 't_trip', title: 'Trip' }), makeTask({ id: 't_call', title: 'Call hotel', parent_id: 't_trip', tag_ids: '["g_phone"]' })];
    const found = (query: string, more: Partial<TaskQuery> = {}) => buildBoard(tasks, [], NOW, { projectId: null, query: { ...asking(query), ...more }, projects: [], tags }).map(i => i.task.id);
    expect(found('')).toEqual(['t_trip']);
    expect(found('@pho')).toEqual(['t_call']);
    expect(found('', { tags: { any: [tags[0]!.id] } })).toEqual(['t_call']);
  });

  test('a timed task fills the time it is estimated to take, and never less than its box needs', () => {
    const at = (id: string, minutes: number | null) => makeTask({ id, estimate_minutes: minutes, due_date: new Date(2026, 5, 10, 9, 0).toISOString(), due_all_day: false });
    const spans = (minutes: number | null) => planDay(board([at('t_a', minutes)]), '2026-06-10', NOW).timeline.map(e => e.endMin - e.startMin);
    expect([spans(null), spans(90), spans(5), spans(60_000)]).toEqual([[30], [90], [30], [15 * 60]]);
  });

  test('leaves out done tasks and other projects', () => {
    const items = board([
      makeTask({ id: 't_done', status: 'done' }),
      makeTask({ id: 't_other', project_id: 'p_other' }),
      makeTask({ id: 't_mine', project_id: 'p_mine' }),
    ], [], 'p_mine');
    expect(items.map(i => i.task.id)).toEqual(['t_mine']);
  });

  test('flags blocked and focused tasks', () => {
    const items = board([
      makeTask({ id: 't_blocker' }),
      makeTask({ id: 't_blocked' }),
      makeTask({ id: 't_focus', focused_until: '2099-01-01T00:00:00.000Z' }),
    ], [makeLink({ from_task_id: 't_blocker', to_task_id: 't_blocked' })]);
    const byId = Object.fromEntries(items.map(i => [i.task.id, i]));
    expect(byId.t_blocked?.blocked).toBe(true);
    expect(byId.t_blocker?.blocked).toBe(false);
    expect(byId.t_focus?.focused).toBe(true);
  });

  test('orders by due date within the board', () => {
    const items = board([
      makeTask({ id: 't_late', ...allDay(3) }),
      makeTask({ id: 't_soon', ...allDay(1) }),
    ]);
    expect(items.map(i => i.task.id)).toEqual(['t_soon', 't_late']);
  });
});

describe('buildDone', () => {
  test('lists finished top-level tasks, newest first', () => {
    const done = buildDone([
      makeTask({ id: 't_old', status: 'done', updated_at: '2026-01-01T00:00:00.000Z' }),
      makeTask({ id: 't_new', status: 'done', updated_at: '2026-06-01T00:00:00.000Z' }),
      makeTask({ id: 't_step', status: 'done', parent_id: 't_new' }),
      makeTask({ id: 't_open' }),
    ], [], NOW, { projectId: null, query: asking(''), projects: [], tags: [] });
    expect(done.map(i => i.task.id)).toEqual(['t_new', 't_old']);
  });
});

describe('dueChip', () => {
  test('says how far away the day is', () => {
    expect(dueChip(makeTask(), NOW)).toBeNull();
    expect(dueChip(makeTask({ ...allDay(-3) }), NOW)).toEqual({ text: '3d late', late: true });
    expect(dueChip(makeTask({ ...allDay(0) }), NOW)).toEqual({ text: 'Today', late: false });
    expect(dueChip(makeTask({ ...allDay(1) }), NOW)?.text).toBe('Tomorrow');
  });

  test('marks a time already passed today as late, and shows the time', () => {
    const earlier = dueChip(makeTask({ ...timed(0, 10) }), NOW);
    expect(earlier?.late).toBe(true);
    expect(earlier?.text).toMatch(/^Today .*10/);
    expect(dueChip(makeTask({ ...timed(0, 14) }), NOW)?.late).toBe(false);
  });
});

describe('moveRefusal', () => {
  test('explains a move that could not take effect', () => {
    const task = makeTask({ ...allDay(0) });
    expect(moveRefusal(task, null, [task], NOW)).toBeNull();
    const unopened = makeTask({ available_from: JSON.stringify({ kind: 'date', date: shiftDay(TODAY, 9), timezone: 'UTC' }) });
    expect(moveRefusal(unopened, TODAY, [unopened], NOW)).toMatch(/hasn't opened/);
    const deadline = makeTask({ deadline: JSON.stringify({ kind: 'date', date: TODAY, timezone: 'UTC' }) });
    expect(moveRefusal(deadline, null, [deadline], NOW)).toMatch(/deadline/);
    expect(moveRefusal(deadline, shiftDay(TODAY, 1), [deadline], NOW)).toBeNull();
    const parent = makeTask({ id: 't_parent', status: 'done' });
    const step = makeTask({ id: 't_step', parent_id: 't_parent' });
    expect(moveRefusal(step, TODAY, [parent, step], NOW)).toMatch(/finished task/);
  });
});

describe('dueMove', () => {
  test('moves an all-day task to the day', () => {
    const patch = dueMove(makeTask({ ...allDay(0) }), shiftDay(TODAY, 3));
    expect(patch?.due_all_day).toBe(true);
    expect(patch?.due_date && todayKey(patch.due_date)).toBe(shiftDay(TODAY, 3));
  });

  test('keeps the time of day of a timed task', () => {
    const patch = dueMove(makeTask({ ...timed(0, 14, 30) }), shiftDay(TODAY, 2));
    expect(patch?.due_all_day).toBe(false);
    const moved = new Date(patch!.due_date!);
    expect([moved.getHours(), moved.getMinutes()]).toEqual([14, 30]);
    expect(todayKey(patch!.due_date!)).toBe(shiftDay(TODAY, 2));
  });

  test('brings a deferred task back', () => {
    const patch = dueMove(makeTask({ defer_kind: 'someday' }), TODAY);
    expect(patch).toMatchObject({ defer_kind: 'none', defer_until: null });
  });

  test('clears the date', () => {
    expect(dueMove(makeTask({ ...allDay(0) }), null)).toEqual({ due_date: null, due_all_day: null });
  });
});

const taskIds = (events: readonly TimelineEvent[]) => events.map(e => (e.kind === 'task' ? e.item.task.id : e.kind));

describe('planDay', () => {
  const items = board([
    makeTask({ id: 't_nine', ...timed(0, 9) }),
    makeTask({ id: 't_nine_b', ...timed(0, 9, 15) }),
    makeTask({ id: 't_two', ...timed(0, 14) }),
    makeTask({ id: 't_any', ...allDay(0) }),
    makeTask({ id: 't_over', ...allDay(-2) }),
    makeTask({ id: 't_tomorrow', ...timed(1, 8) }),
    makeTask({ id: 't_none' }),
    makeTask({ id: 't_someday', ...allDay(0), defer_kind: 'someday' }),
  ]);

  test("today's plan carries overdue tasks and undated ones", () => {
    const plan = planDay(items, TODAY, NOW);
    expect(taskIds(plan.timeline)).toEqual(['t_nine', 't_nine_b', 't_two']);
    expect(plan.anytime.map(i => i.task.id).sort()).toEqual(['t_any', 't_over']);
    expect(plan.undated.map(i => i.task.id)).toEqual(['t_none']);
  });

  test('overlapping tasks share the hour side by side', () => {
    const [first, second, third] = planDay(items, TODAY, NOW).timeline;
    expect([first?.lane, first?.lanes]).toEqual([0, 2]);
    expect([second?.lane, second?.lanes]).toEqual([1, 2]);
    expect([third?.lane, third?.lanes]).toEqual([0, 1]);
  });

  test('another day lists only what is due then', () => {
    const plan = planDay(items, shiftDay(TODAY, 1), NOW);
    expect(taskIds(plan.timeline)).toEqual(['t_tomorrow']);
    expect(plan.anytime).toEqual([]);
  });

  test('the hour range widens for early and late tasks', () => {
    expect(hourRange([])).toEqual({ from: 7, to: 22 });
    const early = planDay(board([makeTask({ ...timed(0, 5) }), makeTask({ id: 't_late', ...timed(0, 23, 45) })]), TODAY, NOW).timeline;
    expect(hourRange(early)).toEqual({ from: 5, to: 24 });
  });

  test('agendaDays counts a week of days starting today', () => {
    const days = agendaDays(items, NOW);
    expect(days).toHaveLength(7);
    expect(days[0]).toEqual({ day: TODAY, count: 5 });
    expect(days[1]).toEqual({ day: shiftDay(TODAY, 1), count: 1 });
  });
});
