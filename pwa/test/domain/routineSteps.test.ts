import { describe, expect, test } from 'vitest';
import { awaitsSteps } from '@shared/domain/dutySet';
import { dutyStepsText } from '@shared/dutyTemplate';
import { stepsForRoutine } from '../../src/domain/routineSteps';
import { readSteps, stepDrafts } from '../../src/components/routines/RoutineSteps';
import { makeTask } from '../helpers/fixtures';
import { dutyRow } from '../helpers/syncFixtures';
import type { Duty } from '../../src/types';

const routine = (extra: Record<string, unknown> = {}) => dutyRow('d_meet01', { timezone: 'America/Los_Angeles', steps: '[]', lead_days: 0, last_spawned_at: '2027-01-12T02:00:00Z', ...extra }) as unknown as Duty;
// Monday evening in Los Angeles is Tuesday in UTC. The task is due with its last step, so its own due date can't be counted from.
const task = makeTask({ id: 't_meet01', duty_id: 'd_meet01', occurrence_at: '2027-01-12T02:00:00Z', due_date: '2027-01-13T12:00:00Z', due_all_day: true });
const steps = [
  makeTask({ id: 't_step01', title: 'Agenda', due_date: '2027-01-07T12:00:00Z', due_all_day: true, estimate_minutes: 30 }),
  makeTask({ id: 't_step02', title: 'Open the doors', due_date: '2027-01-12T01:30:00Z', due_all_day: false }),
  makeTask({ id: 't_step03', title: 'Some day', due_date: null }),
];
const listed = [
  { title: 'Agenda', notes: null, estimateMinutes: 30, dayOffset: -4 },
  { title: 'Open the doors', notes: null, estimateMinutes: null, dayOffset: 0 },
  { title: 'Some day', notes: null, estimateMinutes: null, dayOffset: null },
];

describe('steps for a routine', () => {
  test('counts days from the occurrence, on the routine\'s calendar', () => {
    expect(stepsForRoutine(task, steps, routine())).toEqual(listed);
  });
  test('has nothing to offer when they are the same, there are none, or the routine has ended', () => {
    expect(stepsForRoutine(task, steps, routine({ steps: dutyStepsText(listed) }))).toBeNull();
    // Made here and not yet on the server, which will add the routine's own steps.
    expect(stepsForRoutine(task, steps, routine({ last_spawned_at: null }))).toBeNull();
    expect(stepsForRoutine(task, [], routine())).toBeNull();
    expect(stepsForRoutine(task, steps, routine({ status: 'ended' }))).toBeNull();
  });
  test('a task made early waits for the steps the server makes with it', () => {
    const steps = dutyStepsText(listed);
    expect(awaitsSteps(task, routine({ steps, last_spawned_at: null }))).toBe(true);
    expect(awaitsSteps(task, routine({ steps }))).toBe(false);
    expect(awaitsSteps(task, routine({ last_spawned_at: null }))).toBe(false);
  });
  test('says what a routine cannot keep', () => {
    expect(readSteps(stepDrafts([{ ...listed[0]!, notes: 'x'.repeat(2001) }]), 0, null)).toMatchObject({ ok: false });
    expect(readSteps(stepDrafts(listed), 0, 'FREQ=HOURLY')).toMatchObject({ ok: false });
    expect(readSteps(stepDrafts(listed), 0, 'FREQ=WEEKLY')).toEqual({ ok: true, value: listed });
  });
});
