import { useMemo, type ReactNode } from 'react';
import { archivedBy } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { useNavigate } from '../../hooks/useNavigate';
import { Markdown } from '../common/Markdown';
import { dueDateLabel, formatDue, isFocused, localDateOf, projectColor } from '../../utils/design';
import { UseSteps } from './UseSteps';
import { draftFrom, stepsForRoutine } from '../../domain/routineSteps';
import { SkipOccurrence } from './SkipOccurrence';
import { ruleLabel } from '../../domain/routines';
import { formatEstimate, PRIORITY_LABELS, tagsOn } from '../../domain/planning';
import { pathTitle } from '../../domain/projects';
import { remindersOf } from '../../domain/reminders';
import { ReminderList } from './ReminderList';
import { StepList } from './StepList';
import { currentStep, stepsOf } from '../../utils/steps';
import type { TaskActions } from '../tasks/types';
import type { Task } from '../../types';

interface Props {
  task: Task;
  actions: TaskActions;
  /** Shown when the details are a sheet over the list. The docked pane has nothing to close. */
  onClose?: () => void;
}

/** Everything about one task, at pane width: where it sits, its notes, steps and links, and what can be done to it. */
export function TaskDetail({ task, actions, onClose }: Props) {
  const { state, dispatch } = useAppState();
  const { goTo } = useNavigate();
  const nowIso = useNow();

  const hiddenBy = useMemo(() => archivedBy(state.projects), [state.projects]);
  /** Which archived project hides a task, for one that others still wait on. */
  const hiddenNote = (t: Task) => {
    const archived = t.status === 'pending' ? state.projects.find(p => p.id === hiddenBy.get(t.project_id ?? '')) : undefined;
    return archived ? `in archived ${archived.title}` : null;
  };

  const { blockedBy, blocking, related, steps, parent } = useMemo(() => {
    const byId = new Map(state.tasks.map(t => [t.id, t]));
    const waitingOn: Task[] = [];
    const unlocks: Task[] = [];
    const rel: Task[] = [];
    for (const link of state.links) {
      if (link.link_type === 'blocks') {
        if (link.to_task_id === task.id) { const t = byId.get(link.from_task_id); if (t) waitingOn.push(t); }
        else if (link.from_task_id === task.id) { const t = byId.get(link.to_task_id); if (t) unlocks.push(t); }
      } else if (link.link_type === 'related') {
        const otherId = link.from_task_id === task.id ? link.to_task_id : link.to_task_id === task.id ? link.from_task_id : null;
        const other = otherId ? byId.get(otherId) : undefined;
        if (other) rel.push(other);
      }
    }
    return {
      blockedBy: waitingOn,
      blocking: unlocks,
      related: rel,
      steps: stepsOf(task, state.tasks),
      parent: task.parent_id ? byId.get(task.parent_id) : undefined,
    };
  }, [state.tasks, state.links, task]);

  const reminders = useMemo(
    () => remindersOf(task, state.reminders, state.tasks, state.planningZone),
    [task, state.reminders, state.tasks, state.planningZone],
  );

  const routine = task.duty_id ? state.duties.find(d => d.id === task.duty_id) : undefined;
  const step = currentStep(steps);
  const project = task.project_id ? state.projects.find(p => p.id === task.project_id) : undefined;
  const focused = isFocused(task, nowIso);
  const open = task.status === 'pending';
  // Nothing new goes into an archived project.
  const canEditSteps = open && !hiddenBy.has(task.project_id ?? '');

  const repeatable = canEditSteps && task.duty_id === null && task.parent_id === null && task.recurrence === null;
  const newSteps = canEditSteps && routine ? stepsForRoutine(task, steps, routine) : null;

  function repeat() {
    dispatch({ type: 'DRAFT_ROUTINE', draft: draftFrom(task, steps) });
    goTo('routines');
  }

  function openRoutine() {
    dispatch({ type: 'SET_ROUTINE', id: task.duty_id });
    goTo('routines');
  }

  let statusLabel = '';
  if (task.status === 'done') statusLabel = 'Done';
  else if (focused) statusLabel = 'Focused';
  else if (task.defer_kind === 'someday') statusLabel = 'Someday';
  else if (task.defer_kind === 'until' && task.defer_until && task.defer_until > nowIso) {
    statusLabel = `Deferred until ${localDateOf(task.defer_until)}`;
  } else {
    const dueLabel = formatDue(task, nowIso);
    if (dueLabel.startsWith('Overdue')) statusLabel = `Overdue · ${dueLabel.slice('Overdue '.length)}`;
  }

  return (
    <section className="task-detail" aria-label={`Details of ${task.title}`}>
      <div className="detail-scroll">
        <div className="detail-heading">
          <div className="detail-meta">
            <span className="dot" style={{ background: projectColor(task.project_id) }} />
            {project ? <button className="detail-project" onClick={() => goTo('tasks', project.id)}>{pathTitle(state.projects, project.id)}</button> : 'No project'}
            {statusLabel && <span>- {statusLabel}</span>}
            {task.due_date && !statusLabel.startsWith('Overdue') && <span>- Due {dueDateLabel(task)}</span>}
            {task.priority !== 'none' && <span>- {PRIORITY_LABELS[task.priority]} priority</span>}
            {task.estimate_minutes !== null && <span>- Takes {formatEstimate(task.estimate_minutes)}</span>}
            {tagsOn(task, state.tags).map(tag => <span key={tag.id} className="chip chip-tag">@{tag.title}</span>)}
            {task.duty_id && (
              <button className="routine-chip routine-link" onClick={openRoutine} title="Open the routine that made this task">
                {routine ? `Routine · ${ruleLabel(routine.rrule)}` : 'Routine'}
              </button>
            )}
            {onClose && <button className="sheet-close" onClick={onClose} aria-label="Close details">Close</button>}
          </div>
          <h1 className="detail-title">{task.title}</h1>
        </div>

        {parent && (
          <TaskLinks label="Part of" tasks={[parent]} onOpen={actions.open}>
            {canEditSteps && <button className="btn-skip detach-step" onClick={() => actions.detachStep(task.id)}>Make it its own task</button>}
          </TaskLinks>
        )}
        {blockedBy.length > 0 && <TaskLinks label="Waiting on" tasks={blockedBy} note={hiddenNote} onOpen={actions.open} />}

        <div className="notes-card">
          {task.kickoff_note ? (
            <div className="notes-kickoff">{task.kickoff_note}</div>
          ) : (
            <button className="notes-placeholder" onClick={() => actions.edit(task.id)}>+ Add a starting point...</button>
          )}
          <div className="notes-rule" />
          {task.notes ? <Markdown src={task.notes} /> : <div className="notes-empty">No notes yet.</div>}
          {task.session_log && (
            <>
              <div className="notes-rule" />
              <div className="detail-section-label">Carry-forward note</div>
              <Markdown src={task.session_log} />
            </>
          )}
        </div>

        <StepList steps={steps} onComplete={actions.completeStep} onOpen={actions.open}
          edit={canEditSteps ? { add: title => actions.addStep(task.id, title), move: actions.moveStep } : undefined} />

        {routine && newSteps && <UseSteps key={task.id} routine={routine} steps={newSteps} />}

        <ReminderList items={reminders} nowIso={nowIso} onAdd={open ? () => actions.remind(task.id) : undefined} onEdit={id => actions.remind(task.id, id)} onDismiss={actions.dismissReminder} onResume={actions.resumeReminder} />

        {blocking.length > 0 && <TaskLinks label="Unlocks" tasks={blocking} onOpen={actions.open} />}
        {related.length > 0 && <TaskLinks label="Related" tasks={related} onOpen={actions.open} />}
      </div>

      <div className="detail-action-bar">
        {step && <button className="btn-act" onClick={() => actions.completeStep(step.id)}>Step {steps.indexOf(step) + 1} done</button>}
        {open && !step && <button className="btn-act" onClick={() => actions.toggle(task)}>Mark done</button>}
        {!open && <button className="btn-act" onClick={() => actions.toggle(task)}>Reopen</button>}
        {open && <button className="btn-skip" onClick={() => actions.toggleFocus(task)}>{focused ? 'Unfocus' : 'Focus'}</button>}
        {open && <button className="btn-skip" onClick={() => actions.defer(task.id)}>Defer</button>}
        <button className="btn-skip" onClick={() => actions.edit(task.id)}>Edit</button>
        {repeatable && <button className="btn-skip" onClick={repeat}>Make this repeat</button>}
        {open && task.duty_id && <SkipOccurrence task={task} />}
      </div>
    </section>
  );
}

interface TaskLinksProps {
  label: string;
  tasks: Task[];
  onOpen: (id: string) => void;
  /** Something to know about a task, beside its title. */
  note?: (task: Task) => string | null;
  children?: ReactNode;
}

function TaskLinks({ label, tasks, onOpen, note, children }: TaskLinksProps) {
  return (
    <div className="dependency-section">
      <div className="dep-section-label">{label}</div>
      {tasks.map(t => (
        <button key={t.id} className="dependency-card" onClick={() => onOpen(t.id)}>
          <span>{t.title}{note?.(t) && <small> ({note(t)})</small>}</span>
          <span>-&gt;</span>
        </button>
      ))}
      {children}
    </div>
  );
}
