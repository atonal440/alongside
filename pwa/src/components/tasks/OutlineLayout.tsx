import { useAppState } from '../../hooks/useAppState';
import { isSearching, type BoardItem, type Bucket } from '../../domain/board';
import type { OutlineScope } from '../../domain/layout';
import { EmptyState } from '../common/EmptyState';
import { TaskRow } from './TaskRow';
import type { LayoutProps } from './types';

const SCOPES: { id: OutlineScope; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'today', label: 'Today' },
  { id: 'deferred', label: 'Deferred' },
  { id: 'done', label: 'Done' },
];

const SCOPE_BUCKETS: Record<Exclude<OutlineScope, 'done'>, readonly Bucket[]> = {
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
  label: string;
  late?: boolean;
  items: BoardItem[];
}

/** What is in focus comes first, whatever its date; then the scope's buckets in order. */
function groupsFor(scope: OutlineScope, items: BoardItem[], done: BoardItem[]): Group[] {
  if (scope === 'done') return [{ label: 'Done', items: done }];
  const focusFirst = scope !== 'deferred';
  const groups: Group[] = SCOPE_BUCKETS[scope].map(bucket => ({
    label: GROUP_LABELS[bucket],
    late: bucket === 'overdue',
    items: items.filter(item => item.bucket === bucket && !(focusFirst && item.focused)),
  }));
  if (focusFirst) groups.unshift({ label: 'In focus', items: items.filter(item => item.focused) });
  return groups.filter(group => group.items.length > 0);
}

export function ScopeTabs({ items, done }: { items: BoardItem[]; done: BoardItem[] }) {
  const { state, dispatch } = useAppState();
  const count = (scope: OutlineScope) => groupsFor(scope, items, done).reduce((sum, group) => sum + group.items.length, 0);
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

/** The densest layout: one line per task, grouped by when it is due. Details open in the pane beside it. */
export function OutlineLayout({ items, done, filter, nowIso, cursorId, actions }: LayoutProps) {
  const { state: { outlineScope } } = useAppState();
  const groups = groupsFor(outlineScope, items, done);
  if (groups.every(group => group.items.length === 0)) return <EmptyState message={isSearching(filter) ? 'Nothing here matches the filter.' : EMPTY[outlineScope]} />;
  return (
    <div className="outline">
      {groups.map(group => (
        <section key={group.label} aria-label={group.label}>
          <h2 className={`group-label${group.late ? ' late' : ''}`}>{group.label}<span>{group.items.length}</span></h2>
          {group.items.map(item => (
            <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} />
          ))}
        </section>
      ))}
    </div>
  );
}
