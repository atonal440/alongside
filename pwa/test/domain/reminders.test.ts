import { describe, expect, it } from 'vitest';
import type { IsoDateTime, Timezone } from '@shared/parse';
import { parseReminderTrigger, reminderTriggerText } from '@shared/reminders';
import {
  anchorsOf, defaultForm, followsLabel, formFromTrigger, offsetLabel, offsetsFor, previewTrigger, quickTimes, remindersOf, resolutionLabel, triggerFromForm,
} from '../../src/domain/reminders';
import type { Reminder } from '../../src/types';
import { makeTask } from '../helpers/fixtures';
import { reminderRow } from '../helpers/syncFixtures';

// Clock times below are read in the device's zone.
process.env.TZ = 'UTC';

const NOW = '2026-12-22T10:00:00.000Z';
const UTC = 'UTC' as Timezone;
const trigger = (input: unknown) => { const parsed = parseReminderTrigger(input); if (!parsed.ok) throw new Error('fixture'); return parsed.value; };
const reminder = (id: string, extra: Record<string, unknown> = {}) => reminderRow(id, { task_id: 't_test1', ...extra }) as unknown as Reminder;
const triggerText = (input: unknown) => reminderTriggerText(trigger(input));
const timedDue = { due_date: '2026-12-23T15:00:00.000Z', due_all_day: false };
const allDayDue = { due_date: '2026-12-23T12:00:00.000Z', due_all_day: true };

describe('anchorsOf', () => {
  it('offers the dates a task has, including a deadline a step inherits', () => {
    const parent = makeTask({ id: 't_parent', deadline: '{"kind":"instant","at":"2026-12-30T10:00:00Z","timezone":"UTC"}' });
    const step = makeTask({ id: 't_step', parent_id: 't_parent', ...allDayDue });
    expect(anchorsOf(step, [parent, step])).toEqual([{ role: 'target', timed: false }, { role: 'deadline', timed: true }]);
    expect(anchorsOf(makeTask(), [])).toEqual([]);
  });
});

describe('the form', () => {
  it('round-trips every trigger it can show', () => {
    for (const input of [
      { kind: 'at', at: '2026-12-24T09:30:00Z' },
      { kind: 'task_date', role: 'target', offset: { kind: 'elapsed_minutes', minutes: -45 } },
      { kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: -3, localTime: '07:15' } },
    ]) {
      const back = triggerFromForm(formFromTrigger(trigger(input), NOW));
      expect(back).toEqual({ ok: true, value: trigger(input) });
    }
  });

  it('says what is missing', () => {
    const form = formFromTrigger(trigger({ kind: 'at', at: '2026-12-24T09:30:00Z' }), NOW);
    expect(triggerFromForm({ ...form, day: '' })).toMatchObject({ ok: false });
    expect(triggerFromForm({ ...form, time: '' })).toMatchObject({ ok: false });
    expect(triggerFromForm({ ...form, anchor: 'target', offset: 'd:-1', time: '' })).toMatchObject({ ok: false });
  });

  it('keeps an offset set elsewhere among the choices', () => {
    expect(offsetsFor(true, 'm:-45')[0]).toBe('m:-45');
    expect(offsetsFor(false, 'd:0')).toEqual(['d:0', 'd:-1', 'd:-2', 'd:-7']);
  });
});

describe('defaultForm', () => {
  const start = (task: ReturnType<typeof makeTask>, zone: Timezone | null = UTC, now = NOW) => defaultForm(task, [task], zone, now);
  it('follows the due date while that still leads to a time ahead', () => {
    expect(start(makeTask(timedDue))).toMatchObject({ anchor: 'target', offset: 'm:-10' });
    expect(start(makeTask(allDayDue))).toMatchObject({ anchor: 'target', offset: 'd:0', time: '09:00' });
  });
  it('falls back to a set time without a due date, a time zone, or time left', () => {
    expect(start(makeTask())).toMatchObject({ anchor: 'at', day: '2026-12-23' });
    expect(start(makeTask({ due_date: '2026-12-26T12:00:00.000Z', due_all_day: true }), null)).toMatchObject({ anchor: 'at', day: '2026-12-26' });
    expect(start(makeTask(timedDue), UTC, '2026-12-23T14:55:00.000Z')).toMatchObject({ anchor: 'at', day: '2026-12-24' });
  });
});

describe('labels', () => {
  it('reads naturally', () => {
    expect(offsetLabel('m:0', 'target')).toBe("When it's due");
    expect(offsetLabel('m:-60', 'target')).toBe('1 hour before the due date');
    expect(offsetLabel('m:90', 'deadline')).toBe('90 minutes after the deadline');
    expect(offsetLabel('d:-1', 'target')).toBe('The day before the due date');
    expect(offsetLabel('d:-7', 'deadline')).toBe('A week before the deadline');
    expect(followsLabel(reminder('r_aaaaa1'))).toBeNull();
  });

  it('says when a reminder rings, that it was due, or why it waits', () => {
    const task = makeTask(allDayDue);
    const morning = trigger({ kind: 'task_date', role: 'target', offset: { kind: 'calendar_days', days: 0, localTime: '09:00' } });
    expect(resolutionLabel(previewTrigger(morning, task, [task], UTC), NOW)).toMatch(/^Tomorrow at 9:00/);
    expect(resolutionLabel(previewTrigger(morning, task, [task], UTC), '2026-12-23T10:00:00Z')).toMatch(/^Was due Today at 9:00/);
    expect(resolutionLabel(previewTrigger(morning, task, [task], null), NOW)).toMatch(/time zone/);
  });
});

it('offers this evening only while it is still ahead', () => {
  expect(quickTimes(NOW).map(q => q.label)).toEqual(['In 1 hour', 'This evening', 'Tomorrow morning']);
  expect(quickTimes('2026-12-22T17:30:00.000Z').map(q => q.label)).toEqual(['In 1 hour', 'Tomorrow morning']);
});

it('lists a task\'s live reminders, soonest first and waiting ones last', () => {
  const task = makeTask({ updated_at: NOW as IsoDateTime });
  const items = remindersOf(task, [
    reminder('r_wait01', { trigger_json: triggerText({ kind: 'task_date', role: 'target', offset: { kind: 'elapsed_minutes', minutes: 0 } }) }),
    reminder('r_late01', { trigger_json: triggerText({ kind: 'at', at: '2026-12-26T09:00:00Z' }) }),
    reminder('r_soon01'),
    reminder('r_gone01', { status: 'cancelled' }),
    reminder('r_other1', { task_id: 't_other1' }),
  ], [task], UTC);
  expect(items.map(i => i.reminder.id)).toEqual(['r_soon01', 'r_late01', 'r_wait01']);
});
