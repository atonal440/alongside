import { describe, expect, it } from 'vitest';
import type { Timezone } from '@shared/parse';
import { parseReminderTriggerText, reminderTriggerText, resolveReminder, ReminderTriggerTextSchema, type ReminderTrigger } from '@shared/reminders';
import type { Reminder, Task } from '@shared/types';
import * as v from 'valibot';

const now = '2026-12-01T00:00:00.000Z';
const zone = 'America/Chicago' as Timezone;

function task(fields: Partial<Task> = {}): Task {
  return { id: 't_task001', title: 'Taxes', notes: null, status: 'pending', due_date: null, due_all_day: null, recurrence: null,
    created_at: now, updated_at: now, defer_until: null, defer_kind: 'none', task_type: 'action', project_id: null, kickoff_note: null,
    session_log: null, focused_until: null, duty_id: null, occurrence_at: null, available_from: null, deadline: null, parent_id: null,
    position: null, ...fields };
}

function reminder(trigger: ReminderTrigger, fields: Partial<Reminder> = {}): Reminder {
  return { id: 'r_rem0001', title: null, notes: null, task_id: 't_task001', trigger_json: reminderTriggerText(trigger), status: 'active',
    past_due: 'send_now', expires_after_minutes: 1440, snoozed_until: null, snoozed_fire_at: null, created_at: now, updated_at: now, ...fields };
}

const point = (value: object) => JSON.stringify(value);

describe('reminder triggers', () => {
  it('stores one canonical spelling', () => {
    const text = reminderTriggerText({ kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: -1, localTime: '09:00' } } as ReminderTrigger);
    expect(text).toBe('{"kind":"task_date","role":"deadline","offset":{"kind":"calendar_days","days":-1,"localTime":"09:00"}}');
    expect(v.safeParse(ReminderTriggerTextSchema, text).success).toBe(true);
    expect(v.safeParse(ReminderTriggerTextSchema, '{"role":"deadline","kind":"task_date","offset":{"kind":"calendar_days","days":-1,"localTime":"09:00"}}').success).toBe(false);
    expect(parseReminderTriggerText('nope').ok).toBe(false);
  });
});

