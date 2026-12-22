import { useState, type DragEvent } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { dueChip, formatDay, stepProgress, todayKey, type BoardItem } from '../../domain/board';
import { ruleLabel } from '../../domain/routines';
import { currentStep } from '../../utils/steps';
import { datePointDay, datePointLabel, projectColor } from '../../utils/design';
import { StepCheck } from '../task/StepList';
import { PlanningChips } from '../common/PlanningChips';
import { TaskCheck } from './TaskCheck';
import type { TaskActions } from './types';

interface Props {
  item: BoardItem;
  nowIso: string;
  actions: TaskActions;
  cursor: boolean;
  /** A line (outline) or a small card (columns, timeline lists). Same content, different wrapping. */
  variant?: 'line' | 'card';
  /** Cards can be dragged to another column to change their date. */
  draggable?: boolean;
}

export const DRAG_TYPE = 'application/x-alongside-task';

/** One task, as dense as it gets: check, title, then chips for what matters. Steps fold open underneath. */
export function TaskRow({ item, nowIso, actions, cursor, variant = 'line', draggable = false }: Props) {
  const { state } = useAppState();
  const [expanded, setExpanded] = useState(false);
  const { task, steps } = item;
  const done = task.status === 'done';
  const progress = stepProgress(steps);
  const current = currentStep(steps);
  const project = task.project_id ? state.projects.find(p => p.id === task.project_id) : undefined;
  const duty = task.duty_id ? state.duties.find(d => d.id === task.duty_id) : undefined;
  const due = dueChip(task, nowIso);
  const deadlineDay = task.deadline ? datePointDay(task.deadline) : null;

  function onDragStart(event: DragEvent) {
    event.dataTransfer.setData(DRAG_TYPE, task.id);
    event.dataTransfer.effectAllowed = 'move';
  }

  return (
    <div
      className={`task-row ${variant}${cursor ? ' cursor' : ''}${done ? ' finished' : ''}${item.blocked ? ' blocked' : ''}`}
      data-task-id={task.id}
      draggable={draggable}
      onDragStart={draggable ? onDragStart : undefined}
      onClick={() => actions.open(task.id)}
    >
      {steps.length > 0 ? (
        <button
          className={`row-caret${expanded ? ' open' : ''}`}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Hide' : 'Show'} steps of ${task.title}`}
          onClick={event => { event.stopPropagation(); setExpanded(open => !open); }}
        />
      ) : <span className="row-caret" aria-hidden="true" />}
      <TaskCheck item={item} onToggle={actions.toggle} />
      <button className="row-title">{task.title}</button>
      <span className="row-meta">
        {item.parent && <span className="chip chip-parent" title={`Step of ${item.parent.title}`}>{item.parent.title}</span>}
        {item.focused && <span className="chip chip-focus">In focus</span>}
        {item.blocked && !done && <span className="chip chip-blocked">Blocked</span>}
        {progress.total > 0 && (
          <span className="chip chip-steps" title={`${progress.done} of ${progress.total} steps done`}>
            <span className="steps-bar" aria-hidden="true"><span style={{ width: `${(progress.done / progress.total) * 100}%` }} /></span>
            {progress.done}/{progress.total}
          </span>
        )}
        {task.duty_id && <span className="chip chip-routine">{duty ? ruleLabel(duty.rrule) : 'Routine'}</span>}
        {due && <span className={`chip ${due.late && !done ? 'chip-late' : 'chip-due'}`}>{due.text}</span>}
        {deadlineDay && (
          <span className={`chip${!done && deadlineDay < todayKey(nowIso) ? ' chip-late' : ''}`} title={`Deadline ${datePointLabel(task.deadline!)}`}>
            Deadline {formatDay(deadlineDay, 'monthDate')}
          </span>
        )}
        <PlanningChips row={task} />
        {project && (
          <span className="chip chip-project">
            <span className="dot" style={{ background: projectColor(project.id) }} />
            {project.title}
          </span>
        )}
      </span>
      {expanded && (
        <ul className="row-steps">
          {steps.map((step, index) => (
            <li key={step.id} className={step.status === 'done' ? 'finished' : ''}>
              <StepCheck step={step} index={index} current={step.id === current?.id} onComplete={actions.completeStep} />
              <button className="row-title" onClick={event => { event.stopPropagation(); actions.open(step.id); }}>{step.title}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
