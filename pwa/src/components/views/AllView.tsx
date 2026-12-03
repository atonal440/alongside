import { useEffect, useMemo, useRef, useState } from 'react';
import { hasDoneAncestor, isAvailable } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { buildBlocksMap, buildBlockedByMap } from '../../utils/linkMaps';
import {
  createTaskAction,
  completeTaskAction,
  deferTaskAction,
  deleteTaskAction,
  focusTaskAction,
  unfocusTaskAction,
  reopenTaskAction,
} from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import { Markdown } from '../common/Markdown';
import {
  isBlocked,
  isDeferred,
  isSomeday,
  projectTitle,
  taskSort,
} from '../../utils/design';
import { StepList } from '../task/StepList';
import { useShortcuts } from '../../hooks/useShortcuts';
import { ACTION_KEYS } from '../../utils/actionKeys';
import { currentStep, stepsOf } from '../../utils/steps';
import { DeferMenu } from '../task/DeferMenu';
import type { DeferInput } from '../../domain/taskMutations';
import { parseQuickAddTitle } from '../../domain/taskForm';
import { deriveTaskFlow, type TaskFlowAction, type TaskFlowActionId } from '../../utils/taskFlow';
import type { StatusFilter } from '../../context/reducer';
import type { Project, Task, TaskLink } from '../../types';

// A task whose available_from (or an ancestor's) has not opened, or whose ancestor is finished, waits like a deferred one.
const notYetAvailable = (task: Task, tasks: Task[]): boolean => !isAvailable(task, new Date().toISOString(), tasks) || hasDoneAncestor(task, tasks);

type SortMode = 'readiness' | 'due' | 'project';

