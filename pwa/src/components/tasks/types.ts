import type { NonEmptyString, ProjectId, ReminderId, TaskId } from '@shared/parse';
import type { BoardFilter, BoardItem } from '../../domain/board';
import type { TaskGrouping } from '../../domain/layout';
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
  addStep: (parentId: TaskId, title: NonEmptyString<200>) => void;
  /** Move a step up (-1) or down (1) one place. */
  moveStep: (id: TaskId, by: 1 | -1) => void;
  /** Make a step a task of its own. */
  detachStep: (id: TaskId) => void;
  /** Put a task, with its steps, in a project (`null` for none). */
  moveToProject: (task: Task, projectId: ProjectId | null) => void;
  /** Move a task's due date to a calendar day (`null` clears it). */
  moveToDay: (task: Task, day: string | null) => void;
}

export interface LayoutProps {
  /** Open tasks. */
  items: BoardItem[];
  done: BoardItem[];
  /** What `items` was narrowed by, for layouts that show more than tasks. */
  filter: BoardFilter;
  /** List all of it, rather than a tab at a time: a filter says what to show. */
  whole: boolean;
  grouping: TaskGrouping;
  nowIso: string;
  /** The task the keyboard cursor is on. */
  cursorId: string | null;
  actions: TaskActions;
}
