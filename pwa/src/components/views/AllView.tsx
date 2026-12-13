import { useEffect, useMemo, useRef, useState } from 'react';
import { hasDoneAncestor, isAvailable } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { buildBlocksMap } from '../../utils/linkMaps';
import {
  completeTaskAction,
  deferTaskAction,
  focusTaskAction,
  unfocusTaskAction,
  reopenTaskAction,
} from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import {
  isBlocked,
  isDeferred,
  isSomeday,
  projectTitle,
  taskSort,
} from '../../utils/design';
import { useShortcuts } from '../../hooks/useShortcuts';
import { currentStep, stepsOf } from '../../utils/steps';
import { DeferMenu } from '../task/DeferMenu';
import type { DeferInput } from '../../domain/taskMutations';
import { captureTask } from '../../quickadd/capture';
import { deriveTaskFlow } from '../../utils/taskFlow';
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
  // The highlighted row for keyboard use; opening a task is a separate step.
  const [cursorId, setCursorId] = useState<string | null>(null);
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const selectedProject = state.selectedProjectId
    ? state.projects.find(project => project.id === state.selectedProjectId)
    : null;

  const taskMap = useMemo(() => Object.fromEntries(state.tasks.map(t => [t.id, t])), [state.tasks]);
  const blocksMap = useMemo(() => buildBlocksMap(state.links), [state.links]);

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
  // Only a row that is on screen can be the cursor; filters and completions drop it back to the first row.
  const selectedTask = [...readyTasks, ...blockedTasks].find(t => t.id === cursorId) ?? readyTasks[0] ?? blockedTasks[0];

  function handleAdd(text: string): boolean {
    // The task is queued as typed before this returns, so the box clears at once; the date, time and model's title follow.
    return captureTask(text, config, dispatch).accepted;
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

  const listRef = useRef<HTMLDivElement>(null);
  const navigable = useMemo(() => [...readyTasks, ...blockedTasks], [readyTasks, blockedTasks]);

  function moveSelection(delta: number) {
    if (navigable.length === 0) return;
    const index = Math.max(0, navigable.findIndex(t => t.id === selectedTask?.id));
    const next = navigable[Math.min(navigable.length - 1, Math.max(0, index + delta))];
    if (next) setCursorId(next.id);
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
    { keys: 'o', run: () => handleSelect(selectedTask.id) },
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
    <div className="all-view">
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

        {deferTargetId && (
          <DeferMenu
            {...(taskMap[deferTargetId] ? { taskTitle: taskMap[deferTargetId].title } : {})}
            onChoose={(choice) => { void handleDefer(deferTargetId, choice); }}
            onCancel={() => setDeferTargetId(null)}
          />
        )}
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
