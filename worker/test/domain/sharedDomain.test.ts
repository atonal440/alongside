import { describe, expect, it } from 'vitest';
import { dutyFromRow } from '@shared/domain/duty';
import { reminderFromRow } from '@shared/domain/reminder';
import { parseSchema } from '@shared/parse';
import { DutyRowSchema, ReminderRowSchema } from '@shared/wire/rows';
import type { Duty, Reminder } from '@shared/types';

function makeDuty(overrides: Record<string, unknown> = {}): Duty {
  const parsed = parseSchema(DutyRowSchema, {
    id: 'd_abc12',
    title: 'Water plants',
    notes: null,
    kickoff_note: null,
    task_type: 'action',
    project_id: null,
    rrule: 'FREQ=DAILY',
    dtstart: '2026-05-01T09:00:00Z',
    timezone: 'UTC',
    status: 'active',
    catch_up: 'next',
    last_spawned_at: null,
    next_occurrence_at: '2026-05-01T09:00:00Z',
    created_at: '2026-05-01T00:00:00Z',
    updated_at: '2026-05-01T00:00:00Z',
    ...overrides,
  });
  if (!parsed.ok) throw new Error('Invalid test duty fixture.');
  return parsed.value;
}

function makeReminder(overrides: Record<string, unknown> = {}): Reminder {
  const parsed = parseSchema(ReminderRowSchema, {
    id: 'r_abc12',
    title: 'Stand up',
    notes: null,
    task_id: null,
    trigger_json: '{"kind":"at","at":"2026-05-01T09:00:00Z"}',
    status: 'active',
    past_due: 'send_now',
    expires_after_minutes: 1440,
    snoozed_until: null,
    snoozed_fire_at: null,
    created_at: '2026-05-01T00:00:00Z',
    updated_at: '2026-05-01T00:00:00Z',
    ...overrides,
  });
  if (!parsed.ok) throw new Error('Invalid test reminder fixture.');
  return parsed.value;
}

describe('shared/domain/duty', () => {
  it('narrows active, paused, and ended duties with status discriminant', () => {
    const active = dutyFromRow(makeDuty());
    expect(active.ok).toBe(true);
    if (active.ok) {
      expect(active.value.status).toBe('active');
      expect(active.value.nextOccurrenceAt).toBe('2026-05-01T09:00:00Z');
    }

    const ended = dutyFromRow(makeDuty({ status: 'ended', next_occurrence_at: null }));
    expect(ended.ok).toBe(true);
    if (ended.ok) {
      expect(ended.value.status).toBe('ended');
      expect(ended.value.nextOccurrenceAt).toBeNull();
    }
  });
});

describe('shared/domain/reminder', () => {
  it('narrows standalone reminders to fixed-time triggers with a required title', () => {
    const parsed = reminderFromRow(makeReminder());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.target.kind).toBe('standalone');
      expect(parsed.value.target.title).toBe('Stand up');
      expect(parsed.value.target.trigger.kind).toBe('at');
      expect(parsed.value.snooze).toEqual({ kind: 'none' });
    }
  });

  it('narrows task reminders with snooze state', () => {
    const parsed = reminderFromRow(makeReminder({
      title: null,
      task_id: 't_abc12',
      trigger_json: '{"kind":"task_date","role":"target","offset":{"kind":"elapsed_minutes","minutes":-30}}',
      snoozed_until: '2026-05-01T09:30:00Z',
      snoozed_fire_at: '2026-05-01T08:30:00Z',
    }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.target.kind).toBe('task');
      expect(parsed.value.target.taskId).toBe('t_abc12');
      expect(parsed.value.snooze).toEqual({
        kind: 'snoozed',
        until: '2026-05-01T09:30:00Z',
        fireAt: '2026-05-01T08:30:00Z',
      });
    }
  });
});