export function AllView() {
  const { state, dispatch } = useAppState();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('readiness');
  const [deferTargetId, setDeferTargetId] = useState<string | null>(null);
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const selectedProject = state.selectedProjectId
    ? state.projects.find(project => project.id === state.selectedProjectId)
    : null;

  const taskMap = useMemo(() => Object.fromEntries(state.tasks.map(t => [t.id, t])), [state.tasks]);
  const blocksMap = useMemo(() => buildBlocksMap(state.links), [state.links]);
  const blockedByMap = useMemo(() => buildBlockedByMap(state.links), [state.links]);

  const matchingTasks = useMemo(() => {
    const lower = query.trim().toLowerCase();
    return state.tasks
      .filter(t => !state.selectedProjectId || t.project_id === state.selectedProjectId)
      .filter(t => !lower || `${t.title} ${projectTitle(t, state.projects)}`.toLowerCase().includes(lower));
  }, [query, state.projects, state.selectedProjectId, state.tasks]);

  const filterCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { ready: 0, deferred: 0, someday: 0, done: 0 };
    for (const t of matchingTasks) {
      if (t.status === 'done') counts.done += 1;
      else if (isSomeday(t)) counts.someday += 1;
      else if (isDeferred(t) || notYetAvailable(t, state.tasks)) counts.deferred += 1;
      else counts.ready += 1;
    }
    return counts;
  }, [matchingTasks, state.tasks]);

  const filteredTasks = useMemo(() => {
    return matchingTasks.filter(t => {
      switch (state.statusFilter) {
        case 'done': return t.status === 'done';
        case 'someday': return t.status !== 'done' && isSomeday(t);
        case 'deferred': return t.status !== 'done' && !isSomeday(t) && (isDeferred(t) || notYetAvailable(t, state.tasks));
        case 'ready': return t.status !== 'done' && !isDeferred(t) && !notYetAvailable(t, state.tasks);
      }
    });
  }, [matchingTasks, state.statusFilter, state.tasks]);

  const sortedTasks = useMemo(() => {
    return [...filteredTasks].sort((a, b) => {
      if (sort === 'due') {
        return (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99')
          || taskSort(a, b, state.links, state.tasks);
      }
      if (sort === 'project') {
        return projectTitle(a, state.projects).localeCompare(projectTitle(b, state.projects))
          || taskSort(a, b, state.links, state.tasks);
      }
      return taskSort(a, b, state.links, state.tasks);
    });
  }, [filteredTasks, sort, state.links, state.projects, state.tasks]);

  const readyTasks = state.statusFilter === 'ready'
    ? sortedTasks.filter(t => !isBlocked(t, state.links, state.tasks))
    : sortedTasks;
  const blockedTasks = state.statusFilter === 'ready'
    ? sortedTasks.filter(t => isBlocked(t, state.links, state.tasks))
    : [];
  const selectedTask = state.detailTaskId ? taskMap[state.detailTaskId] : (readyTasks[0] ?? blockedTasks[0]);

  function handleAdd(title: string): boolean {
    const result = parseQuickAddTitle(title);
    if (!result.ok) {
      dispatch({ type: 'SET_TOAST', message: result.error });
      return false;
    }
    // Fire-and-forget: optimistic write happens inside createTaskAction before
    // any network call, so the input clears immediately without waiting for the
    // API round-trip (matches AddBar's behaviour).
    void createTaskAction(result.value, config, dispatch);
    return true;
  }

  async function handleComplete(id: string) {
    const msg = await completeTaskAction(id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
  }

  function handleSelect(id: string) {
    dispatch({ type: 'SET_DETAIL', id });
    pushNav({ view: state.currentView, detailId: id, editId: null });
  }

  async function handleFocus(id: string) {
    await focusTaskAction(id, config, dispatch);
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view: 'suggest' });
    pushNav({ view: 'suggest', detailId: null, editId: null });
  }

  async function handleDelete(id: string) {
    await deleteTaskAction(id, config, dispatch);
    dispatch({ type: 'SET_DETAIL', id: null });
  }

  async function handleUnfocus(id: string) {
    await unfocusTaskAction(id, config, dispatch);
  }

  async function handleDefer(id: string, choice: DeferInput) {
    await deferTaskAction(id, choice, config, dispatch);
    setDeferTargetId(null);
  }

  async function handleToggle(task: Task) {
    if (task.status === 'done') await handleReopen(task.id);
    else await handleComplete(task.id);
  }

  async function handleReopen(id: string) {
    await reopenTaskAction(id, config, dispatch);
  }

  function handleEdit(id: string) {
    dispatch({ type: 'SET_EDITING', id });
    pushNav({ view: state.currentView, detailId: id, editId: id });
  }

  function handleBack() {
    dispatch({ type: 'SET_DETAIL', id: null });
    pushNav({ view: state.currentView, detailId: null, editId: null });
  }

  const listRef = useRef<HTMLDivElement>(null);
  const navigable = useMemo(() => [...readyTasks, ...blockedTasks], [readyTasks, blockedTasks]);

  function moveSelection(delta: number) {
    if (navigable.length === 0) return;
    const index = Math.max(0, navigable.findIndex(t => t.id === selectedTask?.id));
    const next = navigable[Math.min(navigable.length - 1, Math.max(0, index + delta))];
    // Plain dispatch: stepping through the list shouldn't push a history entry per task.
    if (next) dispatch({ type: 'SET_DETAIL', id: next.id });
  }

  const selectedSteps = selectedTask ? stepsOf(selectedTask, state.tasks) : [];
  const selectedStep = currentStep(selectedSteps);

  useShortcuts(selectedTask ? [
    { keys: 'j', run: () => moveSelection(1) },
    { keys: 'k', run: () => moveSelection(-1) },
    { keys: 'x', run: () => (selectedStep ? void handleComplete(selectedStep.id) : selectedTask.status === 'done' ? void handleReopen(selectedTask.id) : void handleComplete(selectedTask.id)) },
    { keys: 'f', run: () => (selectedTask.focused_until && selectedTask.focused_until > new Date().toISOString() ? void handleUnfocus(selectedTask.id) : void handleFocus(selectedTask.id)) },
    { keys: 'd', run: () => setDeferTargetId(selectedTask.id) },
    { keys: 'e', run: () => handleEdit(selectedTask.id) },
  ] : [], !deferTargetId);

  useShortcuts([
    { keys: '/', run: () => document.querySelector<HTMLInputElement>('.list-search-input')?.focus() },
    { keys: 'c', run: () => document.querySelector<HTMLInputElement>('.list-search-input')?.focus() },
  ]);

  const selectedTaskId = selectedTask?.id;
  useEffect(() => {
    if (!selectedTaskId) return;
    listRef.current?.querySelector(`[data-task-id="${selectedTaskId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedTaskId]);

  return (
    <div className={`all-view${state.detailTaskId ? ' has-detail' : ''}`}>
      <aside className="task-list-col">
        <div className="list-header">
          <div className="list-title">{selectedProject ? selectedProject.title : 'All Tasks'}</div>
          <div className="list-search">
            <span>/</span>
            <input
              className="list-search-input"
              placeholder="Filter tasks, or Enter to add..."
              onKeyUp={event => { if (event.key === 'Escape') event.currentTarget.blur(); }}
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && query.trim()) {
                  if (handleAdd(query.trim())) setQuery('');
                }
              }}
            />
          </div>
          <div className="list-status-filter" role="tablist" aria-label="Status filter">
            {(['ready', 'deferred', 'someday', 'done'] as const).map(filter => (
              <button
                key={filter}
                className={`status-chip${state.statusFilter === filter ? ' active' : ''}`}
                onClick={() => dispatch({ type: 'SET_STATUS_FILTER', filter })}
              >
                {filter}
                <span className="status-chip-count">{filterCounts[filter]}</span>
              </button>
            ))}
          </div>
          <div className="list-sort" role="tablist" aria-label="Task sort">
            {(['readiness', 'due', 'project'] as const).map(mode => (
              <button
                key={mode}
                className={`sort-btn${sort === mode ? ' active' : ''}`}
                onClick={() => setSort(mode)}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div className="list-scroll" ref={listRef}>
          {state.statusFilter === 'ready' ? (
            <>
              <TaskGroup
                label="Ready"
                tasks={readyTasks}
                selectedId={selectedTask?.id}
                projects={state.projects}
                links={state.links}
                allTasks={state.tasks}
                blocksMap={blocksMap}
                onSelect={handleSelect}
                onToggle={handleToggle}
              />
              <TaskGroup
                label="Blocked"
                tasks={blockedTasks}
                selectedId={selectedTask?.id}
                projects={state.projects}
                links={state.links}
                allTasks={state.tasks}
                blocksMap={blocksMap}
                onSelect={handleSelect}
                onToggle={handleToggle}
              />
            </>
          ) : (
            <TaskGroup
              label={STATUS_FILTER_LABELS[state.statusFilter] ?? state.statusFilter}
              tasks={readyTasks}
              selectedId={selectedTask?.id}
              projects={state.projects}
              links={state.links}
              allTasks={state.tasks}
              blocksMap={blocksMap}
              onSelect={handleSelect}
              onToggle={handleToggle}
            />
          )}
        </div>
      </aside>

      <DetailPanel
        task={selectedTask}
        projects={state.projects}
        links={state.links}
        allTasks={state.tasks}
        taskMap={taskMap}
        blocksMap={blocksMap}
        blockedByMap={blockedByMap}
        deferTargetId={deferTargetId}
        onSelect={handleSelect}
        onFocus={handleFocus}
        onComplete={handleComplete}
        onUnfocus={handleUnfocus}
        onDeferRequest={(id) => setDeferTargetId(id)}
        onDeferChoose={handleDefer}
        onDeferCancel={() => setDeferTargetId(null)}
        onReopen={handleReopen}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onBack={handleBack}
      />
    </div>
  );
}

const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  ready: 'Ready',
  deferred: 'Deferred',
  someday: 'Someday',
  done: 'Done',
};

function TaskGroup({ label, tasks, selectedId, projects, links, allTasks, blocksMap, onSelect, onToggle }: {
  label: string;
  tasks: Task[];
  selectedId?: string | undefined;
  projects: Project[];
  links: TaskLink[];
  allTasks: Task[];
  blocksMap: Record<string, Set<string>>;
  onSelect: (id: string) => void;
  onToggle: (task: Task) => void;
}) {
  if (tasks.length === 0) return null;

  return (
    <>
      <div className="list-group-label">{label}</div>
      {tasks.map(task => {
        const flow = deriveTaskFlow(task, {
          projects,
          links,
          tasks: allTasks,
          surface: 'list',
          selected: selectedId === task.id,
        });
        const blocks = blocksMap[task.id]?.size ?? 0;
        const blocked = isBlocked(task, links, allTasks);
        const hasSteps = allTasks.some(t => t.parent_id === task.id && t.status !== 'done');
        return (
          <div
            key={task.id}
            data-task-id={task.id}
            className={`list-row${selectedId === task.id ? ' selected' : ''}${blocked ? ' blocked-item' : ''}`}
          >
            {/* A task with open steps can't be checked: its current step owns the check. */}
            <button
              className={`check${task.status === 'done' ? ' done' : ''}${hasSteps ? ' step-lock' : ''}`}
              disabled={hasSteps}
              aria-label={task.status === 'done' ? `Reopen ${flow.title}` : `Mark ${flow.title} done`}
              onClick={() => onToggle(task)}
            />
            <button className="list-item" onClick={() => onSelect(task.id)}>
              <span className="list-item-eyebrow">
                <span className="list-item-dot" style={{ background: flow.projectColor }} />
                <span className="list-item-project">{flow.projectLabel}</span>
                <span className="list-item-due">{flow.dueLabel}</span>
              </span>
              <span className="list-item-title">{flow.title}</span>
              <span className="list-item-meta">
                {blocks > 0 && <span className="dep-badge blocks">Blocks {blocks}</span>}
                {flow.metaLabel ? (
                  <span className="dep-badge blocked-by">{flow.metaLabel}</span>
                ) : (
                  <>
                    <span className="score-track"><span className="score-fill" style={{ width: `${flow.readiness}%` }} /></span>
                    <span className="score-num">{flow.readiness}</span>
                  </>
                )}
              </span>
            </button>
          </div>
        );
      })}
    </>
  );
}

function DetailPanel({ task, projects, links, allTasks, taskMap, blocksMap, blockedByMap, deferTargetId, onSelect, onFocus, onComplete, onUnfocus, onDeferRequest, onDeferChoose, onDeferCancel, onReopen, onEdit, onDelete, onBack }: {
  task?: Task | undefined;
  projects: Project[];
  links: TaskLink[];
  allTasks: Task[];
  taskMap: Record<string, Task>;
  blocksMap: Record<string, Set<string>>;
  blockedByMap: Record<string, Set<string>>;
  deferTargetId: string | null;
  onSelect: (id: string) => void;
  onFocus: (id: string) => void;
  onComplete: (id: string) => void;
  onUnfocus: (id: string) => void;
  onDeferRequest: (id: string) => void;
  onDeferChoose: (id: string, choice: DeferInput) => void;
  onDeferCancel: () => void;
  onReopen: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onBack: () => void;
}) {
  if (!task) {
    return (
      <section className="detail-panel">
        <div className="detail-scroll">
          <div className="empty">No tasks yet.</div>
        </div>
      </section>
    );
  }

  const currentTask = task;
  const blockedBy = [...(blockedByMap[currentTask.id] ?? [])]
    .map(id => taskMap[id])
    .filter((blocker): blocker is Task => !!blocker && blocker.status !== 'done');
  const blocking = [...(blocksMap[currentTask.id] ?? [])].map(id => taskMap[id]).filter((t): t is Task => t !== undefined);
  const flow = deriveTaskFlow(currentTask, { projects, links, tasks: allTasks, surface: 'detail', selected: true });
  const steps = stepsOf(currentTask, allTasks);
  const step = currentStep(steps);
  const showAction = (action: TaskFlowAction) => !(step && action.id === 'complete');

  function handleAction(action: TaskFlowActionId) {
    switch (action) {
      case 'focus':
        onFocus(currentTask.id);
        break;
      case 'complete':
        onComplete(currentTask.id);
        break;
      case 'edit':
        onEdit(currentTask.id);
        break;
      case 'delete':
        onDelete(currentTask.id);
        break;
      case 'unfocus':
        onUnfocus(currentTask.id);
        break;
      case 'defer':
        onDeferRequest(currentTask.id);
        break;
      case 'reopen':
        onReopen(currentTask.id);
        break;
    }
  }

  return (
    <section className="detail-panel">
      <div className="detail-breadcrumb">
        <button className="detail-breadcrumb-back" onClick={onBack} aria-label="Back to task list">&larr; Back</button>
        <span className="breadcrumb-item current">All Tasks</span>
        <span className="breadcrumb-sep">&gt;</span>
        <span className="breadcrumb-item current">{task.title}</span>
      </div>

      <div className="detail-scroll">
        {blockedBy.length > 0 && (
          <DependencySection label="Waiting on" tasks={blockedBy} onSelect={onSelect} />
        )}

        <div className="detail-heading">
          <div className="detail-meta">
            <span className="list-item-dot" style={{ background: flow.projectColor }} />
            {flow.projectLabel}
            {flow.dueLabel && <span>- {flow.dueLabel}</span>}
          </div>
          <h1 className="detail-title">{flow.title}</h1>
        </div>

        <div className="notes-card">
          {flow.kickoff ? (
            <div className="notes-kickoff">{flow.kickoff}</div>
          ) : (
            <button className="notes-placeholder" onClick={() => onEdit(currentTask.id)}>+ Add a starting point...</button>
          )}
          <div className="notes-rule" />
          {flow.notePreview ? (
            <Markdown src={flow.notePreview} />
          ) : (
            <div className="notes-empty">No notes yet.</div>
          )}
        </div>

        <StepList steps={steps} onComplete={onComplete} onOpen={onSelect} />

        {blocking.length > 0 && (
          <DependencySection label="Unlocks" tasks={blocking} onSelect={onSelect} />
        )}
      </div>

      <div className="detail-action-bar">
        {step && <button className="btn-act" onClick={() => onComplete(step.id)}>Step {steps.indexOf(step) + 1} done<span className="kbd" aria-hidden="true">x</span></button>}
        {flow.primaryAction && showAction(flow.primaryAction) && <FlowActionButton action={flow.primaryAction} onAction={handleAction} />}
        {flow.secondaryActions.filter(showAction).map(action => (
          <FlowActionButton key={action.id} action={action} onAction={handleAction} />
        ))}
      </div>
      {deferTargetId === currentTask.id && (
        <DeferMenu
          onChoose={(choice) => onDeferChoose(currentTask.id, choice)}
          onCancel={onDeferCancel}
        />
      )}
    </section>
  );
}

function FlowActionButton({ action, onAction }: {
  action: TaskFlowAction;
  onAction: (id: TaskFlowActionId) => void;
}) {
  const className = action.tone === 'primary'
    ? 'btn-act'
    : action.tone === 'danger'
      ? 'btn-delete'
      : 'btn-skip';

  return (
    <button className={className} onClick={() => onAction(action.id)}>
      {action.label}
      {ACTION_KEYS[action.id] && <span className="kbd" aria-hidden="true">{ACTION_KEYS[action.id]}</span>}
    </button>
  );
}

function DependencySection({ label, tasks, onSelect }: {
  label: string;
  tasks: Task[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="dependency-section">
      <div className="dep-section-label">{label}</div>
      {tasks.map(task => (
        <button key={task.id} className="dependency-card" onClick={() => onSelect(task.id)}>
          <span>{task.title}</span>
          <span>-&gt;</span>
        </button>
      ))}
    </div>
  );
}
