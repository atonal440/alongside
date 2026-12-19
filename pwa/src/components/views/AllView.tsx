import { useEffect, useMemo, useRef, useState } from 'react';
import type { TaskId } from '@shared/parse';
import { createReadinessIndex, hasDoneAncestor, isAvailable, type ReadinessIndex } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { buildBlocksMap } from '../../utils/linkMaps';
import {
  completeTaskAction,
  deferTaskAction,
  focusTaskAction,
  reopenTaskAction,
  unfocusTaskAction,
} from '../../context/actions';
import { pushNav } from '../../hooks/useHistory';
import { useShortcuts } from '../../hooks/useShortcuts';
import { currentStep, stepsOf } from '../../utils/steps';
import { DeferMenu } from '../task/DeferMenu';
import type { DeferInput } from '../../domain/taskMutations';
import {
  isBlocked,
  isDeferred,
  isSomeday,
  projectTitle,
  sortTasksIndexed,
} from '../../utils/design';
import { captureTask } from '../../quickadd/capture';
import { deriveTaskFlow } from '../../utils/taskFlow';
import type { StatusFilter } from '../../context/reducer';
import type { Project, Task, TaskLink } from '../../types';

type SortMode = 'readiness' | 'due' | 'project';

export function AllView() {
  const { state, dispatch } = useAppState();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('readiness');
  // The keyboard cursor (j/k); it starts on the first ready task and follows the task last opened.
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [deferTargetId, setDeferTargetId] = useState<TaskId | null>(null);
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const selectedProject = state.selectedProjectId
    ? state.projects.find(project => project.id === state.selectedProjectId)
    : null;

  const blocksMap = useMemo(() => buildBlocksMap(state.links), [state.links]);
  const index = useMemo(() => createReadinessIndex(state.tasks, state.links), [state.tasks, state.links]);
  const nowIso = useNow();

  const matchingTasks = useMemo(() => {
    const lower = query.trim().toLowerCase();
    return state.tasks
      .filter(t => !state.selectedProjectId || t.project_id === state.selectedProjectId)
      .filter(t => !lower || `${t.title} ${projectTitle(t, state.projects)}`.toLowerCase().includes(lower));
  }, [query, state.projects, state.selectedProjectId, state.tasks]);

  const { filterCounts, filteredTasks } = useMemo(() => {
    const counts: Record<StatusFilter, number> = { ready: 0, deferred: 0, someday: 0, done: 0 };
    const filtered: Task[] = [];
    for (const t of matchingTasks) {
      let bucket: StatusFilter;
      if (t.status === 'done') bucket = 'done';
      else if (isSomeday(t)) bucket = 'someday';
      else if (isDeferred(t, nowIso) || !isAvailable(t, nowIso, index) || hasDoneAncestor(t, index)) bucket = 'deferred';
      else bucket = 'ready';
      counts[bucket] += 1;
      if (bucket === state.statusFilter) filtered.push(t);
    }
    return { filterCounts: counts, filteredTasks: filtered };
  }, [matchingTasks, state.statusFilter, index, nowIso]);

  const sortedTasks = useMemo(() => {
    if (sort === 'due') {
      return sortTasksIndexed(filteredTasks, index, nowIso, (a, b) =>
        (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99'));
    }
    if (sort === 'project') {
      const projMap = new Map(state.projects.map(p => [p.id, p.title]));
      const titleOf = (t: Task) => (t.project_id ? projMap.get(t.project_id) ?? 'No project' : 'No project');
      return sortTasksIndexed(filteredTasks, index, nowIso, (a, b) => titleOf(a).localeCompare(titleOf(b)));
    }
    return sortTasksIndexed(filteredTasks, index, nowIso);
  }, [filteredTasks, sort, index, nowIso, state.projects]);

  const { readyTasks, blockedTasks } = useMemo(() => {
    if (state.statusFilter !== 'ready') return { readyTasks: sortedTasks, blockedTasks: [] as Task[] };
    const ready: Task[] = [];
    const blocked: Task[] = [];
    for (const t of sortedTasks) {
      if (isBlocked(t, index)) blocked.push(t);
      else ready.push(t);
    }
    return { readyTasks: ready, blockedTasks: blocked };
  }, [sortedTasks, state.statusFilter, index]);

  const navigable = useMemo(() => [...readyTasks, ...blockedTasks], [readyTasks, blockedTasks]);
  const selectedTask = navigable.find(t => t.id === cursorId) ?? navigable[0];

  function handleAdd(text: string): boolean {
    return captureTask(text, config, dispatch).accepted;
  }

  async function handleComplete(id: TaskId) {
    const msg = await completeTaskAction(id, config, dispatch);
    if (msg) dispatch({ type: 'SET_TOAST', message: msg });
  }

  function handleSelect(id: string) {
    setCursorId(id);
    dispatch({ type: 'SET_DETAIL', id });
    pushNav({ view: state.currentView, detailId: id, editId: null });
  }

  async function handleToggle(task: Task) {
    if (task.status === 'done') await reopenTaskAction(task.id, config, dispatch);
    else await handleComplete(task.id);
  }

  async function handleFocus(id: TaskId) {
    await focusTaskAction(id, config, dispatch);
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view: 'suggest' });
    pushNav({ view: 'suggest', detailId: null, editId: null });
  }

  async function handleDefer(id: TaskId, choice: DeferInput) {
    await deferTaskAction(id, choice, config, dispatch);
    setDeferTargetId(null);
  }

  function handleEdit(id: string) {
    dispatch({ type: 'SET_EDITING', id });
    pushNav({ view: state.currentView, detailId: id, editId: id });
  }

  function moveSelection(delta: number) {
    if (navigable.length === 0) return;
    const at = Math.max(0, navigable.findIndex(t => t.id === selectedTask?.id));
    const next = navigable[Math.min(navigable.length - 1, Math.max(0, at + delta))];
    if (next) setCursorId(next.id);
  }

  // Only an open task's current step owns x; on a done task, x reopens the task itself.
  const selectedStep = selectedTask?.status === 'pending' ? currentStep(stepsOf(selectedTask, state.tasks)) : undefined;

  useShortcuts(selectedTask ? [
    { keys: 'j', run: () => moveSelection(1) },
    { keys: 'k', run: () => moveSelection(-1) },
    { keys: 'x', run: () => (selectedStep ? void handleComplete(selectedStep.id) : void handleToggle(selectedTask)) },
    { keys: 'f', run: () => (selectedTask.focused_until && selectedTask.focused_until > new Date().toISOString()
      ? void unfocusTaskAction(selectedTask.id, config, dispatch)
      : void handleFocus(selectedTask.id)) },
    { keys: 'd', run: () => setDeferTargetId(selectedTask.id) },
    { keys: 'e', run: () => handleEdit(selectedTask.id) },
    { keys: 'o', run: () => handleSelect(selectedTask.id) },
  ] : [], !deferTargetId);

  useShortcuts([
    { keys: '/', run: () => document.querySelector<HTMLInputElement>('.list-search-input')?.focus() },
    { keys: 'c', run: () => document.querySelector<HTMLInputElement>('.list-search-input')?.focus() },
  ], !deferTargetId);

  const deferTarget = deferTargetId ? state.tasks.find(t => t.id === deferTargetId) : undefined;
  const listRef = useRef<HTMLDivElement>(null);
  const selectedTaskId = selectedTask?.id;
  useEffect(() => {
    if (!selectedTaskId) return;
    listRef.current?.querySelector(`[data-task-id="${selectedTaskId}"]`)?.scrollIntoView?.({ block: 'nearest' });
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
            {...(deferTarget ? { taskTitle: deferTarget.title } : {})}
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
                selectedId={selectedTaskId}
                projects={state.projects}
                links={state.links}
                allTasks={state.tasks}
                index={index}
                blocksMap={blocksMap}
                onSelect={handleSelect}
                onToggle={handleToggle}
              />
              <TaskGroup
                label="Blocked"
                tasks={blockedTasks}
                selectedId={selectedTaskId}
                projects={state.projects}
                links={state.links}
                allTasks={state.tasks}
                index={index}
                blocksMap={blocksMap}
                onSelect={handleSelect}
                onToggle={handleToggle}
              />
            </>
          ) : (
            <TaskGroup
              label={STATUS_FILTER_LABELS[state.statusFilter] ?? state.statusFilter}
              tasks={readyTasks}
              selectedId={selectedTaskId}
              projects={state.projects}
              links={state.links}
              allTasks={state.tasks}
              index={index}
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

function TaskGroup({ label, tasks, selectedId, projects, links, allTasks, index, blocksMap, onSelect, onToggle }: {
  label: string;
  tasks: Task[];
  selectedId?: string | undefined;
  projects: Project[];
  links: TaskLink[];
  allTasks: Task[];
  index: ReadinessIndex;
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
        const blocked = isBlocked(task, index);
        const hasSteps = (index.openSubtasks.get(task.id) ?? 0) > 0;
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
