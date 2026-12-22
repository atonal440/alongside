import { NO_PLANNING_FILTER } from '../../src/domain/planning';
import { describe, test, expect } from 'vitest';
import { reducer } from '../../src/context/reducer';
import type { AppState } from '../../src/context/reducer';
import { makeTask, makeLink, makeProject } from '../helpers/fixtures';

function baseState(): AppState {
  return {
    tasks: [],
    projects: [],
    links: [],
    duties: [], reminders: [], tags: [], filters: [], planningZone: null,
    currentView: 'tasks',
    taskLayout: 'outline',
    taskGrouping: 'date',
    outlineScope: 'open',
    timelineDay: null,
  taskQuery: '',
  planningFilter: NO_PLANNING_FILTER,
  cursorTaskId: null,
    selectedProjectId: null,
    editingTaskId: null,
    detailTaskId: null,
    selectedRoutineId: null,
    syncStatus: 'idle',
    toastMessage: null,
    apiBase: 'http://localhost:8787',
    authToken: 'dev-token',
  };
}

describe('SET_VIEW', () => {
  test('standard view names pass through', () => {
    const state = reducer(baseState(), { type: 'SET_VIEW', view: 'routines' });
    expect(state.currentView).toBe('routines');
  });

  test('clears editingTaskId and detailTaskId', () => {
    const start = { ...baseState(), editingTaskId: 't_1', detailTaskId: 't_2' };
    const state = reducer(start, { type: 'SET_VIEW', view: 'tasks' });
    expect(state.editingTaskId).toBeNull();
    expect(state.detailTaskId).toBeNull();
  });
});

describe('SET_LAYOUT', () => {
  test('switches the task layout and leaves the view alone', () => {
    const state = reducer(baseState(), { type: 'SET_LAYOUT', layout: 'timeline' });
    expect(state.taskLayout).toBe('timeline');
    expect(state.currentView).toBe('tasks');
  });
});

describe('SET_SYNC_STATUS', () => {
  test('returns the same state reference when status is unchanged', () => {
    const start = baseState();
    expect(reducer(start, { type: 'SET_SYNC_STATUS', status: 'idle' })).toBe(start);
  });
});

describe('LOG_OUT', () => {
  test('clears tasks, projects, links', () => {
    const start = {
      ...baseState(),
      tasks: [makeTask()],
      projects: [makeProject()],
      links: [makeLink()],
    };
    const state = reducer(start, { type: 'LOG_OUT' });
    expect(state.tasks).toHaveLength(0);
    expect(state.projects).toHaveLength(0);
    expect(state.links).toHaveLength(0);
  });

  test('clears apiBase and authToken', () => {
    const state = reducer(baseState(), { type: 'LOG_OUT' });
    expect(state.apiBase).toBe('');
    expect(state.authToken).toBe('');
  });

  test('sets toastMessage to "Logged out"', () => {
    const state = reducer(baseState(), { type: 'LOG_OUT' });
    expect(state.toastMessage).toBe('Logged out');
  });

  test('resets view to tasks', () => {
    const start = { ...baseState(), currentView: 'routines' as const };
    const state = reducer(start, { type: 'LOG_OUT' });
    expect(state.currentView).toBe('tasks');
  });
});
