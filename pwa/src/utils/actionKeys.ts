import type { TaskFlowActionId } from './taskFlow';

/** The bare key that runs each task action where keyboard shortcuts are live. */
export const ACTION_KEYS: Partial<Record<TaskFlowActionId, string>> = {
  complete: 'x',
  focus: 'f',
  unfocus: 'f',
  defer: 'd',
  edit: 'e',
  reopen: 'x',
};
