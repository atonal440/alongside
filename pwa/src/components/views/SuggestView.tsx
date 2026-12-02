import { useEffect, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { suggestQueue } from '../../utils/suggestQueue';
import { EmptyState } from '../common/EmptyState';
import { SearchBar } from '../common/SearchBar';
import { TaskCard } from '../task/TaskCard';
import { DeferMenu } from '../task/DeferMenu';
import type { DeferInput } from '../../domain/taskMutations';
import { parseQuickAddTitle } from '../../domain/taskForm';
import { createTaskAction, completeTaskAction, deferTaskAction, focusTaskAction, unfocusTaskAction, reopenTaskAction } from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import { StepList } from '../task/StepList';
import { useShortcuts } from '../../hooks/useShortcuts';
import { currentStep, stepsOf } from '../../utils/steps';
import { deriveTaskFlow, type TaskFlowActionId } from '../../utils/taskFlow';
import { localDateOf } from '../../utils/design';
import type { Project, Task, TaskLink } from '../../types';

export function SuggestView() {
  const { state, dispatch } = useAppState();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [deferOpenForTaskId, setDeferOpenForTaskId] = useState<string | null>(null);
  const nowIso = new Date().toISOString();
  const queue = suggestQueue(state.tasks, state.links);
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const selectedTask = selectedTaskId ? queue.find(t => t.id === selectedTaskId) : null;
  const task = selectedTask ?? queue[0];
  const deferTargetTask = deferOpenForTaskId ? state.tasks.find(t => t.id === deferOpenForTaskId) ?? null : null;
  const flow = task ? deriveTaskFlow(task, {
    projects: state.projects,
    links: state.links,
    tasks: state.tasks,
    surface: 'focus',
    selected: true,
  }) : null;
  const focused = flow?.mode === 'focused';

  const steps = task ? stepsOf(task, state.tasks) : [];
  const step = currentStep(steps);
  const stepAction = step ? { label: `Step ${steps.indexOf(step) + 1} done`, onClick: () => { void handleDone(step.id); } } : undefined;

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

  useEffect(() => {
    if (selectedTaskId && !queue.some(t => t.id === selectedTaskId)) {
      setSelectedTaskId(null);
    }
  }, [queue, selectedTaskId]);

  function handleAdd(title: string): boolean {
    const result = parseQuickAddTitle(title);
    if (!result.ok) {
      dispatch({ type: 'SET_TOAST', message: result.error });
      return false;
    }
    void createTaskAction(result.value, config, dispatch);
    return true;
  }

  async function handleDone(id: string) {
    const msg = await completeTaskAction(id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
  }

  async function handleStart(id: string) {
    await focusTaskAction(id, config, dispatch);
    setSelectedTaskId(id);
  }

  async function handleUnfocus(id: string) {
    await unfocusTaskAction(id, config, dispatch);
  }

  async function handleDefer(id: string, choice: DeferInput) {
    await deferTaskAction(id, choice, config, dispatch);
    setSelectedTaskId(null);
    setDeferOpenForTaskId(null);
  }

  async function handleReopen(id: string) {
    await reopenTaskAction(id, config, dispatch);
  }

  function handleEdit(id: string) {
    dispatch({ type: 'SET_EDITING', id });
    pushNav({ view: state.currentView, detailId: null, editId: id });
  }

  function handlePickQueueTask(id: string) {
    setSelectedTaskId(id);
  }

  function handleOpenTask(id: string) {
    dispatch({ type: 'SET_DETAIL', id });
    pushNav({ view: state.currentView, detailId: id, editId: null });
  }

  function handleOpenProject(id: string) {
    dispatch({ type: 'SET_PROJECT_FILTER', id });
    dispatch({ type: 'SET_VIEW', view: 'all' });
    pushNav({ view: 'all', detailId: null, editId: null });
  }

  function handleCommandAction(id: string, action: TaskFlowActionId) {
    switch (action) {
      case 'focus':
        void handleStart(id);
        break;
      case 'complete':
        void handleDone(id);
        break;
      case 'defer':
        setSelectedTaskId(id);
        setDeferOpenForTaskId(id);
        break;
      case 'reopen':
        void handleReopen(id);
        break;
      case 'edit':
        handleEdit(id);
        break;
      case 'unfocus':
        void handleUnfocus(id);
        break;
      case 'delete':
        break;
    }
  }

  function handleTaskAction(action: TaskFlowActionId) {
    if (!task) return;
    switch (action) {
      case 'defer':
        setDeferOpenForTaskId(task.id);
        break;
      case 'reopen':
        void handleReopen(task.id);
        break;
      case 'focus':
        void handleStart(task.id);
        break;
      case 'complete':
        void handleDone(task.id);
        break;
      case 'unfocus':
        void handleUnfocus(task.id);
        break;
      case 'edit':
        handleEdit(task.id);
        break;
      case 'delete':
        break;
    }
  }

  function renderCommandDeferMenu(currentTaskId: string | null) {
    if (!deferTargetTask || deferTargetTask.id === currentTaskId) return null;

    return (
      <div className="command-defer-panel">
        <DeferMenu
          taskTitle={deferTargetTask.title}
          onChoose={(choice) => handleDefer(deferTargetTask.id, choice)}
          onCancel={() => setDeferOpenForTaskId(null)}
        />
      </div>
    );
  }

  if (!task || !flow) {
    return (
      <div className="focus-view">
        <section className="main-column">
          <SearchBar
            tasks={state.tasks}
            projects={state.projects}
            onCreateTask={handleAdd}
            onOpenTask={handleOpenTask}
            onOpenProject={handleOpenProject}
            onTaskAction={handleCommandAction}
          />
          {renderCommandDeferMenu(null)}
          <EmptyState message="All clear. Add something with search." />
        </section>
        <QueuePanel queue={[]} currentId={null} projects={state.projects} links={state.links} tasks={state.tasks} doneToday={0} onPick={handlePickQueueTask} />
      </div>
    );
  }

  return (
    <div className={`focus-view${focused ? ' focused-mode' : ''}`}>
      <section className="main-column">
        <SearchBar
          tasks={state.tasks}
          projects={state.projects}
          onCreateTask={handleAdd}
          onOpenTask={handleOpenTask}
          onOpenProject={handleOpenProject}
          onTaskAction={handleCommandAction}
        />
        {renderCommandDeferMenu(task.id)}
        <div className={`today-stage ${focused ? 'focused' : 'idle'}`}>
          <div className={`focus-card-wrap ${focused ? 'promoted' : 'docked'}`}>
                <CardContextStrip
                  focused={focused}
                  queueCount={queue.length}
                  dueTodayCount={state.tasks.filter(t => t.status !== 'done' && t.due_date && localDateOf(t.due_date) === localDateOf(nowIso)).length}
                />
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
        </div>
      </section>
      <QueuePanel
        queue={queue}
        currentId={task.id}
        projects={state.projects}
        links={state.links}
        tasks={state.tasks}
        doneToday={state.tasks.filter(t => t.status === 'done' && t.updated_at.startsWith(nowIso.slice(0, 10))).length}
        focused={focused}
        onPick={handlePickQueueTask}
      />
    </div>
  );
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning.';
  if (hour < 18) return 'Good afternoon.';
  return 'Good evening.';
}

function CardContextStrip({ focused, queueCount, dueTodayCount }: {
  focused: boolean;
  queueCount: number;
  dueTodayCount: number;
}) {
  if (focused) {
    const upNext = Math.max(0, queueCount - 1);
    return (
      <div className="card-context-strip focused">
        <span className="context-title">In focus.</span>
        <span className="context-meta">{upNext} up next.</span>
      </div>
    );
  }

  return (
    <div className="card-context-strip">
      <span className="context-title">{greeting()}</span>
      <span className="context-meta">{queueCount} ready, {dueTodayCount} due today.</span>
    </div>
  );
}

function QueuePanel({ queue, currentId, projects, links, tasks, doneToday, focused, onPick }: {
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
    <aside className={`queue-panel${focused ? ' quiet' : ''}`}>
      <div className="queue-heading">
        <span>{focused ? 'Up next' : 'Ready queue'}</span>
        <span>{queue.length}</span>
      </div>
      <div className="queue-list">
        {queue.map(task => {
          const flow = deriveTaskFlow(task, {
            projects,
            links,
            tasks,
            surface: 'queue',
            selected: task.id === currentId,
          });
          return (
            <button key={task.id} className={`queue-item${task.id === currentId ? ' current' : ''}`} onClick={() => onPick(task.id)}>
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
    </aside>
  );
}
