import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReminderId, TaskId } from '@shared/parse';
import { QUERY_TEXT_MAX, type TaskQuery } from '@shared/taskQuery';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { closeDetailNav, openDetailNav } from '../../hooks/useHistory';
import { isTypingTarget, useShortcuts } from '../../hooks/useShortcuts';
import { deferTaskAction } from '../../context/actions';
import { buildBoard, buildDone, type BoardFilter } from '../../domain/board';
import { changedQuery, currentFilter, draftFor, EMPTY_QUERY, isWorthSaving, tidyQuery, withProject } from '../../domain/filters';
import { saveGrouping, type TaskLayout } from '../../domain/layout';
import type { DeferInput } from '../../domain/taskMutations';
import { count } from '../../utils/count';
import { currentStep, stepsOf } from '../../utils/steps';
import { EmptyState } from '../common/EmptyState';
import { FilterDialog } from '../filters/FilterDialog';
import { FilterHeader } from '../filters/FilterHeader';
import { ProjectHeader } from '../projects/ProjectHeader';
import { DeferMenu } from '../task/DeferMenu';
import { ReminderDialog } from '../task/ReminderDialog';
import { FilterMenu } from './FilterMenu';
import { ColumnsLayout } from './ColumnsLayout';
import { Details } from './Details';
import { OutlineLayout, ScopeTabs } from './OutlineLayout';
import { TimelineLayout } from './TimelineLayout';
import { useTaskActions } from './useTaskActions';
import type { LayoutProps, TaskActions } from './types';
import type { Task } from '../../types';

/** At this width the outline keeps the details beside the list; below it they are a sheet. */
const DOCK_QUERY = '(min-width: 1000px)';

const LAYOUTS: Record<TaskLayout, (props: LayoutProps) => JSX.Element> = {
  outline: OutlineLayout,
  columns: ColumnsLayout,
  timeline: TimelineLayout,
};

