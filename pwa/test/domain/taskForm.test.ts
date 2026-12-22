import { describe, test, expect } from 'vitest';
import { changedTaskFields, dueFields, foreignZone, parseTaskForm, parseQuickAddTitle, pointFields } from '../../src/domain/taskForm';
import { browserZone } from '../../src/domain/routines';
import { parseTemporalPoint, temporalPointText } from '@shared/temporal';
import type { TaskFormInput } from '../../src/domain/taskForm';

function baseInput(overrides: Partial<TaskFormInput> = {}): TaskFormInput {
  return {
    title: 'Buy milk',
    notes: '',
    kickoffNote: '',
    dueDate: '',
    dueTime: '',
    startDate: '',
    startTime: '',
    deadlineDate: '',
    deadlineTime: '',
    taskType: 'action',
    projectId: null,
    sessionLog: '',
    deferKind: 'none',
    deferUntil: '',
    ...overrides,
  };
}

// ─── parseTaskForm ────────────────────────────────────────────────────────────

describe('parseTaskForm — title', () => {
  test('valid title returns ok preserving original value (no trim)', () => {
    const result = parseTaskForm(baseInput({ title: '  Buy milk  ' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Edit-form titles are NOT trimmed so round-trips don't silently rewrite stored whitespace.
    expect(result.value.title).toBe('  Buy milk  ');
  });

  test('empty string → error on title', () => {
    const result = parseTaskForm(baseInput({ title: '' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.title).toBeDefined();
  });

  test('whitespace-only → error on title', () => {
    const result = parseTaskForm(baseInput({ title: '   ' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.title).toBeDefined();
  });

  test('exactly 200 chars → ok', () => {
    const result = parseTaskForm(baseInput({ title: 'a'.repeat(200) }));
    expect(result.ok).toBe(true);
  });

  test('201 chars → error on title', () => {
    const result = parseTaskForm(baseInput({ title: 'a'.repeat(201) }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.title).toBeDefined();
  });
});

describe('parseTaskForm — notes', () => {
  test('empty string → null in patch', () => {
    const result = parseTaskForm(baseInput({ notes: '' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notes).toBeNull();
  });

  test('non-empty notes → included in patch', () => {
    const result = parseTaskForm(baseInput({ notes: 'Some notes' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notes).toBe('Some notes');
  });

  test('over 10 000 chars → error on notes', () => {
    const result = parseTaskForm(baseInput({ notes: 'a'.repeat(10_001) }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.notes).toBeDefined();
  });
});

describe('parseTaskForm — kickoffNote', () => {
  test('empty → null', () => {
    const result = parseTaskForm(baseInput({ kickoffNote: '' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kickoff_note).toBeNull();
  });

  test('over 2 000 chars → error', () => {
    const result = parseTaskForm(baseInput({ kickoffNote: 'a'.repeat(2_001) }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kickoffNote).toBeDefined();
  });
});

describe('parseTaskForm — sessionLog', () => {
  test('empty → null', () => {
    const result = parseTaskForm(baseInput({ sessionLog: '' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.session_log).toBeNull();
  });

  test('over 10 000 chars → error', () => {
    const result = parseTaskForm(baseInput({ sessionLog: 'a'.repeat(10_001) }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.sessionLog).toBeDefined();
  });
});

describe('parseTaskForm — dueDate', () => {
  test('empty → null due_date', () => {
    const result = parseTaskForm(baseInput({ dueDate: '' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.due_date).toBeNull();
    // The worker refuses an all-day flag without a date.
    expect(result.value.due_all_day).toBeNull();
  });

  test('valid ISO date → anchored to noon UTC, due_all_day true (Decision 4 all-day convention)', () => {
    const result = parseTaskForm(baseInput({ dueDate: '2026-07-01' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.due_date).toBe('2026-07-01T12:00:00Z');
    expect(result.value.due_all_day).toBe(true);
  });

  test('invalid date string → error on dueDate', () => {
    const result = parseTaskForm(baseInput({ dueDate: 'not-a-date' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.dueDate).toBeDefined();
  });

  test('impossible date (Feb 30) → error on dueDate', () => {
    const result = parseTaskForm(baseInput({ dueDate: '2026-02-30' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.dueDate).toBeDefined();
  });

  // Regression: a due_date with a real time-of-day (settable via MCP/REST,
  // not just this date-only picker) must survive an edit-form save that
  // doesn't touch the due date — otherwise saving an unrelated field (title,
  // notes, ...) silently collapses it to the noon-UTC all-day anchor. This
  // also requires preserving due_all_day itself (existingDueAllGay: false),
  // not just due_date — the flag is what fixes the codex-flagged bug for real.
  test('unchanged date preserves an existing timed due_date and its due_all_day', () => {
    const original = '2026-07-01T09:30:00Z';
    const result = parseTaskForm(baseInput({
      dueDate: '2026-07-01',
      dueTime: dueFields(original, false).time,
      existingDueDate: original,
      existingDueAllDay: false,
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.due_date).toBe(original);
    expect(result.value.due_all_day).toBe(false);
  });

  test('changed date re-anchors to noon UTC with due_all_day true, discarding the old time-of-day', () => {
    const original = '2026-07-01T09:30:00Z';
    const result = parseTaskForm(baseInput({
      dueDate: '2026-07-15',
      existingDueDate: original,
      existingDueAllDay: false,
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.due_date).toBe('2026-07-15T12:00:00Z');
    expect(result.value.due_all_day).toBe(true);
  });
});

describe('parseTaskForm — defer', () => {
  test('deferKind=none → defer_until null in patch', () => {
    const result = parseTaskForm(baseInput({ deferKind: 'none', deferUntil: '' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.defer_kind).toBe('none');
    expect(result.value.defer_until).toBeNull();
  });

  test('deferKind=someday → defer_until null, focused_until null in patch', () => {
    const result = parseTaskForm(baseInput({ deferKind: 'someday' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.defer_kind).toBe('someday');
    expect(result.value.defer_until).toBeNull();
    expect(result.value.focused_until).toBeNull();
  });

  test('deferKind=until with date → defer_until at 9am ISO in patch', () => {
    const result = parseTaskForm(baseInput({ deferKind: 'until', deferUntil: '2026-07-10' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.defer_kind).toBe('until');
    expect(result.value.defer_until).toBeTruthy();
    expect(result.value.defer_until).toContain('2026-07-10');
  });

  test('deferKind=until with unchanged date preserves original timestamp', () => {
    const original = '2026-07-10T17:00:00.000Z';
    const result = parseTaskForm(baseInput({
      deferKind: 'until',
      deferUntil: '2026-07-10',
      existingDeferUntil: original,
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.defer_until).toBe(original);
  });

  test('deferKind=until with changed date normalizes to 9am', () => {
    const original = '2026-07-10T17:00:00.000Z';
    const result = parseTaskForm(baseInput({
      deferKind: 'until',
      deferUntil: '2026-07-15', // different date
      existingDeferUntil: original,
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.defer_until).toContain('2026-07-15');
    expect(result.value.defer_until).not.toBe(original);
  });

  test('deferKind=until with no date → error on deferUntil', () => {
    const result = parseTaskForm(baseInput({ deferKind: 'until', deferUntil: '' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.deferUntil).toBeDefined();
  });
});

describe('parseTaskForm — multiple errors', () => {
  test('title + due date errors both reported', () => {
    const result = parseTaskForm(baseInput({ title: '', dueDate: 'not a date' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.title).toBeDefined();
    expect(result.error.dueDate).toBeDefined();
  });
});

// ─── parseQuickAddTitle ───────────────────────────────────────────────────────

describe('parseQuickAddTitle', () => {
  test('valid title → ok with trimmed NonEmptyString<200>', () => {
    const result = parseQuickAddTitle('  Buy eggs  ');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBe('Buy eggs');
  });

  test('empty string → error string', () => {
    const result = parseQuickAddTitle('');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(typeof result.error).toBe('string');
    expect(result.error.length).toBeGreaterThan(0);
  });

  test('whitespace-only → error', () => {
    const result = parseQuickAddTitle('   ');
    expect(result.ok).toBe(false);
  });

  test('exactly 200 chars → ok', () => {
    const result = parseQuickAddTitle('a'.repeat(200));
    expect(result.ok).toBe(true);
  });

  test('201 chars → error', () => {
    const result = parseQuickAddTitle('a'.repeat(201));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(typeof result.error).toBe('string');
  });
});

// ─── times and hard dates ─────────────────────────────────────────────────────

const text = (point: unknown) => { const parsed = parseTemporalPoint(point); if (!parsed.ok) throw new Error('bad point'); return temporalPointText(parsed.value); };
const value = (overrides: Partial<TaskFormInput>) => { const r = parseTaskForm(baseInput(overrides)); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };
const problems = (overrides: Partial<TaskFormInput>) => { const r = parseTaskForm(baseInput(overrides)); return r.ok ? {} : r.error; };

describe('parseTaskForm — due time', () => {
  test('a day with a time is that clock time in the browser zone', () => {
    const patch = value({ dueDate: '2026-07-01', dueTime: '17:30' });
    expect(new Date(patch.due_date!).getTime()).toBe(new Date(2026, 6, 1, 17, 30).getTime());
    expect(patch.due_all_day).toBe(false);
  });

  test('removing the time makes it all-day, and a time without a day is no date', () => {
    const existing = { existingDueDate: '2026-07-01T09:30:00Z', existingDueAllDay: false };
    const { day } = dueFields('2026-07-01T09:30:00Z', false);
    expect(value({ ...existing, dueDate: day })).toMatchObject({ due_date: `${day}T12:00:00Z`, due_all_day: true });
    expect(value({ ...existing, dueTime: '09:30' })).toMatchObject({ due_date: null, due_all_day: null });
  });

  test('only the all-day flag changing is still a change', () => {
    const opened = { ...value({}), notes: null, kickoff_note: null, session_log: null, due_date: '2026-07-01T12:00:00Z', due_all_day: false } as Parameters<typeof changedTaskFields>[1];
    expect(changedTaskFields({ due_date: '2026-07-01T12:00:00Z' as never, due_all_day: true }, opened)).toEqual({ due_date: '2026-07-01T12:00:00Z', due_all_day: true });
    expect(changedTaskFields({ due_date: '2026-07-01T12:00:00Z' as never, due_all_day: false }, opened)).toEqual({});
  });
});

describe('parseTaskForm — start and deadline', () => {
  const timed = text({ kind: 'instant', at: '2026-07-01T16:00:00Z', timezone: 'Asia/Tokyo' });

  test('a day alone is a date point and a time makes it an instant, in the browser zone', () => {
    const patch = value({ startDate: '2026-07-01', deadlineDate: '2026-07-03', deadlineTime: '09:00' });
    expect(JSON.parse(patch.available_from!)).toEqual({ kind: 'date', date: '2026-07-01', timezone: browserZone() });
    expect(JSON.parse(patch.deadline!)).toEqual({ kind: 'instant', at: new Date(2026, 6, 3, 9).toISOString().replace('.000', ''), timezone: browserZone() });
  });

  test('a date entered in another zone shows in that zone, stays as stored when untouched and keeps the zone when moved', () => {
    expect(pointFields(timed)).toEqual({ day: '2026-07-02', time: '01:00' });
    expect(foreignZone(timed)).toBe('Asia/Tokyo');
    expect(value({ existingDeadline: timed, deadlineDate: '2026-07-02', deadlineTime: '01:00' }).deadline).toBe(timed);
    expect(JSON.parse(value({ existingDeadline: timed, deadlineDate: '2026-07-03', deadlineTime: '01:00' }).deadline!)).toEqual({ kind: 'instant', at: '2026-07-02T16:00:00Z', timezone: 'Asia/Tokyo' });
    expect(value({ existingDeadline: timed }).deadline).toBeNull();
  });

  test('a time the clocks skip and an impossible day are refused', () => {
    const existingStart = text({ kind: 'date', date: '2026-03-01', timezone: 'America/New_York' });
    expect(problems({ existingStart, startDate: '2026-03-08', startTime: '02:30' }).startDate).toMatch(/does not exist/);
    expect(problems({ deadlineDate: '2026-02-30' }).deadlineDate).toBeDefined();
    expect(problems({ deadlineDate: '2026-02-30', deadlineTime: '10:00' }).deadlineDate).toBeDefined();
  });

  test('a two-digit year is refused everywhere a date is typed', () => {
    const day = '0026-07-03';
    const all = problems({ dueDate: day, startDate: day, deadlineDate: day, deadlineTime: '09:00', deferKind: 'until', deferUntil: day });
    expect(Object.keys(all).sort()).toEqual(['deadlineDate', 'deferUntil', 'dueDate', 'startDate']);
  });

  test('a deadline before the start is refused, unless neither was touched', () => {
    expect(problems({ startDate: '2026-07-05', deadlineDate: '2026-07-03' }).deadlineDate).toMatch(/after the start/);
    expect(problems({ startDate: '2026-07-03', deadlineDate: '2026-07-03' })).toEqual({});
    const existingStart = text({ kind: 'date', date: '2026-07-05', timezone: 'UTC' });
    const existingDeadline = text({ kind: 'date', date: '2026-07-03', timezone: 'UTC' });
    expect(problems({ existingStart, existingDeadline, startDate: '2026-07-05', deadlineDate: '2026-07-03' })).toEqual({});
  });
});
