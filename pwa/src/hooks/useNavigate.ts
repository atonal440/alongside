import { useAppState } from './useAppState';
import { pushNav } from './useHistory';
import { saveLayout, type TaskLayout } from '../domain/layout';
import type { AppState } from '../context/reducer';

/** Moving between views. Each move closes open details and adds one step to the back button. */
export function useNavigate() {
  const { state, dispatch } = useAppState();

  function goTo(view: AppState['currentView'], projectId: string | null = null) {
    dispatch({ type: 'SET_PROJECT_FILTER', id: projectId });
    dispatch({ type: 'SET_VIEW', view });
    pushNav({ view, detailId: null, editId: null });
  }

  /** Show tasks in this layout and remember it on this device. The project filter carries over. */
  function showLayout(layout: TaskLayout) {
    saveLayout(layout);
    dispatch({ type: 'SET_LAYOUT', layout });
    goTo('tasks', state.selectedProjectId);
  }

  return { goTo, showLayout };
}
