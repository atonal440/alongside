import type { ReminderId, TaskId } from '@shared/parse';
import type { BoardFilter, BoardItem } from '../../domain/board';
import type { Task } from '../../types';

/** What a layout can do to a task. TasksView supplies one set, so every layout behaves the same. */
export interface TaskActions {
  /** Show a task's details (a pane beside the list, or a sheet over it). */
  open: (id: string) => void;
  /** Complete a task, or reopen it when it is done. */
  toggle: (task: Task) => void;
  completeStep: (id: TaskId) => void;
  edit: (id: string) => void;
  toggleFocus: (task: Task) => void;
  /** Ask when to bring a task back. */
  defer: (id: TaskId) => void;
  /** Set a reminder on a task, or change the one named. */
  remind: (id: TaskId, reminderId?: ReminderId) => void;
  dismissReminder: (id: ReminderId) => void;
  resumeReminder: (id: ReminderId) => void;
  putInSomeday: (id: TaskId) => void;
  /** Move a task's due date to a calendar day (`null` clears it). */
  moveToDay: (task: Task, day: string | null) => void;
}

export interface LayoutProps {
  /** Open tasks. */
  items: BoardItem[];
  done: BoardItem[];
  /** What `items` was narrowed by, for layouts that show more than tasks. */
  filter: BoardFilter;
  nowIso: string;
  /** The task the keyboard cursor is on. */
  cursorId: string | null;
  actions: TaskActions;
}
