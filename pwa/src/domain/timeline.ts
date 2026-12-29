import { setDue } from '@shared/domain/dutySet';
import type { DutyId, IsoDateTime, MinuteInstant, ReminderId, TaskId, Timezone } from '@shared/parse';
import { occurrencesBetween, parseSeriesRrule } from '@shared/parse/recurrence';
import { archivedBy } from '@shared/readiness';
import { resolveReminder } from '@shared/reminders';
import type { Duty, Reminder, Task, TaskLink } from '../types';
import { localDateOf } from '../utils/design';
import { keptIds, shiftDay, todayKey, WEEK_DAYS, type BoardFilter, type DayKey } from './board';
import { isAllDay, ruleLabel } from './routines';

/** What the timeline shows besides tasks. Both are worked out from rules, with the same code the worker uses. */

/** A reminder at the time it rings. */
export interface ReminderMark {
  id: ReminderId;
  taskId: string;
  title: string;
  at: MinuteInstant;
}

/** Reminders with a time to ring, on tasks the filter keeps. Those on tasks an archived project hides still ring, so they still show. */
export function reminderMarks(reminders: readonly Reminder[], tasks: readonly Task[], links: readonly TaskLink[], zone: Timezone | null, filter: BoardFilter, nowIso: string): ReminderMark[] {
  const kept = keptIds(tasks, links, nowIso, filter);
  const byId = new Map<string, Task>(tasks.map(t => [t.id, t]));
  return reminders.flatMap(reminder => {
    // Reminders from before every one needed a task have nothing to open.
    const task = reminder.task_id === null ? undefined : byId.get(reminder.task_id);
    if (!task || !kept.has(task.id)) return [];
    const resolution = resolveReminder(reminder, tasks, zone);
    return resolution.state === 'scheduled' ? [{ id: reminder.id, taskId: task.id, title: reminder.title ?? task.title, at: resolution.dueAt }] : [];
  });
}

/** A task a routine has not made yet. */
export interface ComingOccurrence {
  key: string;
  dutyId: DutyId;
  title: string;
  /** How the routine repeats, in words. */
  repeats: string;
  at: IsoDateTime;
  allDay: boolean;
  day: DayKey;
}

/** A routine with this many occurrences around the week (five or so a day) is too crowded to list. */
const CROWDED = 50;

/** What active routines, not stopped by an archived project, will make from `today` to the end of the agenda's week. */
export function comingOccurrences(duties: readonly Duty[], filter: BoardFilter, nowIso: string): ComingOccurrence[] {
  const today = todayKey(nowIso);
  const stopped = archivedBy(filter.projects);
  const lastDay = shiftDay(today, WEEK_DAYS);
  // A day wider than the agenda on both sides, to cover every time zone; the day check below trims it.
  const from = `${shiftDay(today, -2)}T00:00:00Z` as IsoDateTime;
  const through = `${shiftDay(lastDay, 2)}T00:00:00Z` as IsoDateTime;
  const found = duties.flatMap(duty => {
    if (duty.status !== 'active' || duty.next_occurrence_at === null) return [];
    if (duty.project_id !== null && stopped.has(duty.project_id)) return [];
    const rule = parseSeriesRrule(duty.rrule);
    if (!rule.ok) return [];
    const { parts } = rule.value;
    const subDaily = parts.freq === 'HOURLY' || parts.freq === 'MINUTELY';
    const after = new Date(Date.parse(duty.next_occurrence_at) - 1).toISOString() as IsoDateTime;
    let instants: IsoDateTime[];
    try {
      // From the next occurrence on: earlier ones already have their task, or were skipped.
      instants = subDaily ? [duty.next_occurrence_at]
        : occurrencesBetween(parts, duty.dtstart, duty.timezone, after > from ? after : from, through, CROWDED);
      if (instants.length === CROWDED) instants = [duty.next_occurrence_at];
    } catch {
      return []; // A rule too sparse to search has nothing this week.
    }
    return instants
      .map(at => {
        // Asked of each occurrence, as the worker does: a rule with hours of its own can make both kinds.
        const allDay = isAllDay({ timezone: duty.timezone, dtstart: at });
        return { key: `${duty.id}@${at}`, dutyId: duty.id, title: duty.title, repeats: ruleLabel(duty.rrule), at, allDay, day: allDay ? at.slice(0, 10) : localDateOf(at) };
      })
      .filter(({ day }) => day >= today && day <= lastDay)
      .map(occurrence => ({ occurrence, task: taskToCome(duty, occurrence) }));
  });
  const kept = keptIds(found.map(({ task }) => task), [], nowIso, filter);
  return found.filter(({ task }) => kept.has(task.id)).map(({ occurrence }) => occurrence);
}

/** The task as the routine will make it, so that the filter treats it like any other. */
const taskToCome = (duty: Duty, { key, at }: ComingOccurrence): Task => ({
  id: key as TaskId, title: duty.title, notes: duty.notes, kickoff_note: duty.kickoff_note, session_log: null,
  status: 'pending', task_type: duty.task_type, project_id: duty.project_id, parent_id: null, position: null, duty_id: duty.id, occurrence_at: at, recurrence: null,
  ...setDue(duty, at as MinuteInstant), deadline: null, available_from: null, defer_kind: 'none', defer_until: null, focused_until: null,
  priority: duty.priority, estimate_minutes: duty.estimate_minutes, tag_ids: duty.tag_ids, created_at: duty.created_at, updated_at: duty.updated_at,
});
