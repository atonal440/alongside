import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatchUp } from '@shared/catchUp';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

type Json = Record<string, unknown>;
let ws: TestWorkspace;
const DAY = 86_400_000;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

const call = async (name: string, args: Json = {}) => { later(); return await ws.engine.callMcpTool(name, args) as Json; };
const add = async (title: string, args: Json = {}) => (await call('add_task', { title, ...args })).id as string;
const catchUp = async (args: Json = {}) => await call('catch_up', args) as unknown as CatchUp;
async function apply(commands: Json[], extra: Json = {}) {
  later();
  const { pinnedEnvelope } = await ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands, ...extra }) as { pinnedEnvelope: Json };
  return await ws.engine.callCommandTool('apply_changes', pinnedEnvelope) as { refs: Record<string, string>; changes: { id: string }[] };
}
const project = async (title: string, parent: string | null = null) => (await apply([{ kind: 'project.create', values: { title, parent } }], { actor: 'user' })).changes[0]!.id;
const signalsOf = (result: CatchUp, kind: string) => result.signals.filter(signal => signal.signal === kind);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-03-02T17:00:00Z');
  ws = createTestWorkspace();
  await ws.engine.callCommandTool('apply_changes', { contractVersion: 2, commandId: 'c_planning1', actor: 'user', commands: [{ kind: 'planning.set', expectedRevision: null,
    values: { timezone: 'America/Los_Angeles', bufferMinutes: 0, workingHours: [] } }] });
});
afterEach(() => { ws.close(); vi.useRealTimers(); });

