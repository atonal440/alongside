import { useEffect } from 'react';
import * as v from 'valibot';
import { parseSchema } from '@shared/parse';
import { useAppState } from './useAppState';
import type { AppState } from '../context/reducer';
import { loadView } from '../sync/view';

const HistoryStateSchema = v.object({
  view: v.picklist(['tasks', 'routines', 'tags', 'settings']),
  /** The project the task list is narrowed to. */
  projectId: v.nullable(v.string()),
  /** The saved filter that is open. Entries from before there were any have none. */
  filterId: v.optional(v.nullable(v.string()), null),
  detailId: v.nullable(v.string()),
  editId: v.nullable(v.string()),
});

export type HistoryState = v.InferOutput<typeof HistoryStateSchema>;

export function parseHistoryState(raw: unknown): HistoryState | null {
  const parsed = parseSchema(HistoryStateSchema, raw);
  return parsed.ok ? parsed.value : null;
}

/** Add a step for the back button, unless it would lead to where the app already is. */
export function pushNav(state: HistoryState) {
  const at = parseHistoryState(history.state);
  if (at && at.view === state.view && at.projectId === state.projectId && at.filterId === state.filterId && at.detailId === state.detailId && at.editId === state.editId) return;
  history.pushState(state, '');
}

export function replaceNav(state: HistoryState) {
  history.replaceState(state, '');
}

/**
 * Record open details. Moving from one task to another reuses the entry, so there is never more than
 * one between the list and the details, and `closeDetailNav` can step back over it.
 */
export function openDetailNav(id: string, place: Pick<HistoryState, 'projectId' | 'filterId'>) {
  const nav = parseHistoryState(history.state)?.detailId ? replaceNav : pushNav;
  nav({ view: 'tasks', ...place, detailId: id, editId: null });
}

export function closeDetailNav() {
  if (parseHistoryState(history.state)?.detailId) history.back();
}

export function useHistory() {
  const { state, dispatch } = useAppState();

  // A reload keeps the browser's entry but starts the app on the task list, so make the entry say so.
  useEffect(() => replaceNav({ view: 'tasks', projectId: null, filterId: null, detailId: null, editId: null }), []);

  useEffect(() => {
    async function handlePopState(e: PopStateEvent) {
      const s = parseHistoryState(e.state);
      if (!s) return;
      dispatch({ type: 'SET_PLACE', projectId: s.projectId, filterId: s.filterId });
      dispatch({ type: 'SET_VIEW', view: s.view satisfies AppState['currentView'] });
      if (s.editId || s.detailId) {
        const { tasks } = await loadView(state.apiBase);
        const taskIds = new Set<string>(tasks.map(t => t.id));
        if (s.editId && taskIds.has(s.editId)) {
          dispatch({ type: 'SET_EDITING', id: s.editId });
          dispatch({ type: 'SET_DETAIL', id: null });
        } else if (s.detailId && taskIds.has(s.detailId)) {
          dispatch({ type: 'SET_DETAIL', id: s.detailId });
          dispatch({ type: 'SET_EDITING', id: null });
        } else {
          dispatch({ type: 'SET_EDITING', id: null });
          dispatch({ type: 'SET_DETAIL', id: null });
        }
      } else {
        dispatch({ type: 'SET_EDITING', id: null });
        dispatch({ type: 'SET_DETAIL', id: null });
      }
    }

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [dispatch, state.apiBase]);
}
