import { dueDay, occurrenceDate, stepsFromTasks } from '@shared/domain/dutySet';
import { dutyStepsText, type DutyStep } from '@shared/dutyTemplate';
import { localTimeOf } from '../utils/design';
import type { Duty, Task } from '../types';
import { browserZone, todayLocal } from './routines';

/** A new routine as it starts out when it is made from a task: the task, its steps, and when it happened. */
export interface RoutineDraft {
  task: Task;
  steps: DutyStep[];
  /** The task's own day, or today for one without a date. The routine starts after it. */
  day: string;
  /** Empty for all day. */
  time: string;
}

export function draftFrom(task: Task, steps: readonly Task[]): RoutineDraft {
  const zone = browserZone();
  const day = task.due_date === null ? null : dueDay({ due_date: task.due_date, due_all_day: task.due_all_day }, zone);
  return {
    task, steps: stepsFromTasks(steps, day, zone), day: day ?? todayLocal(),
    time: task.due_date !== null && task.due_all_day === false ? localTimeOf(task.due_date) : '',
  };
}

/** The day of the last occurrence a routine has made or passed, when that is today or later. */
export function madeThrough(routine: Duty, tasks: readonly Task[]): string | null {
  const last = [routine.last_spawned_at, ...tasks.filter(t => t.duty_id === routine.id).map(t => t.occurrence_at)].reduce((a, b) => (a !== null && (b === null || a > b) ? a : b), null);
  const day = last === null ? null : occurrenceDate(routine.timezone, last);
  return day !== null && day >= todayLocal() ? day : null;
}

/**
 * The steps of a task its routine made, as the routine would keep them. Null when it has none, or they are the routine's
 * already, or the server has yet to make the task: its own steps are not here until then, and would be lost.
 */
export function stepsForRoutine(task: Task, steps: readonly Task[], routine: Duty): DutyStep[] | null {
  if (steps.length === 0 || task.occurrence_at === null || routine.status === 'ended') return null;
  if (routine.last_spawned_at === null || routine.last_spawned_at < task.occurrence_at) return null;
  const listed = stepsFromTasks(steps, occurrenceDate(routine.timezone, task.occurrence_at), routine.timezone ?? browserZone());
  return dutyStepsText(listed) === routine.steps ? null : listed;
}
