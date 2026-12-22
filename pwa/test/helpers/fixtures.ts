import type { Brand } from '@shared/brand';
import type { Task, Project, SavedFilter, TaskLink } from '@shared/types';
import { EMPTY_PLANNING_FIELDS } from '@shared/wire/rows';

type Unbrand<T> =
  T extends Brand<string, never> ? string
  : T extends Brand<number, never> ? number
  : T;

export type FixtureOverrides<T> = { [K in keyof T]?: Unbrand<T[K]> };

export function makeTask(overrides: FixtureOverrides<Task> = {}): Task {
  return {
    id: 't_test1',
    title: 'Test task',
    notes: null,
    status: 'pending',
    due_date: null,
    due_all_day: true,
    recurrence: null,
    created_at: '2026-06-09T10:00:00.000Z',
    updated_at: '2026-06-09T10:00:00.000Z',
    defer_until: null,
    defer_kind: 'none',
    task_type: 'action',
    project_id: null,
    kickoff_note: null,
    session_log: null,
    focused_until: null,
    duty_id: null,
    occurrence_at: null,
    available_from: null,
    deadline: null, parent_id: null, position: null, ...EMPTY_PLANNING_FIELDS,
    ...overrides,
  } as Task;
}

export function makeProject(overrides: FixtureOverrides<Project> = {}): Project {
  return {
    id: 'p_test1',
    title: 'Test project',
    notes: null,
    kickoff_note: null,
    status: 'active',
    parent_id: null,
    position: null,
    created_at: '2026-06-09T10:00:00.000Z',
    updated_at: '2026-06-09T10:00:00.000Z',
    ...overrides,
  } as Project;
}

export function makeLink(overrides: FixtureOverrides<TaskLink> = {}): TaskLink {
  return {
    from_task_id: 't_from1',
    to_task_id: 't_to001',
    link_type: 'blocks',
    ...overrides,
  } as TaskLink;
}

export function makeFilter(overrides: FixtureOverrides<SavedFilter> = {}): SavedFilter {
  return {
    id: 'f_test1',
    title: 'Test filter',
    position: null,
    query_json: '{"version":1}',
    created_at: '2026-06-09T10:00:00.000Z',
    updated_at: '2026-06-09T10:00:00.000Z',
    ...overrides,
  } as SavedFilter;
}
