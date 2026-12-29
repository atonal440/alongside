import type { Duty } from '@shared/types';
import type { IsoDateTime, MinuteInstant, SeriesRrule, Timezone } from '@shared/parse';
import { parseMinuteInstant, parseTimezone } from '@shared/parse';
import { nextOccurrenceAfter, parseSeriesRrule } from '@shared/parse/recurrence';
import type { Result } from '@shared/result';
import { err, ok } from '@shared/result';

/**
 * Routines are the PWA's name for duties: repeating series the worker turns into tasks as each
 * occurrence comes due (docs/worker/duties.md). These helpers are pure so the view, the optimistic
 * overlay and the tests share them. They mirror the Android app (`domain/Schedule.kt`, `Series.kt`).
 */

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const WEEKDAY_SHORT: Record<Weekday, string> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' };
export const weekdayShort = (day: Weekday): string => WEEKDAY_SHORT[day];

/** What the schedule picker offers; `custom` takes a raw RRULE. */
export type RepeatChoice =
  | { kind: 'daily'; interval: number }
  | { kind: 'weekdays' }
  | { kind: 'weekly'; interval: number; days: Weekday[] }
  | { kind: 'monthly'; interval: number }
  | { kind: 'yearly' }
  | { kind: 'custom'; rrule: string };

/** The RRULE a picker choice stands for. Monthly and yearly repeat on the start date's day. */
export function rruleFor(choice: RepeatChoice): string {
  const every = (interval: number) => (interval > 1 ? `;INTERVAL=${interval}` : '');
  switch (choice.kind) {
    case 'daily': return `FREQ=DAILY${every(choice.interval)}`;
    case 'weekdays': return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly': {
      const days = WEEKDAYS.filter(day => choice.days.includes(day));
      return `FREQ=WEEKLY${every(choice.interval)}${days.length > 0 ? `;BYDAY=${days.join(',')}` : ''}`;
    }
    case 'monthly': return `FREQ=MONTHLY${every(choice.interval)}`;
    case 'yearly': return 'FREQ=YEARLY';
    case 'custom': return choice.rrule.trim().replace(/^RRULE:/i, '');
  }
}

/** The picker state that reproduces a rule, so "Change schedule" opens on the current one. */
export function choiceFor(rrule: string): RepeatChoice {
  const parts = ruleParts(rrule);
  const keys = Object.keys(parts).sort().join(',');
  const interval = Number(parts.INTERVAL ?? '1');
  const days = (parts.BYDAY ?? '').split(',').filter(Boolean) as Weekday[];
  if (parts.FREQ === 'DAILY' && /^FREQ(,INTERVAL)?$/.test(keys)) return { kind: 'daily', interval };
  if (parts.FREQ === 'WEEKLY' && keys === 'BYDAY,FREQ' && days.join(',') === 'MO,TU,WE,TH,FR') return { kind: 'weekdays' };
  if (parts.FREQ === 'WEEKLY' && /^(BYDAY,)?FREQ(,INTERVAL)?$/.test(keys) && days.every(day => WEEKDAYS.includes(day))) return { kind: 'weekly', interval, days };
  if (parts.FREQ === 'MONTHLY' && /^FREQ(,INTERVAL)?$/.test(keys)) return { kind: 'monthly', interval };
  if (parts.FREQ === 'YEARLY' && keys === 'FREQ') return { kind: 'yearly' };
  return { kind: 'custom', rrule };
}

export function ruleParts(rrule: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const piece of rrule.replace(/^RRULE:/i, '').split(';')) {
    const [key, value = ''] = piece.split('=', 2);
    if (key) out[key.toUpperCase()] = value.toUpperCase();
  }
  return out;
}

