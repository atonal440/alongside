export type { Task, Project, TaskLink, ActionLog, Duty, Reminder, Tag, SavedFilter } from './schema';

import type { Task, Project } from './schema';

export type TaskCreate = Pick<Task, 'title'> &
  Partial<Pick<Task, 'notes' | 'due_date' | 'due_all_day' | 'recurrence' | 'task_type' | 'project_id' | 'kickoff_note'>>;

export type TaskUpdate = Partial<Pick<Task,
  'title' | 'notes' | 'due_date' | 'due_all_day' | 'recurrence' | 'task_type' | 'project_id' |
  'kickoff_note' | 'session_log' | 'status' | 'defer_until' | 'defer_kind' | 'focused_until'>>;

export type ProjectCreate = Pick<Project, 'title'>;
export type ProjectUpdate = Partial<Pick<Project, 'title' | 'status'>>;
