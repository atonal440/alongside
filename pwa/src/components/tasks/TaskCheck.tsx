import type { BoardItem } from '../../domain/board';
import type { TaskActions } from './types';

/** A task's own check. While it has open steps, its current step owns the check instead. */
export function TaskCheck({ item: { task, steps }, onToggle }: { item: BoardItem; onToggle: TaskActions['toggle'] }) {
  const done = task.status === 'done';
  const locked = !done && steps.some(step => step.status !== 'done');
  return (
    <button
      className={`check${done ? ' done' : ''}${locked ? ' step-lock' : ''}`}
      disabled={locked}
      aria-label={done ? `Reopen ${task.title}` : `Mark ${task.title} done`}
      onClick={event => { event.stopPropagation(); onToggle(task); }}
    />
  );
}
