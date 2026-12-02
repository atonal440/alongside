import type { Task } from '../types';

/** A task's direct subtasks, in the order the user placed them. */
export function stepsOf(task: Pick<Task, 'id'>, tasks: readonly Task[]): Task[] {
  return tasks
    .filter(t => t.parent_id === task.id)
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

/** The step that owns the check: the first one not yet done. */
export function currentStep(steps: readonly Task[]): Task | undefined {
  return steps.find(step => step.status !== 'done');
}
