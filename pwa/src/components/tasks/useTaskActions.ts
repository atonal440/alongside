import type { TaskId } from '@shared/parse';
import { isAvailable } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { pushNav } from '../../hooks/useHistory';
import {
  completeTaskAction,
  deferTaskAction,
  focusTaskAction,
  reopenTaskAction,
  unfocusTaskAction,
  updateTaskAction,
} from '../../context/actions';
import { dueMove } from '../../domain/board';
import { isFocused } from '../../utils/design';
import type { TaskActions } from './types';

/** The one set of task actions every layout and the details share. TasksView supplies the two that are about its own screen. */
export function useTaskActions(screen: Pick<TaskActions, 'open' | 'defer'>): TaskActions {
  const { state, dispatch } = useAppState();
  const config = { apiBase: state.apiBase, authToken: state.authToken };

  async function complete(id: TaskId) {
    const message = await completeTaskAction(id, config, dispatch);
    if (message) dispatch({ type: 'SET_TOAST', message });
  }

  return {
    ...screen,
    toggle: task => void (task.status === 'done' ? reopenTaskAction(task.id, config, dispatch) : complete(task.id)),
    completeStep: id => void complete(id),
    toggleFocus: task => void (isFocused(task) ? unfocusTaskAction : focusTaskAction)(task.id, config, dispatch),
    edit(id) {
      dispatch({ type: 'SET_EDITING', id });
      pushNav({ view: state.currentView, detailId: state.detailTaskId, editId: id });
    },
    putInSomeday: id => void deferTaskAction(id, { kind: 'someday' }, config, dispatch),
    moveToDay(task, day) {
      // A due date can't bring back a task whose opening date is still ahead, and the PWA can't edit that date.
      if (!isAvailable(task, new Date().toISOString(), state.tasks)) {
        dispatch({ type: 'SET_TOAST', message: `"${task.title}" hasn't opened yet, so it stays deferred.` });
        return;
      }
      const patch = dueMove(task, day);
      if (patch) void updateTaskAction(task.id, patch, config, dispatch);
    },
  };
}
