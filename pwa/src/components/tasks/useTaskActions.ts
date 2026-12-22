import type { TaskId } from '@shared/parse';
import { archivedBy } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { pushNav } from '../../hooks/useHistory';
import {
  addStepAction,
  completeTaskAction,
  deferTaskAction,
  detachStepAction,
  dismissReminderAction,
  focusTaskAction,
  moveStepAction,
  reopenTaskAction,
  resumeReminderAction,
  unfocusTaskAction,
  updateTaskAction,
} from '../../context/actions';
import { dueMove, moveRefusal } from '../../domain/board';
import { isFocused } from '../../utils/design';
import type { TaskActions } from './types';

/** The one set of task actions every layout and the details share. TasksView supplies the ones that are about its own screen. */
export function useTaskActions(screen: Pick<TaskActions, 'open' | 'defer' | 'remind'>): TaskActions {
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
      pushNav({ view: state.currentView, projectId: state.selectedProjectId, filterId: state.openFilterId, detailId: state.detailTaskId, editId: id });
    },
    dismissReminder: id => void dismissReminderAction(id, config, dispatch),
    resumeReminder: id => void resumeReminderAction(id, config, dispatch),
    putInSomeday: id => void deferTaskAction(id, { kind: 'someday' }, config, dispatch),
    addStep: (parentId, title) => void addStepAction(parentId, title, config, dispatch),
    moveStep: (id, by) => void moveStepAction(id, by, config, dispatch),
    detachStep: id => void detachStepAction(id, config, dispatch),
    moveToProject(task, projectId) {
      if (projectId && archivedBy(state.projects).has(projectId)) {
        dispatch({ type: 'SET_TOAST', message: 'That project is archived. Reopen it first.' });
        return;
      }
      void updateTaskAction(task.id, { project_id: projectId }, config, dispatch);
    },
    moveToDay(task, day) {
      const refusal = moveRefusal(task, day, state.tasks, new Date().toISOString());
      if (refusal) {
        dispatch({ type: 'SET_TOAST', message: refusal });
        return;
      }
      const patch = dueMove(task, day);
      if (patch) void updateTaskAction(task.id, patch, config, dispatch);
    },
  };
}
