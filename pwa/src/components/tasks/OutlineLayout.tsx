import { useAppState } from '../../hooks/useAppState';
import { BUCKETS, isSearching, projectSections, type BoardFilter, type BoardItem, type Bucket } from '../../domain/board';
import type { OutlineScope, TaskGrouping } from '../../domain/layout';
import { EmptyState } from '../common/EmptyState';
import { TaskRow } from './TaskRow';
import type { LayoutProps } from './types';
import type { Task } from '../../types';

const SCOPES: { id: OutlineScope; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'today', label: 'Today' },
  { id: 'deferred', label: 'Deferred' },
  { id: 'done', label: 'Done' },
];

/** What is listed: one of the tabs, or everything a filter finds. */
type Listed = OutlineScope | 'whole';

const SCOPE_BUCKETS: Record<Exclude<Listed, 'done'>, readonly Bucket[]> = {
  whole: BUCKETS,
  open: ['overdue', 'today', 'week', 'later', 'undated'],
  today: ['overdue', 'today'],
  deferred: ['deferred', 'someday'],
};

const GROUP_LABELS: Record<Bucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  week: 'This week',
  later: 'Later',
  undated: 'No date',
  deferred: 'Deferred',
  someday: 'Someday',
};

const EMPTY: Record<OutlineScope, string> = {
  open: 'All clear. Add a task above.',
  today: 'Nothing due today.',
  deferred: 'Nothing deferred.',
  done: 'Nothing done yet.',
};

interface Group {
  key: string;
  label: string;
  late?: boolean;
  items: BoardItem[];
}

export interface OutlineItems {
  items: BoardItem[];
  done: BoardItem[];
  tasks: readonly Task[];
  filter: BoardFilter;
  grouping: TaskGrouping;
}

/**
 * By date, what is in focus comes first, whatever its date; then the scope's buckets in order. By project, a section for
 * each one that has something in this scope. Finished tasks are always one list, after the others when all is listed.
 */
function groupsFor(scope: Listed, listed: OutlineItems): Group[] {
  const { items, done, tasks, filter, grouping } = listed;
  if (scope === 'whole' && done.length > 0) return [...groupsFor(scope, { ...listed, done: [] }), ...groupsFor('done', listed)];
  if (scope === 'done') return [{ key: 'done', label: 'Done', items: done }];
  const focusFirst = scope !== 'deferred';
  if (grouping === 'project') {
    const inScope = items.filter(item => SCOPE_BUCKETS[scope].includes(item.bucket) || (focusFirst && item.focused));
    return projectSections(inScope, tasks, filter).map(section => ({ key: section.projectId ?? '', label: section.title, items: section.items }));
  }
  const groups: Group[] = SCOPE_BUCKETS[scope].map(bucket => ({
    key: bucket,
    label: GROUP_LABELS[bucket],
    late: bucket === 'overdue',
    items: items.filter(item => item.bucket === bucket && !(focusFirst && item.focused)),
  }));
  if (focusFirst) groups.unshift({ key: 'focus', label: 'In focus', items: items.filter(item => item.focused) });
  return groups.filter(group => group.items.length > 0);
}

export function ScopeTabs(listed: OutlineItems) {
  const { state, dispatch } = useAppState();
  const count = (scope: OutlineScope) => groupsFor(scope, listed).reduce((sum, group) => sum + group.items.length, 0);
  return (
    <div className="scope-bar" role="group" aria-label="Show">
      {SCOPES.map(({ id, label }) => (
        <button
          key={id}
          aria-pressed={state.outlineScope === id}
          className={`scope-chip${state.outlineScope === id ? ' active' : ''}`}
          onClick={() => dispatch({ type: 'SET_OUTLINE_SCOPE', scope: id })}
        >
          {label}
          <span className="scope-count">{count(id)}</span>
        </button>
      ))}
    </div>
  );
}

/** The densest layout: one line per task, grouped by when it is due or by project. Details open in the pane beside it. */
export function OutlineLayout({ items, done, filter, whole, grouping, nowIso, cursorId, actions }: LayoutProps) {
  const { state: { outlineScope, tasks } } = useAppState();
  const scope = whole ? 'whole' : outlineScope;
  const byProject = grouping === 'project' && scope !== 'done';
  const groups = groupsFor(scope, { items, done, tasks, filter, grouping });
  if (groups.every(group => group.items.length === 0)) return <EmptyState message={whole || isSearching(filter) ? 'Nothing here matches the filter.' : EMPTY[outlineScope]} />;
  return (
    <div className={`outline${byProject ? ' by-project' : ''}`}>
      {groups.map(group => (
        <section key={group.key} aria-label={group.label}>
          <h2 className={`group-label${group.late ? ' late' : ''}`}>{group.label}<span>{group.items.length}</span></h2>
          {group.items.map(item => (
            <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} />
          ))}
        </section>
      ))}
    </div>
  );
}
