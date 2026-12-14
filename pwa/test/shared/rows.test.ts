import { describe, test, expect } from 'vitest';
import { parseTaskRow, parseProjectRow, parseTaskLinkRow } from '@shared/wire/rows';
import { makeTask, makeProject, makeLink } from '../helpers/fixtures';

// Helper: assert a parse result is ok
function assertOk<T, E>(result: { ok: true; value: T } | { ok: false; error: E }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Expected ok result');
  return result.value;
}

describe('parseTaskRow', () => {
  test('accepts a valid task fixture', () => {
    const result = parseTaskRow(makeTask());
    assertOk(result);
  });

  test('rejects a bad id format', () => {
    const result = parseTaskRow(makeTask({ id: 'task_123' }));
    expect(result.ok).toBe(false);
  });

  test('rejects unknown status', () => {
    const result = parseTaskRow(makeTask({ status: 'active' as never }));
    expect(result.ok).toBe(false);
  });

  test('rejects malformed updated_at', () => {
    const result = parseTaskRow(makeTask({ updated_at: '2026-06-09' }));
    expect(result.ok).toBe(false);
  });

  test('rejects overlong title', () => {
    const result = parseTaskRow(makeTask({ title: 'x'.repeat(201) }));
    expect(result.ok).toBe(false);
  });

  test('rejects empty title', () => {
    const result = parseTaskRow(makeTask({ title: '   ' }));
    expect(result.ok).toBe(false);
  });

  test('rejects malformed defer_until', () => {
    const result = parseTaskRow(makeTask({ defer_until: 'tomorrow' as never }));
    expect(result.ok).toBe(false);
  });

  test('rejects missing defer_kind (required in canonical shape)', () => {
    const { defer_kind: _, ...withoutDeferKind } = makeTask();
    const result = parseTaskRow(withoutDeferKind);
    expect(result.ok).toBe(false);
  });

  test('accepts valid recurrence string', () => {
    const result = parseTaskRow(makeTask({ due_date: '2026-07-01', recurrence: 'FREQ=WEEKLY' }));
    assertOk(result);
  });

  test('accepts defer_kind=until with valid defer_until', () => {
    const result = parseTaskRow(
      makeTask({ defer_kind: 'until', defer_until: '2026-12-01T09:00:00.000Z' }),
    );
    assertOk(result);
  });
});

describe('parseProjectRow', () => {
  test('accepts a valid project fixture', () => {
    const result = parseProjectRow(makeProject());
    assertOk(result);
  });

  test('rejects bad project id format', () => {
    const result = parseProjectRow(makeProject({ id: 'project_123' }));
    expect(result.ok).toBe(false);
  });
});

describe('parseTaskLinkRow', () => {
  test('accepts a valid link fixture', () => {
    const result = parseTaskLinkRow(makeLink());
    assertOk(result);
  });

  test('rejects unknown link type', () => {
    const result = parseTaskLinkRow(makeLink({ link_type: 'depends_on' as never }));
    expect(result.ok).toBe(false);
  });
});

describe('DutyRowSchema & ReminderRowSchema', () => {
  const now = '2026-10-01T10:00:00.000Z';
  const duty = {
    id: 'd_abc001',
    title: 'Water plants',
    notes: null,
    kickoff_note: null,
    task_type: 'action',
    project_id: null,
    rrule: 'FREQ=WEEKLY;BYDAY=SU',
    dtstart: '2026-10-04T09:00:00Z',
    timezone: 'UTC',
    status: 'active',
    catch_up: 'next',
    last_spawned_at: null,
    next_occurrence_at: '2026-10-04T09:00:00Z',
    created_at: now,
    updated_at: now,
  };
  const reminder = {
    id: 'r_abc001',
    title: 'Take meds',
    notes: null,
    task_id: null,
    trigger_json: '{"kind":"at","at":"2026-10-04T09:00:00Z"}',
    status: 'active',
    past_due: 'send_now',
    expires_after_minutes: 60,
    snoozed_until: null,
    snoozed_fire_at: null,
    created_at: now,
    updated_at: now,
  };

  test('accepts valid duty and rejects bad status or rrule', async () => {
    const { DutyRowSchema } = await import('@shared/wire/rows');
    const { parseSchema } = await import('@shared/parse');
    expect(parseSchema(DutyRowSchema, duty).ok).toBe(true);
    expect(parseSchema(DutyRowSchema, { ...duty, status: 'archived' }).ok).toBe(false);
    expect(parseSchema(DutyRowSchema, { ...duty, rrule: 'FREQ=SECONDLY' }).ok).toBe(false);
  });

  test('accepts valid reminder and enforces standalone title/at and paired snooze invariants', async () => {
    const { ReminderRowSchema } = await import('@shared/wire/rows');
    const { parseSchema } = await import('@shared/parse');
    expect(parseSchema(ReminderRowSchema, reminder).ok).toBe(true);
    expect(parseSchema(ReminderRowSchema, { ...reminder, title: null }).ok).toBe(false);
    expect(parseSchema(ReminderRowSchema, { ...reminder, snoozed_until: '2026-10-04T10:00:00Z' }).ok).toBe(false);
    expect(parseSchema(ReminderRowSchema, { ...reminder, snoozed_until: '2026-10-04T10:00:00Z', snoozed_fire_at: '2026-10-04T09:00:00Z' }).ok).toBe(true);
  });
});