/** A short description of a rule: "Every weekday", "Weekly on Mon, Thu", "Every 2 months". */
export function ruleLabel(rrule: string): string {
  const parts = ruleParts(rrule);
  const interval = Number(parts.INTERVAL ?? '1');
  const unit = ({ DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year', HOURLY: 'hour', MINUTELY: 'minute' } as Record<string, string>)[parts.FREQ ?? ''];
  if (!unit) return 'Repeats';
  const days = (parts.BYDAY ?? '').split(',').filter(day => (WEEKDAYS as readonly string[]).includes(day)) as Weekday[];
  const simple = Object.keys(parts).every(key => ['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL'].includes(key))
    && (parts.BYDAY === undefined || days.length === parts.BYDAY.split(',').length);
  let label: string;
  if (parts.FREQ === 'WEEKLY' && interval === 1 && days.join(',') === 'MO,TU,WE,TH,FR') label = 'Every weekday';
  else if (interval === 1 && unit === 'day') label = 'Every day';
  else if (interval === 1) label = ({ week: 'Weekly', month: 'Monthly', year: 'Yearly', hour: 'Hourly', minute: 'Every minute' } as Record<string, string>)[unit]!;
  else label = `Every ${interval} ${unit}s`;
  if (parts.FREQ === 'WEEKLY' && days.length > 0 && label !== 'Every weekday') label += ` on ${days.map(weekdayShort).join(', ')}`;
  if (!simple) label += ' (custom)';
  if (parts.COUNT) label += `, ${parts.COUNT} times`;
  return label;
}

/** A series' calendar in the spelling `duty.create` takes. */
export interface Schedule { rrule: SeriesRrule; dtstart: MinuteInstant; timezone: Timezone | null }

/** The browser's zone in a spelling the worker accepts, else UTC. */
export function browserZone(): Timezone {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parsed = parseTimezone(zone);
  if (parsed.ok) return parsed.value;
  const utc = parseTimezone('UTC');
  if (!utc.ok) throw new Error('UTC is not a supported timezone.');
  return utc.value;
}

const minute = (date: Date): Result<MinuteInstant, string> => {
  const parsed = parseMinuteInstant(`${date.toISOString().slice(0, 16)}:00Z`);
  return parsed.ok ? ok(parsed.value) : err('That date is out of range.');
};

/** Wall-clock `time` on `day` in `zone`, as an instant; null when that time does not exist there (spring forward). */
export function zonedInstant(day: string, time: string, zone: string): Date | null {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes of "guess, see what the zone shows, correct by the difference" settle on any fixed offset;
  // the check afterwards rejects a time the zone skips.
  let guess = wanted;
  for (let i = 0; i < 2; i++) guess += wanted - wallClockMs(new Date(guess), zone);
  return wallClockMs(new Date(guess), zone) === wanted ? new Date(guess) : null;
}

function wallClockMs(at: Date, zone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(at).map(part => [part.type, part.value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
}

const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The calendar of a series that starts on `day` (`time` when it has one). Without a time it is all-day: no zone and
 * `dtstart` at 12:00Z, the convention `docs/worker/duties.md` documents for all-day series. With a time it repeats at
 * that clock time in `zone`. A time the zone skips that day starts the series on the next day where it exists, as
 * Android does, rather than shifting the whole series by an hour.
 */
export function scheduleFor(rrule: string, day: string, time: string | null, zone: Timezone): Result<Schedule, string> {
  const rule = parseSeriesRrule(rrule);
  if (!rule.ok) return err('That repeat rule is not one Alongside supports.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return err('Choose a start date.');
  if (time === null) {
    const dtstart = parseMinuteInstant(`${day}T12:00:00Z`);
    if (!dtstart.ok) return err('Choose a valid start date.');
    return ok({ rrule: rule.value.parts.source, dtstart: dtstart.value, timezone: null });
  }
  if (!/^\d{2}:\d{2}$/.test(time)) return err('Choose a time, or leave it empty for all day.');
  let start = day;
  for (let i = 0; i < 3; i++) {
    const at = zonedInstant(start, time, zone);
    if (at) {
      const dtstart = minute(at);
      if (!dtstart.ok) return err(dtstart.error);
      return ok({ rrule: rule.value.parts.source, dtstart: dtstart.value, timezone: zone });
    }
    start = addDays(start, 1);
  }
  return err('That time does not exist in your timezone around that date.');
}

/** The first occurrence at or after the start, as the worker computes it for `duty.create`; null if there is none. */
export function firstOccurrence(schedule: Schedule): MinuteInstant | null {
  const rule = parseSeriesRrule(schedule.rrule);
  if (!rule.ok) return null;
  try {
    const next = nextOccurrenceAfter(rule.value.parts, schedule.dtstart, schedule.timezone, null);
    if (next === null) return null;
    const parsed = parseMinuteInstant(next);
    return parsed.ok ? parsed.value : null;
  } catch { return null; }
}

/** The first occurrence at or after `notBefore`; null when none is left, or the rule can't be searched. */
export function occurrenceFrom(schedule: Schedule, notBefore: string): MinuteInstant | null {
  const rule = parseSeriesRrule(schedule.rrule);
  const after = minute(new Date(Date.parse(notBefore) - 60_000));
  if (!rule.ok || !after.ok) return null;
  try {
    const next = nextOccurrenceAfter(rule.value.parts, schedule.dtstart, schedule.timezone, after.value);
    const parsed = parseMinuteInstant(next);
    return parsed.ok ? parsed.value : null;
  } catch { return null; }
}

/** The occurrence after `at`. */
export const occurrenceAfter = (schedule: Schedule, at: string): MinuteInstant | null =>
  occurrenceFrom(schedule, new Date(Date.parse(at) + 60_000).toISOString());

/** The first occurrence on or after a calendar day that is still to come, by the dates `occurrenceLabel` shows. */
export function occurrenceOnOrAfter(schedule: Schedule, day: string, now: Date = new Date()): MinuteInstant | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  // Midnight is one of the times some zones skip when their clocks change.
  const local = (zonedInstant(day, '00:00', browserZone()) ?? zonedInstant(day, '01:00', browserZone()))?.getTime() ?? NaN;
  const utc = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(local) || Number.isNaN(utc)) return null;
  // One series can have both kinds: hourly ones with no time zone are all-day at noon UTC, and timed otherwise.
  const startFor = (at: string) => (isAllDay({ timezone: schedule.timezone, dtstart: at }) ? utc : local);
  let next = occurrenceFrom(schedule, new Date(Math.max(Math.min(utc, local), now.getTime() + 60_000)).toISOString());
  while (next !== null && Date.parse(next) < startFor(next)) next = occurrenceAfter(schedule, next);
  return next;
}

/** The next few occurrences, for the preview under the schedule picker. */
export function upcoming(schedule: Schedule, count: number, after: IsoDateTime | null = null): IsoDateTime[] {
  const rule = parseSeriesRrule(schedule.rrule);
  if (!rule.ok) return [];
  const out: IsoDateTime[] = [];
  try {
    let next = nextOccurrenceAfter(rule.value.parts, schedule.dtstart, schedule.timezone, after);
    while (next !== null && out.length < count) {
      out.push(next);
      next = nextOccurrenceAfter(rule.value.parts, schedule.dtstart, schedule.timezone, next);
    }
  } catch { /* an unbounded search is reported as no preview */ }
  return out;
}

/** An all-day series has no zone and is anchored at 12:00Z; its occurrences name UTC dates. */
export const isAllDay = (duty: { timezone: string | null; dtstart: string }): boolean => duty.timezone === null && duty.dtstart.slice(11, 16) === '12:00';

/** "Today", "Tomorrow", "Thu 5 Dec", optionally "at 9:00 AM", for an occurrence instant. */
export function occurrenceLabel(at: string, allDay: boolean, now: Date = new Date()): string {
  const when = new Date(at);
  const dayOf = (date: Date) => (allDay ? date.toISOString().slice(0, 10) : localDay(date));
  const day = dayOf(when);
  const today = localDay(now);
  const name = day === today ? 'Today'
    : day === addDays(today, 1) ? 'Tomorrow'
      : new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return allDay ? name : `${name} at ${when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
export const todayLocal = (): string => localDay(new Date());

/** When a series next happens, as the list says it; null once ended or exhausted. */
export function nextLabel(duty: Duty, now: Date = new Date()): string | null {
  if (duty.status === 'ended' || duty.next_occurrence_at === null) return null;
  return occurrenceLabel(duty.next_occurrence_at, isAllDay(duty), now);
}

/** The list order: live series soonest first, paused ones after; ended ones only on request, newest first. */
export function liveRoutines(duties: readonly Duty[]): Duty[] {
  const at = (d: Duty) => (d.next_occurrence_at ? Date.parse(d.next_occurrence_at) : Number.MAX_SAFE_INTEGER);
  return duties.filter(d => d.status !== 'ended').sort((a, b) => Number(a.status === 'paused') - Number(b.status === 'paused') || at(a) - at(b) || a.title.localeCompare(b.title));
}
export function endedRoutines(duties: readonly Duty[]): Duty[] {
  return duties.filter(d => d.status === 'ended').sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
