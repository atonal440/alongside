import { useState } from 'react';
import { runTaskQuery } from '@shared/taskQuery';
import { updateFilterAction } from '../../context/actions';
import { describeQuery, tidyQuery, withoutMissing, type CurrentFilter } from '../../domain/filters';
import { useAppState } from '../../hooks/useAppState';
import { useNavigate } from '../../hooks/useNavigate';
import { localDateOf } from '../../utils/design';
import { FilterDialog } from './FilterDialog';
import type { SavedFilter } from '../../types';

const UNREADABLE = {
  newer: 'This was saved by a newer version of Alongside. Reload the app to use it.',
  unreadable: 'This filter can’t be read. Delete it and save it again.',
};

/** The saved filter the tasks are narrowed to: what it finds, what is wrong with it, and what can be done to it. */
export function FilterHeader({ filter, current, nowIso }: { filter: SavedFilter; current: CurrentFilter; nowIso: string }) {
  const { state, dispatch } = useAppState();
  const { projects, tags } = state;
  const { goTo } = useNavigate();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const { problem, changed } = current;
  const query = current.query && tidyQuery(current.query);

  // Over no tasks, only for what it says about deleted projects and tags.
  const check = query && runTaskQuery(query, { tasks: [], links: [], projects, tags }, { now: nowIso, dayOf: localDateOf });
  const missing = check !== null && check.missing.projects.length + check.missing.tags.length > 0;

  async function save() {
    if (!query) return;
    setSaving(true);
    try {
      const saved = await updateFilterAction(filter.id, { query }, { apiBase: state.apiBase, authToken: state.authToken }, dispatch);
      if (saved) dispatch({ type: 'DROP_FILTER_DRAFT', saved: state.filterDraft });
    } catch {
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <header className="project-header">
      <div className="project-heading">
        <nav className="project-path" aria-label="Filter path"><button onClick={() => goTo('tasks')}>All</button></nav>
        <h1 className="project-title">{filter.title}</h1>
        <div className="project-buttons">
          {changed && <button disabled={saving} onClick={() => dispatch({ type: 'SET_FILTER_DRAFT', query: null })}>Discard changes</button>}
          {changed && <button className="primary" disabled={saving} onClick={() => void save()}>Save changes</button>}
          <button onClick={() => setEditing(true)} aria-label={`${problem ? 'Delete' : 'Edit'} filter ${filter.title}`}>{problem ? 'Delete...' : 'Edit'}</button>
        </div>
      </div>
      {query && <p className="project-facts">{describeQuery(query, projects, tags).map((condition, i) => <span key={i}>{condition}</span>)}</p>}
      {problem && <p className="project-archived" role="status">{UNREADABLE[problem]}</p>}
      {query && missing && (
        <p className="project-archived" role="status">
          <span>{check.needsEdit
            ? 'It leaves out a project or tag that was deleted, so it finds nothing until that is removed.'
            : 'It names a project or tag that was deleted.'}</span>
          <button onClick={() => dispatch({ type: 'SET_FILTER_DRAFT', query: withoutMissing(query, projects, tags) })}>Remove it from the filter</button>
        </p>
      )}
      {editing && <FilterDialog target={{ edit: filter }} onClose={() => setEditing(false)} />}
    </header>
  );
}
