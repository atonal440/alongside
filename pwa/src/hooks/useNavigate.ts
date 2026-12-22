import { useAppState } from './useAppState';
import { closeDetailNav, pushNav } from './useHistory';
import { saveLayout, type TaskLayout } from '../domain/layout';
import type { AppState } from '../context/reducer';

/** Moving between views. Each move closes open details and adds one step to the back button. */
export function useNavigate() {
  const { state, dispatch } = useAppState();

  function move(view: AppState['currentView'], projectId: string | null, filterId: string | null) {
    dispatch({ type: 'SET_PLACE', projectId, filterId });
    dispatch({ type: 'SET_VIEW', view });
    pushNav({ view, projectId, filterId, detailId: null, editId: null });
  }

  const goTo = (view: AppState['currentView'], projectId: string | null = null) => move(view, projectId, null);
  const openFilter = (id: string) => move('tasks', null, id);

  /** Show tasks in this layout and remember it on this device. The project or saved filter that is open carries over. */
  function showLayout(layout: TaskLayout) {
    saveLayout(layout);
    dispatch({ type: 'SET_LAYOUT', layout });
    // The layout is a way of looking at the tasks, not a place, so switching it is not a step for the back button.
    if (state.currentView === 'tasks' && !state.editingTaskId) {
      dispatch({ type: 'SET_DETAIL', id: null });
      closeDetailNav();
    } else move('tasks', state.selectedProjectId, state.openFilterId);
  }

  return { goTo, openFilter, showLayout };
}