describe('catch_up changes', () => {
  it('returns only what is new after its own cursor, and says when nothing is', async () => {
    const id = await add('Book the hall');
    const first = await catchUp();
    expect(first.changes).toMatchObject([{ entity: 'task', id, by: 'llm', did: ['added'] }]);
    const quiet = await catchUp({ since: first.cursor });
    expect(quiet).toMatchObject({ quiet: true, changes: [], cursor: first.cursor, counts: { open: 1, ready: 1 } });
    await call('complete_task', { task_id: id });
    const next = await catchUp({ since: first.cursor });
    expect(next).toMatchObject({ quiet: false, changes: [{ id, did: ['completed'] }] });
  });

  it('joins what one actor did to one task, keeps actors apart and carries the reason', async () => {
    const id = await add('Call the printer');
    await call('defer_task', { task_id: id, kind: 'until', until: '2026-03-04T17:00:00Z' });
    await call('defer_task', { task_id: id, kind: 'until', until: '2026-03-06T17:00:00Z' });
    await apply([{ kind: 'task.content.set', id, values: { title: 'Call the print shop', notes: null, kickoffNote: null, sessionLog: null } }], { actor: 'user', reason: 'Wrong shop' });
    const { changes } = await catchUp();
    expect(changes).toEqual([
      expect.objectContaining({ by: 'user', title: 'Call the print shop', did: ['renamed'], reason: 'Wrong shop' }),
      expect.objectContaining({ by: 'llm', did: ['added', 'put off until 2026-03-06'] }),
    ]);
  });

  it('reports the tasks a routine created, which no command records', async () => {
    const before = (await catchUp()).cursor;
    await apply([{ kind: 'duty.create', values: { title: 'Water the plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next',
      schedule: { rrule: 'FREQ=DAILY', dtstart: '2026-03-02T18:00:00Z', timezone: null } } }]);
    at('2026-03-02T18:30:00Z');
    const { changes } = await catchUp({ since: before });
    expect(changes.map(change => [change.entity, change.by])).toEqual([['task', 'routine'], ['duty', 'llm']]);
  });

  it('credits a routine task that was started early to whoever started it, once', async () => {
    const { changes: [duty] } = await apply([{ kind: 'duty.create', values: { title: 'Water the plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next',
      schedule: { rrule: 'FREQ=DAILY', dtstart: '2026-03-08T18:00:00Z', timezone: null } } }]);
    const before = (await catchUp()).cursor;
    at('2026-03-02T19:00:00Z');
    await apply([{ kind: 'duty.occurrence.start', id: duty!.id }]);
    const { changes } = await catchUp({ since: before });
    expect(changes.filter(change => change.entity === 'task')).toMatchObject([{ by: 'llm', did: ['added'] }]);
  });

  it('says a routine task once, even when its cursor falls in the minute it was made', async () => {
    at('2026-03-02T18:30:10.500Z');
    await add('Something else');
    const before = (await catchUp()).cursor;
    await apply([{ kind: 'duty.create', values: { title: 'Water the plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next',
      schedule: { rrule: 'FREQ=DAILY', dtstart: '2026-03-02T18:30:00Z', timezone: null } } }]);
    const first = await catchUp({ since: before });
    expect(first.changes.map(change => change.by)).toContain('routine');
    expect(await catchUp({ since: first.cursor })).toMatchObject({ quiet: true, changes: [] });
  });

  it('reports a new blocker and a reminder on the task they are about', async () => {
    const [quote, order] = [await add('Get a quote to compare'), await add('Order the wood')];
    const other = await add('Get a quote to file');
    const { cursor } = await catchUp();
    await apply([{ kind: 'link.add', from: quote, to: order, linkType: 'blocks' }]);
    await apply([{ kind: 'link.add', from: other, to: order, linkType: 'blocks' }]);
    const result = await catchUp({ since: cursor });
    expect(result).toMatchObject({ quiet: false, changes: [{ id: order, did: ['waits for "Get a quote to compare"', 'waits for "Get a quote to file"'] }] });
    await apply([{ kind: 'link.remove', from: quote, to: order, linkType: 'blocks' }]);
    expect((await catchUp({ since: result.cursor })).changes).toMatchObject([{ id: order, did: ['no longer waits for "Get a quote to compare"'] }]);
  });

  it('tells a project what left with a deleted subproject, and about links that cross its edge', async () => {
    const [choir, home] = [await project('Choir'), await project('Home')];
    const concert = await project('Spring concert', choir);
    const [hall, tap] = [await add('Book the hall', { project_id: concert }), await add('Fix the tap', { project_id: home })];
    const poster = await add('Print the poster', { project_id: choir });
    let { cursor } = await catchUp({ project_id: choir });
    await apply([{ kind: 'link.add', from: poster, to: tap, linkType: 'blocks' }]);
    await apply([{ kind: 'link.add', from: tap, to: hall, linkType: 'blocks' }]);
    const linked = await catchUp({ project_id: choir, since: cursor });
    expect(linked.changes.map(change => [change.id, change.did])).toEqual([[hall, ['waits for "Fix the tap"']], [poster, ['blocks "Fix the tap"']]]);
    await apply([{ kind: 'task.delete', id: tap }]);
    const freed = await catchUp({ project_id: choir, since: linked.cursor });
    expect(freed.changes).toMatchObject([{ id: hall, did: ['no longer waits for "Fix the tap"'] }]);
    cursor = freed.cursor;
    await apply([{ kind: 'project.delete', id: concert }]);
    const after = await catchUp({ project_id: choir, since: cursor });
    expect(after.changes.map(change => [change.entity, change.id]).sort()).toEqual([['project', concert], ['task', hall]].sort());
    expect(after.changes.find(change => change.id === hall)!.did).toEqual(['taken out of its project']);
  });

  it('follows a subproject until it leaves, with what is nested in it, and not after', async () => {
    const [choir, home] = [await project('Choir'), await project('Home')];
    const concert = await project('Spring concert', choir);
    const catering = await project('Catering', concert);
    const cake = await add('Order cake', { project_id: catering });
    const { cursor } = await catchUp({ project_id: choir });
    const rename = (title: string) => call('update_task', { task_id: cake, title });
    await rename('Order the cake');
    await apply([{ kind: 'project.parent.set', id: concert, parent: home, position: null }]);
    await rename('Order two cakes');
    const { changes } = await catchUp({ project_id: choir, since: cursor });
    expect(changes.map(change => [change.id, change.title])).toEqual([[concert, 'Spring concert'], [cake, 'Order the cake']]);
  });

  it('mentions a tag that was put on a task, and not the deletion of one', async () => {
    const id = await add('Buy milk');
    let { cursor } = await catchUp();
    await call('update_task', { task_id: id, tags: ['errands'] });
    const tagged = await catchUp({ since: cursor });
    expect(tagged.changes).toMatchObject([{ id, did: ['tags changed'] }]);
    cursor = tagged.cursor;
    const [tag] = (await call('find', { entity: 'tag' })).items as { id: string }[];
    await apply([{ kind: 'tag.delete', id: tag!.id }]);
    expect(await catchUp({ since: cursor })).toMatchObject({ quiet: true });
  });

  it('is not quiet after a restore, and says so once', async () => {
    await add('Book the hall');
    const { cursor } = await catchUp();
    ws.driver.run('UPDATE sync_metadata SET epoch=epoch+1 WHERE id=1');
    const result = await catchUp({ since: cursor }) as CatchUp & { restored?: boolean };
    expect(result).toMatchObject({ quiet: false, restored: true, changes: [] });
    const next = await catchUp({ since: result.cursor });
    expect(next.quiet).toBe(true);
    expect(next).not.toHaveProperty('restored');
  });

  it('says where the history starts when since is older than what is kept', async () => {
    await add('Book the hall');
    expect(await catchUp()).not.toHaveProperty('history_from');
    expect(await catchUp({ since: '2025-06-01T00:00:00Z' })).toHaveProperty('history_from');
  });

  it('counts finished work as project activity', async () => {
    const choir = await project('Choir');
    await add('Book the hall', { project_id: choir });
    later(DAY);
    const done = await add('Print the scores', { project_id: choir });
    await call('complete_task', { task_id: done });
    expect((await catchUp()).projects[0]).toMatchObject({ open: 1, last_activity: expect.stringContaining('2026-03-03') });
  });

  it('keeps to a project and everything under it', async () => {
    const [choir, home] = [await project('Choir'), await project('Home')];
    const concert = await project('Spring concert', choir);
    const inside = await add('Book the hall', { project_id: concert });
    await add('Fix the tap', { project_id: home });
    const result = await catchUp({ project_id: choir });
    expect(result.changes.filter(change => change.entity === 'task').map(change => change.id)).toEqual([inside]);
    expect(result.counts.open).toBe(1);
    expect(result.projects).toMatchObject([{ id: concert, path: 'Choir / Spring concert', open: 1, ready: 1 }]);
  });

  it('treats a since that has not come as now, so nothing after it is lost', async () => {
    const { cursor } = await catchUp({ since: '2026-03-04T00:00:00Z' });
    const id = await add('Book the hall');
    expect((await catchUp({ since: cursor })).changes).toMatchObject([{ id }]);
  });

  it('refuses a since it cannot read and a project that does not exist', async () => {
    await expect(catchUp({ since: 'yesterday' })).rejects.toThrow(/since must be/);
    await expect(catchUp({ project_id: 'p_missing' })).rejects.toThrow(/no project/);
  });
});

