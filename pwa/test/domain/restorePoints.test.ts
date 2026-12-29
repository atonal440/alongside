import { describe, expect, test } from 'vitest';
import { parseRestorePoints, type RestorePoints } from '@shared/wire/restorePoints';
import { choiceAt, exportFileName, localInputValue, migrationName, restoreLines, rollbackLines } from '../../src/domain/restorePoints';

const parsed = parseRestorePoints({
  contractVersion: 2, available: true, earliest: '2026-12-01T00:00:00.000Z', points: [], newer: [],
  migrations: [{ id: '009_tags', at: '2026-12-05T00:00:00.000Z' }, { id: '010_calendar', at: '2026-12-20T00:00:00.000Z' }],
});
if (!parsed.ok) throw new Error('fixture');
const state: RestorePoints = parsed.value;
const now = new Date('2026-12-29T12:00:00Z');
const local = (iso: string) => localInputValue(new Date(iso));

describe('restore points', () => {
  test('reads a chosen time, and says which changes it would make again', () => {
    const choice = choiceAt(local('2026-12-10T08:30:00Z'), state, now);
    expect(choice).toMatchObject({ at: '2026-12-10T08:30:00.000Z', reapplies: ['010_calendar'] });
    expect(rollbackLines(choice!).join(' ')).toContain('makes this database change again right away: calendar. To undo');
    expect(rollbackLines({ ...choice!, reapplies: [] })).toHaveLength(2);
  });

  test('knows the shape the database had then from the next restore point', () => {
    const point = (at: string, reapplies: string[], newer: string[]) =>
      ({ bookmark: `b-${at}`, at, reason: 'migration', migrations: [], reapplies, newer }) as unknown as RestorePoints['points'][number];
    // 010 ran on the 14th and was rolled back, with its code, on the 16th.
    const history = { ...state, migrations: [state.migrations[0]!], points: [point('2026-12-16T00:00:00.000Z', [], ['010_calendar']), point('2026-12-14T00:00:00.000Z', [], [])] };
    const newer = (iso: string) => choiceAt(local(iso), history, now)!.newer;
    expect([newer('2026-12-13T00:00:00Z'), newer('2026-12-15T00:00:00Z'), newer('2026-12-17T00:00:00Z')]).toEqual([[], ['010_calendar'], []]);
    expect(rollbackLines(choiceAt(local('2026-12-15T00:00:00Z'), history, now)!).join(' ')).toContain('does not know: calendar');
    expect(choiceAt(local('2026-12-20T00:00:00Z'), { ...state, newer: ['011_x'] }, now)!.newer).toEqual(['011_x']);
  });

  test('does not call a change new because it ran again after a rollback', () => {
    const undo = { bookmark: 'b', at: '2026-12-20T00:00:00.000Z', reason: 'rollback', migrations: [], reapplies: [], newer: [] } as unknown as RestorePoints['points'][number];
    const again = { ...state, points: [undo], migrations: [{ ...state.migrations[0]!, at: '2026-12-20T00:00:01.000Z' }] } as RestorePoints;
    expect(choiceAt(local('2026-12-18T00:00:00Z'), again, now)!.reapplies).toEqual([]);
  });

  test('refuses times it cannot go back to', () => {
    for (const value of ['', 'nonsense', local('2026-11-30T00:00:00Z'), local('2026-12-30T00:00:00Z')]) expect(choiceAt(value, state, now)).toBeNull();
  });

  test('names things for people', () => {
    expect(migrationName('011_duty_sets')).toBe('duty sets');
    expect(exportFileName(new Date(2026, 0, 2, 3, 4))).toBe('alongside-2026-01-02-0304.json');
    const none = { tasks: 0, projects: 0, links: 0, duties: 0, reminders: 0, tags: 0, filters: 0, preferences: 0, planning_settings: 0 as const, action_log: 0 };
    expect(restoreLines({ ...none, tasks: 2 }, { ...none, tasks: 1, duties: 3 })).toEqual(['Tasks: 2 now, 1 in the file', 'Routines: 0 now, 3 in the file']);
  });
});
