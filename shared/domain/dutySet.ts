import type { LocalDate, MinuteInstant, Timezone } from '../parse';
import { DUTY_DAYS_MAX, parseDutyStepsText, type DutyStep } from '../dutyTemplate';
import { addCalendarDays, localParts, zonedDateStart } from '../temporal';
import type { Duty, Task } from '../types';

type SetFields = Pick<Duty, 'steps' | 'lead_days' | 'timezone'>;

/** A zoneless occurrence at noon UTC is a day, not a time. */
export const allDay = (timezone: string | null, occurrenceAt: string): boolean => timezone === null && occurrenceAt.endsWith('T12:00:00Z');

/** The steps a routine makes. The row schema has already checked the text, so a bad one reads as none. */
export function stepsOf(duty: Pick<Duty, 'steps'>): DutyStep[] {
  const parsed = parseDutyStepsText(duty.steps);
  return parsed.ok ? parsed.value : [];
}

/** Days before its occurrence that a routine's task appears: what was asked for, or enough for its earliest step. */
export const noticeDays = (duty: Pick<Duty, 'steps' | 'lead_days'>): number =>
  Math.max(duty.lead_days, ...stepsOf(duty).map(step => -(step.dayOffset ?? 0)), 0);

/** The day an occurrence falls on where the routine lives. Without a zone that is its UTC date. */
export const occurrenceDate = (timezone: Timezone | null, occurrenceAt: string): LocalDate =>
  (timezone === null ? occurrenceAt.slice(0, 10) : localParts(Date.parse(occurrenceAt), timezone).date) as LocalDate;

const DAY_MS = 86_400_000;
const minute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}:00Z` as MinuteInstant;

/**
 * When the task of an occurrence is made: on time without notice, else as the first day of the notice begins. An all-day
 * routine has no zone of its own, so its days begin in `home`, the workspace's zone.
 */
export function appearsAt(duty: SetFields, occurrenceAt: string, home: Timezone | null): MinuteInstant {
  const days = noticeDays(duty);
  const elapsed = minute(Date.parse(occurrenceAt) - days * DAY_MS);
  const zone = duty.timezone as Timezone | null ?? (allDay(duty.timezone, occurrenceAt) ? home : null);
  if (days === 0 || zone === null) return elapsed;
  const first = addCalendarDays(occurrenceDate(duty.timezone as Timezone | null, occurrenceAt), -days);
  const start = first.ok ? zonedDateStart(first.value, zone) : first;
  return start.ok ? start.value : elapsed;
}

/** An all-day date `days` from the occurrence's own, as tasks store one. */
function dayFrom(duty: Pick<Duty, 'timezone'>, occurrenceAt: string, days: number): MinuteInstant {
  const date = addCalendarDays(occurrenceDate(duty.timezone as Timezone | null, occurrenceAt), days);
  return date.ok ? `${date.value}T12:00:00Z` as MinuteInstant : minute(Date.parse(occurrenceAt) + days * DAY_MS);
}

/** The due date of a step, or null for one without a day. */
export const stepDue = (duty: Pick<Duty, 'timezone'>, occurrenceAt: string, step: DutyStep): MinuteInstant | null =>
  step.dayOffset === null ? null : dayFrom(duty, occurrenceAt, step.dayOffset);

/** The due date of the task itself: the occurrence, or its last step's day if that is later, so it isn't late while steps are still ahead. */
export function setDue(duty: Pick<Duty, 'steps' | 'timezone'>, occurrenceAt: MinuteInstant): { due_date: MinuteInstant; due_all_day: boolean } {
  const last = Math.max(0, ...stepsOf(duty).map(step => step.dayOffset ?? 0));
  return last === 0 ? { due_date: occurrenceAt, due_all_day: allDay(duty.timezone, occurrenceAt) }
    : { due_date: dayFrom(duty, occurrenceAt, last), due_all_day: true };
}

/** A rule that repeats within a day has no days ahead to appear in. */
export const repeatsWithinDay = (freq: string | undefined): boolean => freq === 'HOURLY' || freq === 'MINUTELY';

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * Whether a task's own steps are still to come: "do it early" shows the task at once, and the server makes the steps with
 * it. Until then the routine's cursor, which only the server moves, is before the task.
 */
export const awaitsSteps = (task: Pick<Task, 'occurrence_at'>, duty: Pick<Duty, 'steps' | 'last_spawned_at'> | undefined): boolean =>
  duty !== undefined && task.occurrence_at !== null && duty.steps !== '[]' && (duty.last_spawned_at === null || duty.last_spawned_at < task.occurrence_at);

/** The day a due date falls on: an all-day one is its own date, a timed one is read in `zone`. */
export const dueDay = (task: { due_date: string; due_all_day: boolean | null }, zone: Timezone): LocalDate =>
  (task.due_all_day === false ? localParts(Date.parse(task.due_date), zone).date : task.due_date.slice(0, 10)) as LocalDate;

type StepTask = Pick<Task, 'title' | 'notes' | 'estimate_minutes' | 'due_date' | 'due_all_day'>;

/**
 * A task's steps as a routine keeps them, each counted from `day`, the day of the occurrence they belong to. One too
 * far from it for a routine, or with nothing to count from, gets no date.
 */
export const stepsFromTasks = (tasks: readonly StepTask[], day: string | null, zone: Timezone): DutyStep[] => tasks.map(task => {
  const offset = day === null || task.due_date === null ? null : daysBetween(day, dueDay({ due_date: task.due_date, due_all_day: task.due_all_day }, zone));
  return {
    title: task.title, notes: task.notes, estimateMinutes: task.estimate_minutes,
    dayOffset: offset !== null && Math.abs(offset) <= DUTY_DAYS_MAX ? offset : null,
  };
});
