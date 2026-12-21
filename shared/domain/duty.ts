import {
  MinuteInstantSchema,
  parseSchema,
  parseSeriesRrule,
  parseTimezone,
  isSeriesOccurrence,
  nextOccurrenceAfter,
  validationError,
  type MinuteInstant,
  type SeriesRruleParts,
  type Timezone,
  type ValidationError,
} from '../parse';
import { err, ok, type Result } from '../result';
import type { Duty } from '../types';

export interface DutyDomainBase {
  row: Duty;
  parts: SeriesRruleParts;
  dtstart: MinuteInstant;
  timezone: Timezone | null;
  cursor: MinuteInstant | null;
}

export type ActiveDutyDomain = DutyDomainBase & {
  status: 'active';
  nextOccurrenceAt: MinuteInstant | null;
};

export type PausedDutyDomain = DutyDomainBase & {
  status: 'paused';
  nextOccurrenceAt: MinuteInstant | null;
};

export type EndedDutyDomain = DutyDomainBase & {
  status: 'ended';
  nextOccurrenceAt: null;
};

/**
 * A duty row whose schedule has been parsed and cross-checked, discriminated by `status`
 * so ended duties statically guarantee `nextOccurrenceAt: null`.
 */
export type DutyDomain = ActiveDutyDomain | PausedDutyDomain | EndedDutyDomain;

/** Backward-compatible alias for `DutyDomain`. */
export type DutySeries = DutyDomain;

/** Search budgets and expansion caps are reported as invalid rows, never thrown into a batch. */
function guarded<T>(label: string, run: () => T): Result<T, ValidationError[]> {
  try {
    return ok(run());
  } catch (cause) {
    return err([validationError('series_search', `${label}: ${cause instanceof Error ? cause.message : 'series search failed'}`)]);
  }
}

export function dutyFromRow(row: Duty): Result<DutyDomain, ValidationError[]> {
  const errors: ValidationError[] = [];
  const rule = parseSeriesRrule(row.rrule);
  if (!rule.ok) errors.push(...rule.error.map(issue => ({ ...issue, path: ['rrule'] })));
  const dtstart = parseSchema(MinuteInstantSchema, row.dtstart);
  if (!dtstart.ok) errors.push(validationError('dtstart', 'Expected a UTC instant.', ['dtstart']));
  let timezone: Timezone | null = null;
  if (row.timezone !== null) {
    const parsed = parseTimezone(row.timezone);
    if (parsed.ok) timezone = parsed.value; else errors.push(validationError('timezone', 'Expected an IANA timezone.', ['timezone']));
  }
  const cursor = row.last_spawned_at === null ? ok(null) : parseSchema(MinuteInstantSchema, row.last_spawned_at);
  if (!cursor.ok) errors.push(validationError('last_spawned_at', 'Expected a UTC instant.', ['last_spawned_at']));
  const next = row.next_occurrence_at === null ? ok(null) : parseSchema(MinuteInstantSchema, row.next_occurrence_at);
  if (!next.ok) errors.push(validationError('next_occurrence_at', 'Expected a UTC instant.', ['next_occurrence_at']));
  if (!rule.ok || !dtstart.ok || !cursor.ok || !next.ok || errors.length > 0) return err(errors);

  const { parts } = rule.value;
  if (parts.until !== undefined && Date.parse(parts.until) < Date.parse(dtstart.value)) {
    errors.push(validationError('until_before_dtstart', 'The series ends before it starts.', ['rrule']));
  }
  if (row.status === 'ended' && next.value !== null) {
    errors.push(validationError('ended_with_next', 'An ended duty has no next occurrence.', ['next_occurrence_at']));
  }
  if (cursor.value !== null) {
    if (Date.parse(cursor.value) < Date.parse(dtstart.value)) {
      errors.push(validationError('cursor_before_dtstart', 'The cursor precedes the series start.', ['last_spawned_at']));
    } else {
      const onCalendar = guarded('cursor', () => isSeriesOccurrence(parts, dtstart.value, timezone, cursor.value as MinuteInstant));
      if (!onCalendar.ok) errors.push(...onCalendar.error);
      else if (!onCalendar.value) errors.push(validationError('cursor_off_calendar', 'The cursor is not an occurrence of the rule.', ['last_spawned_at']));
    }
  }
  if (errors.length === 0 && row.status !== 'ended') {
    const expected = guarded('next occurrence', () => nextOccurrenceAfter(parts, dtstart.value, timezone, cursor.value));
    if (!expected.ok) errors.push(...expected.error);
    else if (expected.value !== next.value) {
      errors.push(validationError('next_mismatch', 'The stored next occurrence does not follow the cursor.', ['next_occurrence_at']));
    }
  }
  if (errors.length > 0) return err(errors);

  const base: DutyDomainBase = {
    row,
    parts,
    dtstart: dtstart.value,
    timezone,
    cursor: cursor.value,
  };

  if (row.status === 'ended') {
    return ok({ ...base, status: 'ended', nextOccurrenceAt: null });
  }
  if (row.status === 'paused') {
    return ok({ ...base, status: 'paused', nextOccurrenceAt: next.value });
  }
  return ok({ ...base, status: 'active', nextOccurrenceAt: next.value });
}
