import { describe, expect, it } from 'vitest';
import { appearsAt, setDue, stepDue, stepsOf } from '@shared/domain/dutySet';
import { dutyStepsText, type DutyStep } from '@shared/dutyTemplate';
import type { Duty } from '@shared/types';
import { computeNextAlarmMs, materializeDueDutiesSync } from '../src/workspace/dutyScheduler';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

type Json = Record<string, any>;
const step = (title: string, dayOffset: number | null, extra: Partial<DutyStep> = {}): DutyStep => ({ title, notes: null, estimateMinutes: null, dayOffset, ...extra });
const MEETING = [step('Prepare the agenda', -4, { estimateMinutes: 30 }), step('Remind members', -1), step('Publish the notes', 2, { notes: 'With the vote' })];
// Every second Monday at 6 PM in Los Angeles; the clocks change on 14 March 2027.
const MONDAYS = { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', dtstart: '2027-01-12T02:00:00Z', timezone: 'America/Los_Angeles' };
const at = (iso: string) => iso as never;

const apply = async (ws: TestWorkspace, commands: Json[]) => {
  const { pinnedEnvelope } = await ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands }) as Json;
  return await ws.engine.callCommandTool('apply_changes', pinnedEnvelope) as Json;
};
const create = async (ws: TestWorkspace, values: Json) => (await apply(ws, [{ kind: 'duty.create', values: { title: 'Committee meeting', schedule: MONDAYS, ...values } }])).changes[0].id as string;
const run = (ws: TestWorkspace, now: string) => materializeDueDutiesSync(ws.driver, at(now));
const tasks = (ws: TestWorkspace) => ws.sql.prepare('SELECT * FROM tasks ORDER BY occurrence_at IS NULL, occurrence_at, due_date').all() as Json[];
const withWorkspace = async (body: (ws: TestWorkspace) => Promise<void>) => { const ws = createTestWorkspace(); try { await body(ws); } finally { ws.close(); } };

describe('set dates', () => {
  const duty = (extra: Partial<Record<keyof Duty, unknown>> = {}) => ({ steps: dutyStepsText(MEETING), lead_days: 0, timezone: 'America/Los_Angeles', ...extra }) as Duty;
  it('counts days on the routine\'s own calendar, across a clock change', () => {
    // Monday 15 March, 6 PM Pacific daylight time. Four days before is the 11th, when midnight is still at 08:00 UTC.
    const monday = '2027-03-16T01:00:00Z' as never;
    expect(stepsOf(duty()).map(s => stepDue(duty(), monday, s))).toEqual(['2027-03-11T12:00:00Z', '2027-03-14T12:00:00Z', '2027-03-17T12:00:00Z']);
    expect(appearsAt(duty(), monday, null)).toBe('2027-03-11T08:00:00Z');
    expect(setDue(duty(), monday)).toEqual({ due_date: '2027-03-17T12:00:00Z', due_all_day: true });
  });
  it('keeps the occurrence as the due date when no step comes after it, and appears on time without notice', () => {
    const plain = duty({ steps: dutyStepsText([step('Sweep', null), step('Mop', 0)]) });
    expect(setDue(plain, '2027-01-12T02:00:00Z' as never)).toEqual({ due_date: '2027-01-12T02:00:00Z', due_all_day: false });
    expect(appearsAt(plain, '2027-01-12T02:00:00Z', null)).toBe('2027-01-12T02:00:00Z');
    const wholeDay = duty({ steps: '[]', lead_days: 7, timezone: null });
    expect(appearsAt(wholeDay, '2027-01-12T12:00:00Z', null)).toBe('2027-01-05T12:00:00Z');
    // An all-day routine's days begin where the workspace is: midnight on the 5th in Auckland is still the 4th in UTC.
    expect(appearsAt(wholeDay, '2027-01-12T12:00:00Z', 'Pacific/Auckland' as never)).toBe('2027-01-04T11:00:00Z');
    expect(appearsAt(wholeDay, '2027-01-12T12:00:00Z', 'America/Los_Angeles' as never)).toBe('2027-01-05T08:00:00Z');
  });
});

