import { useEffect, useRef } from 'react';
import { TaskDetail } from '../task/TaskDetail';
import type { TaskActions } from './types';
import type { Task } from '../../types';

interface Props {
  task: Task | undefined;
  docked: boolean;
  actions: TaskActions;
  onClose: () => void;
}

/** Where task details go: a pane that is always beside the outline on wide screens, otherwise a sheet over the list. */
export function Details({ task, docked, actions, onClose }: Props) {
  const sheetRef = useRef<HTMLElement>(null);
  const taskId = task?.id;
  useEffect(() => {
    if (!docked && taskId) sheetRef.current?.focus();
  }, [docked, taskId]);

  if (docked) {
    return (
      <aside className="details docked" aria-label="Task details">
        {task ? <TaskDetail key={task.id} task={task} actions={actions} /> : <p className="details-empty">Select a task to see its details.</p>}
      </aside>
    );
  }
  if (!task) return null;
  // Not aria-modal: that would switch off the task keys (x, f, d, e), which act on the task shown here.
  return (
    <>
      <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="details sheet" role="dialog" aria-label="Task details" tabIndex={-1} ref={sheetRef}>
        <TaskDetail key={task.id} task={task} actions={actions} onClose={onClose} />
      </aside>
    </>
  );
}
