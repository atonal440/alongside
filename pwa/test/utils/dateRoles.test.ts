import { describe, expect, test } from 'vitest';
import { datePointLabel } from '../../src/utils/design';
import { isReady } from '@shared/readiness';
import { makeTask } from '../helpers/fixtures';

const LA = 'America/Los_Angeles';
const date = (value: string, timezone = LA) => JSON.stringify({ kind: 'date', date: value, timezone });
const instant = (at: string, timezone = LA) => JSON.stringify({ kind: 'instant', at, timezone });
const NOW = '2026-10-05T12:00:00.000Z';

describe('datePointLabel', () => {
  test('shows a date as entered and an instant in its own zone', () => {
    expect(datePointLabel(date('2026-10-09'))).toBe('2026-10-09');
    expect(datePointLabel(instant('2026-10-10T00:30:00Z'))).toBe('2026-10-09 at 17:30');
  });
  test('shows nothing for text that is not a point', () => {
    expect(datePointLabel('nope')).toBe('');
  });
});

describe('readiness', () => {
  test('a task is not ready before its available_from opens', () => {
    const task = makeTask({ available_from: date('2026-10-07') });
    expect(isReady(task, [], [task], NOW)).toBe(false);
    expect(isReady(task, [], [task], '2026-10-08T00:00:00.000Z')).toBe(true);
  });
});
