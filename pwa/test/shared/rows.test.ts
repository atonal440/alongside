import { describe, test, expect } from 'vitest';
import { parseSchema, type TagId } from '@shared/parse';
import { FilterRowSchema, parseTaskRow, parseProjectRow, parseTaskLinkRow, TagRowSchema, tagIdsText } from '@shared/wire/rows';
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

describe('planning fields', () => {
  test('reads a row written before they existed as empty', () => {
    const { priority: _p, estimate_minutes: _e, tag_ids: _t, ...old } = makeTask();
    expect(assertOk(parseTaskRow(old))).toMatchObject({ priority: 'none', estimate_minutes: null, tag_ids: '[]' });
  });

  test('accepts only the canonical tag list spelling', () => {
    const tags = (tag_ids: string) => parseTaskRow({ ...makeTask(), tag_ids }).ok;
    expect(tagIdsText(['g_bbbbb', 'g_aaaaa', 'g_bbbbb'] as TagId[])).toBe('["g_aaaaa","g_bbbbb"]');
    expect(tags('["g_aaaaa","g_bbbbb"]')).toBe(true);
    const many = (count: number) => JSON.stringify(Array.from({ length: count }, (_, i) => `g_tag${String(i).padStart(2, '0')}`));
    expect(tags(many(20))).toBe(true);
    for (const bad of ['["g_bbbbb","g_aaaaa"]', '["g_aaaaa","g_aaaaa"]', '["g_aaaaa", "g_bbbbb"]', '["t_aaaaa"]', '{}', 'null', '', many(21)]) expect(tags(bad), bad).toBe(false);
  });

  test('bounds estimates to whole minutes', () => {
    const estimate = (estimate_minutes: unknown) => parseTaskRow({ ...makeTask(), estimate_minutes }).ok;
    expect([null, 1, 60_000].map(estimate)).toEqual([true, true, true]);
    expect([0, 1.5, 60_001, '30'].map(estimate)).toEqual([false, false, false, false]);
  });
});

describe('tags and saved filters', () => {
  const stamps = { position: null, created_at: '2026-06-09T10:00:00.000Z', updated_at: '2026-06-09T10:00:00.000Z' };

  test('caps a tag title', () => {
    const tag = (title: string) => parseSchema(TagRowSchema, { id: 'g_aaaaa', title, ...stamps }).ok;
    expect(tag('x'.repeat(50))).toBe(true);
    expect(tag('x'.repeat(51))).toBe(false);
    expect(tag(' ')).toBe(false);
  });

  test('accepts a query of an unknown version, but not one without a version', () => {
    const filter = (query_json: string) => parseSchema(FilterRowSchema, { id: 'f_aaaaa', title: 'Calls', query_json, ...stamps }).ok;
    expect(filter('{"version":99,"unknown":[1]}')).toBe(true);
    for (const bad of ['{}', '[]', 'null', '{"version":"1"}', 'nope']) expect(filter(bad), bad).toBe(false);
  });
});