describe('a routine with steps', () => {
  it('makes its task and dated steps once, in time for the first step', () => withWorkspace(async ws => {
    const id = await create(ws, { steps: MEETING });
    // Thursday the 7th begins at 08:00 UTC, and the alarm is set for it.
    expect(new Date(computeNextAlarmMs(ws.driver)!).toISOString()).toBe('2027-01-07T08:00:00.000Z');
    expect(run(ws, '2027-01-07T07:59:00Z').instances).toBe(0);
    expect(run(ws, '2027-01-07T08:00:00Z')).toEqual({ duties: 1, instances: 1, failed: 0 });
    expect(run(ws, '2027-01-07T08:00:00Z').instances).toBe(0);
    const [parent, ...steps] = tasks(ws);
    expect(parent).toMatchObject({ title: 'Committee meeting', duty_id: id, occurrence_at: '2027-01-12T02:00:00Z', due_date: '2027-01-13T12:00:00Z', due_all_day: 1, parent_id: null });
    expect(steps).toMatchObject([
      { title: 'Prepare the agenda', due_date: '2027-01-07T12:00:00Z', due_all_day: 1, position: 1, estimate_minutes: 30 },
      { title: 'Remind members', due_date: '2027-01-10T12:00:00Z', position: 2 },
      { title: 'Publish the notes', due_date: '2027-01-13T12:00:00Z', position: 3, notes: 'With the vote' },
    ]);
    for (const row of steps) expect(row).toMatchObject({ parent_id: parent!.id, duty_id: null, occurrence_at: null, project_id: null, status: 'pending' });
    expect(ws.sql.prepare('SELECT last_spawned_at AS cursor, next_occurrence_at AS next FROM duties').get()).toEqual({ cursor: '2027-01-12T02:00:00Z', next: '2027-01-26T02:00:00Z' });
  }));

  it('begins the days of an all-day routine where the workspace is', () => withWorkspace(async ws => {
    ws.sql.prepare("INSERT INTO planning_settings(id,timezone,buffer_minutes,revision,created_at,updated_at) VALUES(1,'Pacific/Auckland',0,1,'2027-01-01T00:00:00Z','2027-01-01T00:00:00Z')").run();
    await create(ws, { steps: MEETING, schedule: { rrule: 'FREQ=WEEKLY', dtstart: '2027-01-12T12:00:00Z', timezone: null } });
    expect(new Date(computeNextAlarmMs(ws.driver)!).toISOString()).toBe('2027-01-07T11:00:00.000Z');
    expect(run(ws, '2027-01-07T10:59:00Z').instances).toBe(0);
    expect(run(ws, '2027-01-07T11:00:00Z').instances).toBe(1);
  }));

  it('inserts no steps when the occurrence already has a task', () => withWorkspace(async ws => {
    const id = await create(ws, { steps: MEETING });
    ws.sql.prepare("INSERT INTO tasks(id,title,duty_id,occurrence_at,created_at,updated_at) VALUES('t_already','Mine',?,'2027-01-12T02:00:00Z','2027-01-01T00:00:00Z','2027-01-01T00:00:00Z')").run(id);
    run(ws, '2027-01-08T08:00:00Z');
    expect(tasks(ws).map(row => row.title)).toEqual(['Mine']);
  }));

  it('makes every occurrence whose notice has begun, and only the newest of those missed', () => withWorkspace(async ws => {
    await create(ws, { title: 'Water', leadDays: 3, schedule: { rrule: 'FREQ=DAILY', dtstart: '2027-01-01T12:00:00Z', timezone: null } });
    expect(run(ws, '2027-01-10T13:00:00Z').instances).toBe(4);
    expect(tasks(ws).map(row => row.occurrence_at.slice(8, 10))).toEqual(['10', '11', '12', '13']);
    expect(run(ws, '2027-01-11T11:59:00Z').instances).toBe(0);
    expect(run(ws, '2027-01-11T12:00:00Z').instances).toBe(1);
  }));

  it('catches up a backlog in order before the ones ahead', () => withWorkspace(async ws => {
    await create(ws, { title: 'Water', leadDays: 2, catchUp: 'all', schedule: { rrule: 'FREQ=DAILY', dtstart: '2026-12-01T12:00:00Z', timezone: null } });
    expect(run(ws, '2027-01-02T12:00:00Z').instances).toBe(30);
    expect(run(ws, '2027-01-02T12:00:00Z').instances).toBe(5);
    expect(tasks(ws).at(-1)!.occurrence_at).toBe('2027-01-04T12:00:00Z');
    expect(run(ws, '2027-01-02T12:00:00Z').instances).toBe(0);
  }));

  it('starts early with its steps, in one receipt that replays', () => withWorkspace(async ws => {
    const id = await create(ws, { steps: MEETING });
    const preview = await ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands: [{ kind: 'duty.occurrence.start', id }] }) as Json;
    const applied = await ws.engine.callCommandTool('apply_changes', preview.pinnedEnvelope) as Json;
    expect(applied.changes.map((change: Json) => change.entity)).toEqual(['duty', 'task', 'task', 'task', 'task']);
    expect(await ws.engine.callCommandTool('apply_changes', preview.pinnedEnvelope)).toMatchObject({ changes: applied.changes });
    expect(tasks(ws)).toHaveLength(4);
  }));

  it('edits only what future sets get, and keeps what an edit leaves out', () => withWorkspace(async ws => {
    const id = await create(ws, { steps: MEETING, leadDays: 7 });
    run(ws, '2027-01-08T08:00:00Z');
    await apply(ws, [{ kind: 'duty.content.set', id, values: { title: 'Board meeting' } }]);
    expect(ws.sql.prepare('SELECT steps, lead_days FROM duties').get()).toEqual({ steps: dutyStepsText(MEETING), lead_days: 7 });
    await apply(ws, [{ kind: 'duty.content.set', id, values: { steps: [{ title: 'Book the room' }], leadDays: 0 } }]);
    expect(tasks(ws)).toHaveLength(4);
    run(ws, '2027-01-26T02:00:00Z');
    expect(tasks(ws).filter(row => row.parent_id === null)).toHaveLength(2);
    expect(tasks(ws).find(row => row.title === 'Book the room')).toMatchObject({ due_date: null, due_all_day: null });
  }));

  it('refuses days ahead for a routine that repeats within a day', () => withWorkspace(async ws => {
    const schedule = { rrule: 'FREQ=HOURLY;INTERVAL=4', dtstart: '2027-01-01T12:00:00Z', timezone: null };
    await expect(create(ws, { schedule, leadDays: 1 })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(create(ws, { schedule, steps: [step('Before', -1)] })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await create(ws, { schedule, steps: [step('Fill the can', null)] });
  }));
});
