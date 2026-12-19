import { useEffect, useMemo, useState } from 'react';
import type { TaskId } from '@shared/parse';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { suggestQueue } from '../../utils/suggestQueue';
import { EmptyState } from '../common/EmptyState';
import { TaskCard } from '../task/TaskCard';
import { DeferMenu } from '../task/DeferMenu';
import type { DeferInput } from '../../domain/taskMutations';
import { captureTask } from '../../quickadd/capture';
import { completeTaskAction, deferTaskAction, focusTaskAction, unfocusTaskAction, reopenTaskAction } from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import { useShortcuts } from '../../hooks/useShortcuts';
import { StepList } from '../task/StepList';
import { currentStep, stepsOf } from '../../utils/steps';
import { deriveTaskFlow, type TaskFlowActionId } from '../../utils/taskFlow';
import { localDateOf } from '../../utils/design';
import type { Project, Task, TaskLink } from '../../types';

export function SuggestView() {
  const { state, dispatch } = useAppState();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [deferOpenForTaskId, setDeferOpenForTaskId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const nowIso = useNow();

  const { queue, dueTodayCount, doneToday } = useMemo(() => {
    const todayLocal = localDateOf(nowIso);
    const q = suggestQueue(state.tasks, state.links, nowIso);
    let due = 0;
    let done = 0;
    for (const t of state.tasks) {
      if (t.status === 'done') {
        if (localDateOf(t.updated_at) === todayLocal) done += 1;
      } else if (t.due_date && localDateOf(t.due_date) === todayLocal) {
        due += 1;
      }
    }
    return { queue: q, dueTodayCount: due, doneToday: done };
  }, [state.tasks, state.links, nowIso]);

  const selectedTask = selectedTaskId ? queue.find(t => t.id === selectedTaskId) : null;
  const task = selectedTask ?? queue[0];
  const flow = useMemo(() => task ? deriveTaskFlow(task, {
    projects: state.projects,
    links: state.links,
    tasks: state.tasks,
    surface: 'focus',
    selected: true,
  }) : null, [task, state.projects, state.links, state.tasks]);
  const focused = flow?.mode === 'focused';

  const steps = useMemo(() => task ? stepsOf(task, state.tasks) : [], [task, state.tasks]);
  const step = currentStep(steps);
  const stepAction = step ? { label: `Step ${steps.indexOf(step) + 1} done`, onClick: () => { void handleDone(step.id); } } : undefined;

  useEffect(() => {
    if (selectedTaskId && !queue.some(t => t.id === selectedTaskId)) {
      setSelectedTaskId(null);
    }
  }, [queue, selectedTaskId]);

  function submitAdd(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    if (captureTask(text, config, dispatch).accepted) setDraft('');
  }

  async function handleDone(id: TaskId) {
    const msg = await completeTaskAction(id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
  }

  async function handleStart(id: TaskId) {
    await focusTaskAction(id, config, dispatch);
    setSelectedTaskId(id);
  }

  async function handleUnfocus(id: TaskId) {
    await unfocusTaskAction(id, config, dispatch);
  }

  async function handleDefer(id: TaskId, choice: DeferInput) {
    await deferTaskAction(id, choice, config, dispatch);
    setSelectedTaskId(null);
    setDeferOpenForTaskId(null);
  }

  async function handleReopen(id: TaskId) {
    await reopenTaskAction(id, config, dispatch);
  }

  function handleEdit(id: string) {
    dispatch({ type: 'SET_EDITING', id });
    pushNav({ view: state.currentView, detailId: null, editId: id });
  }

  function handlePickQueueTask(id: string) {
    setSelectedTaskId(id);
    window.scrollTo({ top: 0 });
    document.querySelector('.focus-view')?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleOpenTask(id: string) {
    dispatch({ type: 'SET_DETAIL', id });
    pushNav({ view: state.currentView, detailId: id, editId: null });
  }

  function handleTaskAction(action: TaskFlowActionId) {
    if (!task) return;
    switch (action) {
      case 'defer': setDeferOpenForTaskId(task.id); break;
      case 'reopen': void handleReopen(task.id); break;
      case 'focus': void handleStart(task.id); break;
      case 'complete': void handleDone(task.id); break;
      case 'unfocus': void handleUnfocus(task.id); break;
      case 'edit': handleEdit(task.id); break;
      case 'delete': break;
    }
  }

  function moveSelection(delta: number) {
    if (queue.length === 0) return;
    const index = Math.max(0, queue.findIndex(t => t.id === task?.id));
    const next = queue[Math.min(queue.length - 1, Math.max(0, index + delta))];
    if (next) setSelectedTaskId(next.id);
  }

  useShortcuts(task ? [
    { keys: 'j', run: () => moveSelection(1) },
    { keys: 'k', run: () => moveSelection(-1) },
    { keys: 'x', run: () => (step ? void handleDone(step.id) : handleTaskAction(flow?.mode === 'done' ? 'reopen' : 'complete')) },
    { keys: 'f', run: () => handleTaskAction(focused ? 'unfocus' : 'focus') },
    { keys: 'd', run: () => handleTaskAction('defer') },
    { keys: 'e', run: () => handleTaskAction('edit') },
    { keys: 'o', run: () => handleOpenTask(task.id) },
  ] : [], !deferOpenForTaskId);

  // "/" or "c" jumps to the add box (the global search bar that used to own these keys is gone).
  useShortcuts([
    { keys: '/', run: () => document.querySelector<HTMLInputElement>('.focus-view .search-input')?.focus() },
    { keys: 'c', run: () => document.querySelector<HTMLInputElement>('.focus-view .search-input')?.focus() },
  ], !deferOpenForTaskId);

  const quickAdd = (
    <form className="search-wrap" onSubmit={submitAdd}>
      <div className="search-bar">
        <span className="search-icon" aria-hidden="true">+</span>
        <input
          className="search-input"
          type="text"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          placeholder="Add a task..."
          aria-label="Add a task"
        />
      </div>
    </form>
  );

  if (!task || !flow) {
    return (
      <div className="focus-view">
        <section className="today-col">
          <TodayHeader focused={false} queueCount={0} dueTodayCount={dueTodayCount} />
          {quickAdd}
          <EmptyState message="All clear. Add a task above." />
        </section>
      </div>
    );
  }

  return (
    <div className={`focus-view${focused ? ' focused-mode' : ''}`}>
      <section className="today-col">
        <TodayHeader focused={focused} queueCount={queue.length} dueTodayCount={dueTodayCount} />
        {quickAdd}
        <div className={`focus-card-wrap ${focused ? 'promoted' : 'docked'}`}>
          <TaskCard
            flow={flow}
            onAction={handleTaskAction}
            steps={<StepList steps={steps} onComplete={id => { void handleDone(id); }} onOpen={handleOpenTask} />}
            stepAction={stepAction}
          />
          {deferOpenForTaskId === task.id && (
            <DeferMenu
              taskTitle={task.title}
              onChoose={(choice) => handleDefer(task.id, choice)}
              onCancel={() => setDeferOpenForTaskId(null)}
            />
          )}
        </div>
        <QueueSection
          queue={queue}
          currentId={task.id}
          projects={state.projects}
          links={state.links}
          tasks={state.tasks}
          doneToday={doneToday}
          focused={focused}
          onPick={handlePickQueueTask}
        />
      </section>
    </div>
  );
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning.';
  if (hour < 18) return 'Good afternoon.';
  return 'Good evening.';
}

function TodayHeader({ focused, queueCount, dueTodayCount }: {
  focused: boolean;
  queueCount: number;
  dueTodayCount: number;
}) {
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <header className="today-header">
      <span className="today-date">{date}</span>
      <h1 className="today-greeting">{focused ? 'In focus.' : greeting()}</h1>
      <p className="today-summary">
        {focused
          ? `${Math.max(0, queueCount - 1)} up next.`
          : `${queueCount} ready, ${dueTodayCount} due today.`}
      </p>
    </header>
  );
}

function QueueSection({ queue, currentId, projects, links, tasks, doneToday, focused, onPick }: {
  queue: Task[];
  currentId: string | null;
  projects: Project[];
  links: TaskLink[];
  tasks: Task[];
  doneToday: number;
  focused?: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <section className={`queue-section${focused ? ' quiet' : ''}`} aria-label={focused ? 'Up next' : 'Ready queue'}>
      <h2 className="queue-heading">
        <span>{focused ? 'Up next' : 'Ready now'}</span>
        <span>{Math.max(0, queue.length - 1)}</span>
      </h2>
      <div className="queue-list">
        {queue.filter(t => t.id !== currentId).map(task => {
          const flow = deriveTaskFlow(task, {
            projects,
            links,
            tasks,
            surface: 'queue',
            selected: false,
          });
          return (
            <button key={task.id} className="queue-item" onClick={() => onPick(task.id)}>
              <span className="queue-project">
                <span className="queue-dot" style={{ background: flow.projectColor }} />
                {flow.projectLabel}
              </span>
              <span className="queue-title">{flow.title}</span>
              <span className="queue-meta">
                <span>{flow.statusLabel}</span>
                {!flow.metaLabel && <span>{flow.readiness}</span>}
              </span>
              {flow.metaLabel ? (
                <span className="dep-badge blocked-by">{flow.metaLabel}</span>
              ) : (
                <span className="score-track"><span className="score-fill" style={{ width: `${flow.readiness}%` }} /></span>
              )}
            </button>
          );
        })}
      </div>
      <div className="done-today">Done today: {doneToday}</div>
    </section>
  );
}
