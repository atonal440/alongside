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

/** The steps of a task its routine made, as the routine would keep them. Null when it has none, or they are the routine's already. */
export function stepsForRoutine(task: Task, steps: readonly Task[], routine: Duty): DutyStep[] | null {
  if (steps.length === 0 || task.occurrence_at === null || routine.status === 'ended') return null;
  const listed = stepsFromTasks(steps, occurrenceDate(routine.timezone, task.occurrence_at), routine.timezone ?? browserZone());
  return dutyStepsText(listed) === routine.steps ? null : listed;
}