/** The tasks screen. It owns what the three layouts share: the filtered tasks, the keyboard cursor, and the details. */
export function TasksView() {
  const { state, dispatch } = useAppState();
  const { tasks, links, projects, tags, filters, openFilterId, filterDraft, taskLayout, detailTaskId, selectedProjectId, cursorTaskId: cursorId } = state;
  const nowIso = useNow();
  const docked = useMediaQuery(DOCK_QUERY) && taskLayout === 'outline';
  const [deferId, setDeferId] = useState<TaskId | null>(null);
  const [reminding, setReminding] = useState<{ taskId: TaskId; reminderId: ReminderId | null } | null>(null);
  /** The filter being given a name. */
  const [naming, setNaming] = useState<TaskQuery | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  /** Where the cursor last was in the list, so j and k carry on from there after its task leaves the list. */
  const cursorIndex = useRef(0);

  // A sync can delete the project the list is narrowed to; then the list is no longer narrowed.
  const project = projects.find(p => p.id === selectedProjectId);
  const projectId = project?.id ?? null;
  const current = useMemo(() => currentFilter({ filters, openFilterId, filterDraft, projects, tags }), [filters, openFilterId, filterDraft, projects, tags]);
  const { saved } = current;
  /** With the text as typed. */
  const query = current.query ?? EMPTY_QUERY;
  const grouping = saved ? query.group ?? state.taskGrouping : state.taskGrouping;
  /** The filter says what to list, so everything it finds is on show rather than one tab of it. */
  const whole = saved !== null || query.show !== undefined;
  const filter: BoardFilter = useMemo(
    () => ({ projectId, query: tidyQuery(query), projects, tags }),
    [projectId, query, projects, tags],
  );
  const items = useMemo(() => buildBoard(tasks, links, nowIso, filter), [tasks, links, nowIso, filter]);
  const done = useMemo(() => (saved && !filter.query.show ? [] : buildDone(tasks, links, nowIso, filter)), [saved, tasks, links, nowIso, filter]);

  const offDay = done.length + items.filter(({ bucket }) => bucket === 'deferred' || bucket === 'someday').length;

  const taskById = (id: string | null) => (id ? tasks.find(t => t.id === id) : undefined);
  const deferTask = taskById(deferId);
  const remindTask = taskById(reminding?.taskId ?? null);
  const remindReminder = state.reminders.find(r => r.id === reminding?.reminderId) ?? null;
  const closeReminder = useCallback(() => setReminding(null), []);

  function openTask(id: string) {
    dispatch({ type: 'SET_DETAIL', id });
    openDetailNav(id, { projectId: selectedProjectId, filterId: openFilterId });
  }

  const closeDetail = useCallback(() => {
    dispatch({ type: 'SET_DETAIL', id: null });
    closeDetailNav();
  }, [dispatch]);

  const taskActions = useTaskActions({ open: openTask, defer: setDeferId, remind: (taskId, reminderId) => setReminding({ taskId, reminderId: reminderId ?? null }) });
  const actions: TaskActions = {
    ...taskActions,
    toggle(task) {
      // Finishing the open task closes it, so a second tap or key press can't reopen it.
      if (task.status === 'pending' && task.id === detailTaskId) closeDetail();
      taskActions.toggle(task);
    },
  };

  /** Task ids in the order drawn, read from the page so the keys work the same in every layout. */
  function listedIds(): string[] {
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [];
    return [...rows].map(row => row.dataset.taskId ?? '');
  }

  function moveCursor(delta: 1 | -1) {
    const ids = listedIds();
    if (ids.length === 0) return;
    const at = cursorId ? ids.indexOf(cursorId) : -1;
    let next = at + delta;
    // Not in the list: start at the top, or, if its task has left, take the row that moved into its place.
    if (at < 0) next = cursorId && delta < 0 ? cursorIndex.current - 1 : cursorId ? cursorIndex.current : 0;
    next = Math.min(ids.length - 1, Math.max(0, next));
    cursorIndex.current = next;
    const id = ids[next]!;
    // Open details follow the cursor, so the keys always act on the task on show.
    if (docked || detailTaskId) openTask(id);
    else dispatch({ type: 'SET_CURSOR', id });
  }

  /** Run a key on the task it visibly points at: the open one, or the cursor's while it is still listed. */
  function onKeyTask(run: (task: Task) => void) {
    const task = taskById(detailTaskId) ?? (cursorId && listedIds().includes(cursorId) ? taskById(cursorId) : undefined);
    if (task) run(task);
  }

  /** An open task's current step owns the check, so x finishes that first, or that step's own current step. */
  function check(task: Task) {
    if (task.status !== 'pending') return;
    const first = currentStep(stepsOf(task, tasks));
    if (!first) return actions.toggle(task);
    let step = first;
    const seen = new Set<string>([task.id]);
    for (let next: Task | undefined = first; next && !seen.has(next.id); next = currentStep(stepsOf(next, tasks))) {
      seen.add(next.id);
      step = next;
    }
    actions.completeStep(step.id);
  }

  const setQuery = (next: TaskQuery) => dispatch({ type: 'SET_FILTER_DRAFT', query: draftFor(next, current) });
  const setText = (text: string) => setQuery(changedQuery(query, { text: text === '' ? undefined : text }));

  function toggleGrouping() {
    if (taskLayout === 'timeline') return;
    const next = grouping === 'project' ? 'date' : 'project';
    // A saved filter keeps its own grouping.
    if (saved) {
      if (!current.problem) setQuery(changedQuery(query, { group: next }));
      return;
    }
    saveGrouping(next);
    dispatch({ type: 'SET_GROUPING', grouping: next });
  }

  useShortcuts([
    { keys: 'j', run: () => moveCursor(1) },
    { keys: 'k', run: () => moveCursor(-1) },
    { keys: 'x', run: () => onKeyTask(check) },
    { keys: 'f', run: () => onKeyTask(task => { if (task.status === 'pending') actions.toggleFocus(task); }) },
    { keys: 'd', run: () => onKeyTask(task => { if (task.status === 'pending') setDeferId(task.id); }) },
    { keys: 'r', run: () => onKeyTask(task => { if (task.status === 'pending') actions.remind(task.id); }) },
    { keys: 'e', run: () => onKeyTask(task => actions.edit(task.id)) },
    { keys: 'o', run: () => onKeyTask(task => openTask(task.id)) },
    { keys: 'p', run: toggleGrouping },
    { keys: '/', run: () => filterRef.current?.focus() },
  ]);

  useEffect(() => {
    if (!cursorId) return;
    const at = listedIds().indexOf(cursorId);
    if (at < 0) return;
    cursorIndex.current = at;
    listRef.current?.querySelectorAll('[data-task-id]')[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [cursorId]);

  useEffect(() => {
    if (!detailTaskId) return undefined;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      closeDetail();
    }
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [detailTaskId, closeDetail]);

  async function chooseDefer(id: TaskId, choice: DeferInput) {
    setDeferId(null);
    await deferTaskAction(id, choice, { apiBase: state.apiBase, authToken: state.authToken }, dispatch);
  }

  const Layout = LAYOUTS[taskLayout];
  return (
    <div className="tasks-view">
      <div className="tasks-main">
        {project && <ProjectHeader key={project.id} project={project} nowIso={nowIso} />}
        {saved && <FilterHeader key={saved.id} filter={saved} current={current} nowIso={nowIso} />}
        {!current.problem && <div className="tasks-toolbar">
          {!whole && taskLayout === 'outline' && <ScopeTabs items={items} done={done} tasks={tasks} filter={filter} grouping={grouping} />}
          {taskLayout !== 'timeline' && (
            <button className={`scope-chip${grouping === 'project' ? ' active' : ''}`} aria-pressed={grouping === 'project'} onClick={toggleGrouping}>By project</button>
          )}
          <div className="toolbar-gap" />
          {!saved && isWorthSaving(filter.query) && <button className="scope-chip" onClick={() => setNaming({ ...withProject(filter.query, projectId), group: grouping })}>Save filter</button>}
          <FilterMenu query={query} inProject={projectId !== null} onChange={setQuery} />
          <input
            ref={filterRef}
            className="filter-input"
            type="search"
            placeholder="Filter tasks"
            aria-label="Filter tasks"
            maxLength={QUERY_TEXT_MAX}
            value={query.text ?? ''}
            onChange={event => setText(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') { setText(''); event.currentTarget.blur(); } }}
          />
        </div>}
        {whole && !current.problem && taskLayout === 'timeline' && offDay > 0 && (
          <p className="filter-note">{count(offDay, 'task')} it finds {offDay === 1 ? 'is' : 'are'} finished or put off, so not on the timeline.</p>
        )}
        <div className="tasks-list" ref={listRef}>
          {current.problem ? <EmptyState message="Nothing to show." />
            : <Layout items={items} done={done} filter={filter} whole={whole} grouping={grouping} nowIso={nowIso} cursorId={cursorId} actions={actions} />}
        </div>
      </div>
      <Details task={taskById(detailTaskId)} docked={docked} actions={actions} onClose={closeDetail} />
      {naming && <FilterDialog target={{ save: naming }} onClose={() => setNaming(null)} />}
      {deferTask && (
        <DeferMenu
          taskTitle={deferTask.title}
          onChoose={choice => void chooseDefer(deferTask.id, choice)}
          onCancel={() => setDeferId(null)}
        />
      )}
      {reminding && remindTask && (
        <ReminderDialog key={reminding.reminderId ?? 'new'} task={remindTask} reminder={remindReminder} onClose={closeReminder} />
      )}
    </div>
  );
}
