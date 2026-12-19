import { useMemo } from 'react';
import type { TaskId } from '@shared/parse';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { completeTaskAction, focusTaskAction } from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import { useShortcuts } from '../../hooks/useShortcuts';
import { Markdown } from '../common/Markdown';
import { dueDateLabel, formatDue, localDateOf, projectColor } from '../../utils/design';
import { ruleLabel } from '../../domain/routines';
import { StepList } from '../task/StepList';
import { currentStep } from '../../utils/steps';
import type { Task } from '../../types';

export function DetailView() {
  const { state } = useAppState();
  const task = state.tasks.find(t => t.id === state.detailTaskId);
  return task ? <DetailBody task={task} /> : null;
}

function DetailBody({ task }: { task: Task }) {
  const { state, dispatch } = useAppState();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const nowIso = useNow();

  const { taskMap, projectMap, blockedBy, blocking, related, subtasks } = useMemo(() => {
    const tMap = new Map(state.tasks.map(t => [t.id, t]));
    const pMap = new Map(state.projects.map(p => [p.id, p]));
    const bBy: Task[] = [];
    const blking: Task[] = [];
    const rel: Task[] = [];
    for (const l of state.links) {
      if (l.link_type === 'blocks') {
        if (l.to_task_id === task.id) { const t = tMap.get(l.from_task_id); if (t) bBy.push(t); }
        else if (l.from_task_id === task.id) { const t = tMap.get(l.to_task_id); if (t) blking.push(t); }
      } else if (l.link_type === 'related') {
        const otherId = l.from_task_id === task.id ? l.to_task_id : l.to_task_id === task.id ? l.from_task_id : null;
        if (otherId) { const t = tMap.get(otherId); if (t) rel.push(t); }
      }
    }
    const subs = state.tasks
      .filter(t => t.parent_id === task.id)
      .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    return { taskMap: tMap, projectMap: pMap, blockedBy: bBy, blocking: blking, related: rel, subtasks: subs };
  }, [state.tasks, state.projects, state.links, task.id]);

  const routine = task.duty_id ? state.duties.find(d => d.id === task.duty_id) : undefined;
  function openRoutine() {
    dispatch({ type: 'SET_ROUTINE', id: task.duty_id });
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view: 'routines' });
    pushNav({ view: 'routines', detailId: null, editId: null });
  }

  const parent = task.parent_id ? taskMap.get(task.parent_id) : undefined;
  const step = currentStep(subtasks);
  const projectLabel = (task.project_id ? projectMap.get(task.project_id)?.title : undefined) || 'No project';
  const focused = !!task.focused_until && task.focused_until > nowIso;

  let statusLabel = '';
  if (focused) statusLabel = 'Focused';
  else if (task.defer_kind === 'someday') statusLabel = 'Someday';
  else if (task.defer_kind === 'until' && task.defer_until && task.defer_until > nowIso) {
    statusLabel = `Deferred until ${localDateOf(task.defer_until)}`;
  } else {
    const dueLabel = formatDue(task, nowIso);
    if (dueLabel.startsWith('Overdue')) statusLabel = `Overdue · ${dueLabel.slice('Overdue '.length)}`;
  }

  async function handleDone() {
    const msg = await completeTaskAction(task.id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
    dispatch({ type: 'SET_DETAIL', id: null });
  }

  async function handleStepDone(id: TaskId) {
    const msg = await completeTaskAction(id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
  }

  async function handleStart() {
    await focusTaskAction(task.id, config, dispatch);
    dispatch({ type: 'SET_DETAIL', id: null });
  }

  function handleEdit() {
    dispatch({ type: 'SET_EDITING', id: task.id });
    pushNav({ view: state.currentView, detailId: task.id, editId: task.id });
  }

  function handleDetailLink(id: string) {
    dispatch({ type: 'SET_DETAIL', id });
    pushNav({ view: state.currentView, detailId: id, editId: null });
  }

  // The same task keys as Today and All tasks, since this view replaces them while a task is open.
  useShortcuts([
    { keys: 'x', run: () => (step ? void handleStepDone(step.id) : task.status === 'pending' ? void handleDone() : undefined) },
    { keys: 'f', run: () => { if (!focused && task.status === 'pending') void handleStart(); } },
    { keys: 'e', run: handleEdit },
  ]);

  return (
    <section className="detail-panel detail-standalone">
      <div className="detail-breadcrumb">
        <button className="breadcrumb-button" onClick={() => history.back()}>Back</button>
        <span className="breadcrumb-sep">&gt;</span>
        <span className="breadcrumb-item current">{task.title}</span>
      </div>

      <div className="detail-scroll">
        {parent && (
          <DependencySection label="Part of" tasks={[parent]} onDetailLink={handleDetailLink} />
        )}

        {blockedBy.length > 0 && (
          <DependencySection label="Waiting on" tasks={blockedBy} onDetailLink={handleDetailLink} />
        )}

        <div className="detail-heading">
          <div className="detail-meta">
            <span className="list-item-dot" style={{ background: projectColor(task.project_id) }} />
            {projectLabel}
            {statusLabel && <span>- {statusLabel}</span>}
            {task.due_date && !statusLabel.startsWith('Overdue') && <span>- Due {dueDateLabel(task)}</span>}
            {task.duty_id && (
              <button className="routine-chip routine-link" onClick={openRoutine} title="Open the routine that made this task">
                {routine ? `Routine · ${ruleLabel(routine.rrule)}` : 'Routine'}
              </button>
            )}
          </div>
          <h1 className="detail-title">{task.title}</h1>
        </div>

        <div className="notes-card">
          {task.kickoff_note ? (
            <div className="notes-kickoff">{task.kickoff_note}</div>
          ) : (
            <button className="notes-placeholder" onClick={handleEdit}>+ Add a starting point...</button>
          )}

          <div className="notes-rule" />

          {task.notes ? (
            <Markdown src={task.notes} />
          ) : (
            <div className="notes-empty">No notes yet.</div>
          )}

          {task.session_log && (
            <>
              <div className="notes-rule" />
              <div className="detail-section-label">Carry-forward note</div>
              <Markdown src={task.session_log} />
            </>
          )}
        </div>

        <StepList steps={subtasks} onComplete={handleStepDone} onOpen={handleDetailLink} />

        {blocking.length > 0 && (
          <DependencySection label="Unlocks" tasks={blocking} onDetailLink={handleDetailLink} />
        )}

        {related.length > 0 && (
          <DependencySection label="Related" tasks={related} onDetailLink={handleDetailLink} />
        )}
      </div>

      <div className="detail-action-bar">
        {step && <button className="btn-act" onClick={() => handleStepDone(step.id)}>Step {subtasks.indexOf(step) + 1} done</button>}
        {!focused && task.status === 'pending' && (
          <>
            <button className={step ? 'btn-skip' : 'btn-act'} onClick={handleStart}>Focus</button>
            {!step && <button className="btn-skip" onClick={handleDone}>Mark done</button>}
          </>
        )}
        {focused && !step && <button className="btn-act" onClick={handleDone}>Mark done</button>}
        <button className="btn-skip" onClick={handleEdit}>Edit notes</button>
      </div>
    </section>
  );
}

function DependencySection({ label, tasks, onDetailLink }: {
  label: string;
  tasks: Task[];
  onDetailLink: (id: string) => void;
}) {
  return (
    <div className="dependency-section">
      <div className="dep-section-label">{label}</div>
      {tasks.map(t => (
        <button key={t.id} className="dependency-card" onClick={() => onDetailLink(t.id)}>
          <span>{t.title}</span>
          <span>-&gt;</span>
        </button>
      ))}
    </div>
  );
}
