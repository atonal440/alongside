import { useEffect } from 'react';
import * as v from 'valibot';
import { parseSchema } from '@shared/parse';
import { useAppState } from './useAppState';
import type { AppState } from '../context/reducer';
import { loadView } from '../sync/view';

const HistoryStateSchema = v.object({
  view: v.picklist(['suggest', 'all', 'routines', 'settings']),
  detailId: v.nullable(v.string()),
  editId: v.nullable(v.string()),
});

export type HistoryState = v.InferOutput<typeof HistoryStateSchema>;

export function parseHistoryState(raw: unknown): HistoryState | null {
  const parsed = parseSchema(HistoryStateSchema, raw);
  return parsed.ok ? parsed.value : null;
}

export function pushNav(state: HistoryState) {
  history.pushState(state, '');
}

export function replaceNav(state: HistoryState) {
  history.replaceState(state, '');
}

export function useHistory() {
  const { state, dispatch } = useAppState();

  useEffect(() => {
    if (!parseHistoryState(history.state)) {
      history.replaceState(
        { view: state.currentView, detailId: state.detailTaskId, editId: state.editingTaskId } satisfies HistoryState,
        '',
      );
    }
  }, [state.currentView, state.detailTaskId, state.editingTaskId]);

  useEffect(() => {
    async function handlePopState(e: PopStateEvent) {
      const s = parseHistoryState(e.state);
      if (!s) return;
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