describe('resolveReminder', () => {
  it('fires a fixed time as given, and expires a day later by default', () => {
    const resolved = resolveReminder(reminder({ kind: 'at', at: '2026-12-07T15:00:00Z' } as ReminderTrigger, { task_id: null, title: 'Call' }), [], null);
    expect(resolved).toEqual({ state: 'scheduled', fireAt: '2026-12-07T15:00:00Z', dueAt: '2026-12-07T15:00:00Z', expiresAt: '2026-12-08T15:00:00Z', sourceTaskId: null, snoozed: false });
  });

  it('counts elapsed minutes back from the end of an all-day deadline', () => {
    const owner = task({ deadline: point({ kind: 'date', date: '2026-12-10', timezone: zone }) });
    const resolved = resolveReminder(reminder({ kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: -60 } } as ReminderTrigger), [owner], null);
    // The deadline ends at local midnight starting Dec 11 (06:00Z in CST); an hour before is 05:00Z.
    expect(resolved).toMatchObject({ state: 'scheduled', fireAt: '2026-12-11T05:00:00Z', sourceTaskId: 't_task001' });
  });

  it('lands calendar-day offsets on a local time in the date\'s own zone, across a DST change', () => {
    const owner = task({ deadline: point({ kind: 'date', date: '2027-03-15', timezone: zone }) });
    const resolved = resolveReminder(reminder({ kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: -7, localTime: '09:00' } } as ReminderTrigger), [owner], null);
    // March 8, 2027 is before the US spring change on March 14, so CST (UTC-6).
    expect(resolved).toMatchObject({ state: 'scheduled', fireAt: '2027-03-08T15:00:00Z' });
    const after = resolveReminder(reminder({ kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: 0, localTime: '09:00' } } as ReminderTrigger), [owner], null);
    // March 15 is after the change, so CDT (UTC-5).
    expect(after).toMatchObject({ state: 'scheduled', fireAt: '2027-03-15T14:00:00Z' });
  });

  it('moves a local time skipped by the clock change to the next one that exists', () => {
    const owner = task({ deadline: point({ kind: 'date', date: '2027-03-14', timezone: zone }) });
    const resolved = resolveReminder(reminder({ kind: 'task_date', role: 'deadline', offset: { kind: 'calendar_days', days: 0, localTime: '02:30' } } as ReminderTrigger), [owner], null);
    // 02:30 does not exist that night; 08:30Z is 03:30 CDT.
    expect(resolved).toMatchObject({ state: 'scheduled', fireAt: '2027-03-14T08:30:00Z' });
  });

  it('anchors on an inherited deadline and names the ancestor that set it', () => {
    const parent = task({ id: 't_parent1', deadline: point({ kind: 'instant', at: '2026-12-20T18:00:00Z', timezone: zone }) });
    const child = task({ parent_id: 't_parent1' });
    const resolved = resolveReminder(reminder({ kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: -30 } } as ReminderTrigger), [child, parent], null);
    expect(resolved).toMatchObject({ state: 'scheduled', fireAt: '2026-12-20T17:30:00Z', sourceTaskId: 't_parent1' });
  });

  it('resolves an all-day target in the planning zone and a timed one as given', () => {
    const trigger = { kind: 'task_date', role: 'target', offset: { kind: 'calendar_days', days: 0, localTime: '08:00' } } as ReminderTrigger;
    const allDay = task({ due_date: '2026-12-09T12:00:00Z', due_all_day: true });
    expect(resolveReminder(reminder(trigger), [allDay], null)).toEqual({ state: 'waiting', reason: 'no_planning_zone' });
    expect(resolveReminder(reminder(trigger), [allDay], zone)).toMatchObject({ state: 'scheduled', fireAt: '2026-12-09T14:00:00Z' });
    const timed = task({ due_date: '2026-12-09T20:00:00Z', due_all_day: false });
    const before = resolveReminder(reminder({ kind: 'task_date', role: 'target', offset: { kind: 'elapsed_minutes', minutes: -15 } } as ReminderTrigger), [timed], null);
    expect(before).toMatchObject({ state: 'scheduled', fireAt: '2026-12-09T19:45:00Z' });
  });

  it('waits, with a reason, while it cannot fire', () => {
    const trigger = { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: 0 } } as ReminderTrigger;
    expect(resolveReminder(reminder(trigger), [task()], zone)).toEqual({ state: 'waiting', reason: 'missing_anchor' });
    expect(resolveReminder(reminder(trigger), [], zone)).toEqual({ state: 'waiting', reason: 'task_missing' });
    expect(resolveReminder(reminder(trigger), [task({ status: 'done', deadline: point({ kind: 'date', date: '2026-12-10', timezone: zone }) })], zone))
      .toEqual({ state: 'waiting', reason: 'task_closed' });
    expect(resolveReminder(reminder(trigger, { status: 'paused' }), [task()], zone)).toEqual({ state: 'paused' });
  });

  it('applies a snooze only to the firing it delayed', () => {
    const owner = task({ deadline: point({ kind: 'instant', at: '2026-12-20T18:00:00Z', timezone: zone }) });
    const trigger = { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: 0 } } as ReminderTrigger;
    const snoozed = reminder(trigger, { snoozed_until: '2026-12-20T18:10:00Z', snoozed_fire_at: '2026-12-20T18:00:00Z' });
    expect(resolveReminder(snoozed, [owner], zone)).toMatchObject({ dueAt: '2026-12-20T18:10:00Z', expiresAt: '2026-12-21T18:10:00Z', snoozed: true });
    const moved = task({ deadline: point({ kind: 'instant', at: '2026-12-22T18:00:00Z', timezone: zone }) });
    expect(resolveReminder(snoozed, [moved], zone)).toMatchObject({ fireAt: '2026-12-22T18:00:00Z', dueAt: '2026-12-22T18:00:00Z', snoozed: false });
  });
});