it('lists the readiest tasks with only what is set on them, and counts the rest', async () => {
  for (let i = 0; i < 11; i++) await add(`Plain ${i}`);
  const id = await add('Pay the deposit', { due_date: '2026-03-03', deadline: '2026-03-05', priority: 'high', estimate_minutes: 10 });
  const off = await add('Later');
  await call('defer_task', { task_id: off, kind: 'someday' });
  const { ready, counts } = await catchUp();
  expect(ready).toHaveLength(10);
  expect(counts.ready).toBe(12);
  expect(ready[0]).toEqual({ id, title: 'Pay the deposit', date: '2026-03-03', priority: 'high', estimate_minutes: 10 });
  expect(Object.keys(ready[1]!)).toEqual(['id', 'title']);
  expect(ready.map(task => task.id)).not.toContain(off);
});

describe('catch_up signals', () => {
  it('counts a step of a put-off task as put off, and says nothing about its old due date', async () => {
    const parent = await add('Move house', { due_date: '2026-02-20' });
    await add('Rent a van', { parent_id: parent });
    expect(signalsOf(await catchUp(), 'overdue')).toMatchObject([{ tasks: [{ id: parent }], date: '2026-02-20' }]);
    await call('defer_task', { task_id: parent, kind: 'someday' });
    const result = await catchUp();
    expect(result.counts).toMatchObject({ open: 2, ready: 0, put_off: 2 });
    expect(result.signals).toEqual([]);
  });

  it('finds a task put off past its deadline, even though it is out of sight', async () => {
    const id = await add('Send the form', { deadline: '2026-03-10' });
    expect(signalsOf(await catchUp(), 'deadline_soon')).toEqual([]);
    await call('defer_task', { task_id: id, kind: 'until', until: '2026-03-12T17:00:00Z' });
    expect((await catchUp()).signals).toEqual([{ signal: 'put_off_past_deadline', tasks: [{ id, title: 'Send the form' }], date: '2026-03-10' }]);
  });

  it('finds a step its parent holds past its deadline, and a step put off past its parent\'s', async () => {
    const move = await add('Move house');
    const van = await add('Rent a van', { parent_id: move, deadline: '2026-03-20' });
    await add('Buy boxes', { parent_id: move });
    await call('defer_task', { task_id: move, kind: 'someday' });
    const party = await add('Plan the party', { deadline: '2026-03-25' });
    const cake = await add('Order the cake', { parent_id: party });
    await call('defer_task', { task_id: cake, kind: 'until', until: '2026-03-28T17:00:00Z' });
    expect(signalsOf(await catchUp(), 'put_off_past_deadline')).toMatchObject([
      { tasks: [{ id: van }], date: '2026-03-20' }, { tasks: [{ id: cake }], date: '2026-03-25' }]);
    await call('update_task', { task_id: move, deadline: '2026-03-01' });
    expect(signalsOf(await catchUp(), 'put_off_past_deadline')[0]).toMatchObject({ tasks: [{ id: van }], date: '2026-03-20' });
  });

  it('looks past a deadline that has gone to the next one up, and counts a start date as time away', async () => {
    const top = await add('Renovate', { deadline: '2026-03-01' });
    const middle = await add('Paint', { parent_id: top, deadline: '2026-03-20' });
    const [step, late] = [await add('Buy paint', { parent_id: middle }), await add('Second coat', { parent_id: middle, available_from: '2026-03-28' })];
    await call('defer_task', { task_id: step, kind: 'until', until: '2026-03-28T17:00:00Z' });
    const found = signalsOf(await catchUp(), 'put_off_past_deadline');
    expect(found.map(signal => [signal.tasks[0]!.id, signal.date]).sort()).toEqual([[step, '2026-03-20'], [late, '2026-03-20']].sort());
  });

  it('stays small when many tasks return at once', async () => {
    for (let i = 0; i < 12; i++) await call('defer_task', { task_id: await add(`Task ${i}`), kind: 'until', until: '2026-03-09T17:00:00Z' });
    const [signal] = signalsOf(await catchUp(), 'returns_together');
    expect(signal).toMatchObject({ count: 12 });
    expect(signal!.tasks).toHaveLength(10);
  });

  it('is overdue once the time has passed, and names the day of a midnight deadline', async () => {
    const id = await add('Join the call', { due_date: '2026-03-02T18:00:00Z' });
    expect(signalsOf(await catchUp(), 'overdue')).toEqual([]);
    at('2026-03-02T19:00:00Z');
    expect(signalsOf(await catchUp(), 'overdue')).toMatchObject([{ tasks: [{ id }], date: '2026-03-02' }]);
    const late = await add('Submit', { deadline: '2026-03-06T00:00:00-08:00' });
    const result = await catchUp();
    expect(signalsOf(result, 'deadline_soon')).toMatchObject([{ tasks: [{ id: late }], date: '2026-03-06' }]);
    expect(result.ready.find(task => task.id === late)?.date).toBe('2026-03-06');
  });

  it('counts repeated picks and repeated deferrals inside the last 30 days', async () => {
    const [picked, dodged] = [await add('Write the report'), await add('Call the dentist')];
    for (let day = 0; day < 3; day++) {
      later(DAY);
      await call('focus_task', { task_id: picked, hours: 2 });
      await call('defer_task', { task_id: dodged, kind: 'until', until: new Date(Date.now() + DAY).toISOString() });
    }
    const [sooner, wait] = [await add('Post the parcel'), 9 * DAY];
    for (let day = 0; day < 3; day++) await call('defer_task', { task_id: sooner, kind: 'until', until: new Date(Date.now() + wait - day * DAY).toISOString() });
    const result = await catchUp();
    expect(signalsOf(result, 'focused_repeatedly')).toMatchObject([{ tasks: [{ id: picked }], times: 3 }]);
    expect(signalsOf(result, 'put_off_repeatedly')).toMatchObject([{ tasks: [{ id: dodged }], times: 3 }]);
    later(31 * DAY);
    const after = await catchUp();
    expect([...signalsOf(after, 'focused_repeatedly'), ...signalsOf(after, 'put_off_repeatedly')]).toEqual([]);
    expect(signalsOf(after, 'untouched').map(signal => signal.tasks[0]!.id)).toContain(picked);
  });

  it('warns when many put-off tasks come back on one day, counting a parent and its steps once', async () => {
    const until = '2026-03-09T17:00:00Z';
    const ids = [];
    for (const title of ['A', 'B', 'C']) ids.push(await add(title));
    const step = await add('A step', { parent_id: ids[0] });
    for (const id of [...ids, step]) await call('defer_task', { task_id: id, kind: 'until', until });
    expect(signalsOf(await catchUp(), 'returns_together')).toEqual([]);
    const fourth = await add('D');
    await call('defer_task', { task_id: fourth, kind: 'until', until });
    const [signal] = signalsOf(await catchUp(), 'returns_together');
    expect(signal!.date).toBe('2026-03-09');
    expect(signal!.tasks.map(task => task.id).sort()).toEqual([...ids, fourth].sort());
    await call('defer_task', { task_id: ids[0], kind: 'until', until: '2026-03-05T17:00:00Z' });
    expect(signalsOf(await catchUp(), 'returns_together')[0]!.tasks.map(task => task.id)).toContain(step);
  });

  it('finds finished steps under an open task, a plan with no steps, and work stuck behind something put off', async () => {
    const parent = await add('Plant the bed');
    const step = await add('Dig', { parent_id: parent });
    await call('complete_task', { task_id: step });
    const plan = await add('Work out the budget', { task_type: 'plan' });
    const [first, second] = [await add('Get a quote'), await add('Order the wood')];
    await apply([{ kind: 'link.add', from: first, to: second, linkType: 'blocks' }]);
    await call('defer_task', { task_id: first, kind: 'someday' });
    const result = await catchUp();
    expect(result.signals.map(signal => [signal.signal, signal.tasks.map(task => task.id)])).toEqual([
      ['steps_all_done', [parent]], ['blocked_by_put_off', [second, first]], ['plan_without_steps', [plan]],
    ]);
    expect(result.counts).toMatchObject({ waiting: 1, put_off: 1 });
    await call('update_task', { task_id: first, status: 'pending', available_from: '2026-04-01' });
    expect(signalsOf(await catchUp(), 'blocked_by_put_off')).toHaveLength(1);
  });

  it('leaves out archived projects', async () => {
    const old = await project('Old');
    await add('Forgotten', { project_id: old, due_date: '2026-02-01' });
    await apply([{ kind: 'project.archive', id: old }]);
    expect(await catchUp()).toMatchObject({ counts: { open: 0 }, projects: [], signals: [] });
  });
});

it('is far smaller than the reads it replaces', async () => {
  for (let i = 0; i < 25; i++) await add(`Task number ${i}`, { notes: 'Some notes about where this came from and what to do first. '.repeat(3) });
  const size = (value: unknown) => JSON.stringify(value).length;
  const before = size(await call('find', { entity: 'task' })) + size(await call('get_history', {}));
  const result = await catchUp();
  expect(size(result)).toBeLessThan(before / 4);
  expect(size(await catchUp({ since: result.cursor }))).toBeLessThan(2000);
});
