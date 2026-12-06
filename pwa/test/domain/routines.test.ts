import { describe, expect, it } from 'vitest';
import type { Timezone } from '@shared/parse';
import {
  choiceFor, endedRoutines, firstOccurrence, isAllDay, liveRoutines, nextLabel, occurrenceLabel, ruleLabel, rruleFor, scheduleFor, upcoming, zonedInstant,
} from '../../src/domain/routines';
import type { Duty } from '../../src/types';
import { dutyRow } from '../helpers/syncFixtures';

const tz = (zone: string) => zone as Timezone;
const duty = (id: string, extra: Record<string, unknown> = {}) => dutyRow(id, extra) as unknown as Duty;

describe('rules', () => {
  it('turns picker choices into rules and back', () => {
    const cases = [
      [{ kind: 'daily', interval: 1 }, 'FREQ=DAILY'],
      [{ kind: 'daily', interval: 3 }, 'FREQ=DAILY;INTERVAL=3'],
      [{ kind: 'weekdays' }, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
      [{ kind: 'weekly', interval: 2, days: ['TH', 'MO'] }, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'],
      [{ kind: 'monthly', interval: 1 }, 'FREQ=MONTHLY'],
      [{ kind: 'yearly' }, 'FREQ=YEARLY'],
    ] as const;
    for (const [choice, rule] of cases) {
      expect(rruleFor(choice as never)).toBe(rule);
      expect(rruleFor(choiceFor(rule))).toBe(rule);
    }
    expect(choiceFor('FREQ=MONTHLY;BYDAY=2TU')).toEqual({ kind: 'custom', rrule: 'FREQ=MONTHLY;BYDAY=2TU' });
    expect(rruleFor({ kind: 'custom', rrule: ' RRULE:FREQ=MONTHLY;BYDAY=2TU ' })).toBe('FREQ=MONTHLY;BYDAY=2TU');
  });

  it('labels rules in plain words', () => {
    expect(ruleLabel('FREQ=DAILY')).toBe('Every day');
    expect(ruleLabel('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('Every weekday');
    expect(ruleLabel('FREQ=WEEKLY;BYDAY=MO,TH')).toBe('Weekly on Mon, Thu');
    expect(ruleLabel('FREQ=MONTHLY;INTERVAL=2')).toBe('Every 2 months');
    expect(ruleLabel('FREQ=MONTHLY;BYDAY=2TU')).toBe('Monthly (custom)');
    expect(ruleLabel('FREQ=DAILY;COUNT=5')).toBe('Every day, 5 times');
    expect(ruleLabel('nonsense')).toBe('Repeats');
  });
});

describe('scheduleFor', () => {
  it('makes an all-day series with no zone anchored at 12:00Z', () => {
    expect(scheduleFor('FREQ=DAILY', '2026-12-08', null, tz('America/Los_Angeles'))).toEqual({ ok: true, value: { rrule: 'FREQ=DAILY', dtstart: '2026-12-08T12:00:00Z', timezone: null } });
  });

  it('makes a timed series at the local clock time in the zone', () => {
    expect(scheduleFor('FREQ=DAILY', '2026-12-08', '09:30', tz('America/Los_Angeles'))).toEqual({ ok: true, value: { rrule: 'FREQ=DAILY', dtstart: '2026-12-08T17:30:00Z', timezone: 'America/Los_Angeles' } });
  });

  it('starts the next day when the time is skipped by spring forward', () => {
    expect(zonedInstant('2026-03-08', '02:30', 'America/Los_Angeles')).toBeNull();
    const result = scheduleFor('FREQ=DAILY', '2026-03-08', '02:30', tz('America/Los_Angeles'));
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ dtstart: '2026-03-09T09:30:00Z' }) });
  });

  it('rejects an unsupported rule and a bad date', () => {
    expect(scheduleFor('FREQ=SECONDLY', '2026-12-08', null, tz('UTC')).ok).toBe(false);
    expect(scheduleFor('FREQ=DAILY', '', null, tz('UTC')).ok).toBe(false);
  });

  it('previews occurrences with the worker series engine', () => {
    const s = scheduleFor('FREQ=WEEKLY;BYDAY=MO,TH', '2026-12-08', null, tz('UTC'));
    if (!s.ok) throw new Error(s.error);
    expect(firstOccurrence(s.value)).toBe('2026-12-10T12:00:00Z');
    expect(upcoming(s.value, 3)).toEqual(['2026-12-10T12:00:00Z', '2026-12-14T12:00:00Z', '2026-12-17T12:00:00Z']);
  });
});

describe('labels and order', () => {
  const now = new Date('2026-12-08T15:00:00Z');
  it('names the next occurrence; all-day series use the UTC date', () => {
    expect(isAllDay(duty('d_a0001'))).toBe(true);
    expect(occurrenceLabel('2026-12-09T12:00:00Z', true, now)).toBe('Tomorrow');
    expect(nextLabel(duty('d_a0001', { next_occurrence_at: '2026-12-08T12:00:00Z' }), now)).toBe('Today');
    expect(nextLabel(duty('d_a0001', { status: 'ended', next_occurrence_at: null }), now)).toBeNull();
  });

  it('lists live routines soonest first with paused after, and ended ones apart', () => {
    const duties = [
      duty('d_late1', { next_occurrence_at: '2026-12-20T12:00:00Z' }),
      duty('d_paus1', { status: 'paused', next_occurrence_at: '2026-12-09T12:00:00Z' }),
      duty('d_soon1', { next_occurrence_at: '2026-12-09T12:00:00Z' }),
      duty('d_endd1', { status: 'ended', next_occurrence_at: null }),
    ];
    expect(liveRoutines(duties).map(d => d.id)).toEqual(['d_soon1', 'd_late1', 'd_paus1']);
    expect(endedRoutines(duties).map(d => d.id)).toEqual(['d_endd1']);
  });
});
