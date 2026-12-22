import type { Timezone } from '@shared/parse';
import type { Task, Project, TaskLink, Duty, Reminder, SavedFilter, Tag } from '../types';
import { NO_PLANNING_FILTER, type PlanningFilter } from '../domain/planning';
import { loadGrouping, loadLayout, type OutlineScope, type TaskGrouping, type TaskLayout } from '../domain/layout';

export interface AppState {
  tasks: Task[];
  projects: Project[];
  links: TaskLink[];
  duties: Duty[];
  reminders: Reminder[];
  tags: Tag[];
  /** Saved filters, unordered. */
  filters: SavedFilter[];
  /** The workspace's time zone, or null until it is set. */
  planningZone: Timezone | null;
  currentView: 'tasks' | 'routines' | 'tags' | 'settings';
  /** How the tasks view is arranged (outline, columns, timeline). */
  taskLayout: TaskLayout;
  /** What the outline and columns are grouped by. */
  taskGrouping: TaskGrouping;
  outlineScope: OutlineScope;
  /** The day (YYYY-MM-DD) open in the timeline; null follows today. */
  timelineDay: string | null;
  /** The text in the task filter. */
  taskQuery: string;
  /** The tags, priorities and estimate the task list is narrowed to. */
  planningFilter: PlanningFilter;
  /** The task the keyboard cursor is on. */
  cursorTaskId: string | null;
  selectedProjectId: string | null;
  editingTaskId: string | null;
  detailTaskId: string | null;
  /** The routine open in the Routines view. */
  selectedRoutineId: string | null;
  syncStatus: 'idle' | 'syncing' | 'online' | 'offline';
  toastMessage: string | null;
  apiBase: string;
  authToken: string;
}

export type AppAction =
  | { type: 'SET_DATA'; tasks: Task[]; projects: Project[]; links: TaskLink[]; duties: Duty[]; reminders: Reminder[]; tags: Tag[]; filters: SavedFilter[]; planningZone: Timezone | null }
  | { type: 'SET_VIEW'; view: AppState['currentView'] }
  | { type: 'SET_PROJECT_FILTER'; id: string | null }
  | { type: 'SET_EDITING'; id: string | null }
  | { type: 'SET_DETAIL'; id: string | null }
  | { type: 'SET_ROUTINE'; id: string | null }
  | { type: 'SET_LAYOUT'; layout: TaskLayout }
  | { type: 'SET_GROUPING'; grouping: TaskGrouping }
  | { type: 'SET_OUTLINE_SCOPE'; scope: OutlineScope }
  | { type: 'SET_TIMELINE_DAY'; day: string | null }
  | { type: 'SET_TASK_QUERY'; query: string }
  | { type: 'SET_PLANNING_FILTER'; filter: PlanningFilter }
  | { type: 'SET_CURSOR'; id: string | null }
  | { type: 'SET_SYNC_STATUS'; status: AppState['syncStatus'] }
  | { type: 'SET_TOAST'; message: string | null }
  | { type: 'SET_CONFIG'; apiBase: string; authToken: string }
  | { type: 'LOG_OUT' };

const LOGGED_OUT_KEY = 'alongside_logged_out';

function getDefaultApiBase(): string {
  if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
    return 'http://localhost:8787';
  }
  return '';
}

export function getInitialState(): AppState {
  const loggedOut = localStorage.getItem(LOGGED_OUT_KEY) === 'true';
  const apiBase = loggedOut ? '' : (localStorage.getItem('alongside_api') ?? getDefaultApiBase());
  const authToken = loggedOut ? '' : (localStorage.getItem('alongside_token') || 'dev-token-change-me');
  return {
    tasks: [],
    projects: [],
    links: [],
    duties: [],
    reminders: [],
    tags: [],
    filters: [],
    planningZone: null,
    currentView: 'tasks',
    taskLayout: loadLayout(),
    taskGrouping: loadGrouping(),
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
    apiBase,
    authToken,
  };
}

export function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_DATA':
      return { ...state, tasks: action.tasks, projects: action.projects, links: action.links, duties: action.duties, reminders: action.reminders, tags: action.tags, filters: action.filters, planningZone: action.planningZone };

    case 'SET_VIEW':
      return { ...state, currentView: action.view, editingTaskId: null, detailTaskId: null };

    case 'SET_PROJECT_FILTER':
      return { ...state, selectedProjectId: action.id, detailTaskId: null };

    case 'SET_EDITING':
      return { ...state, editingTaskId: action.id };

    case 'SET_DETAIL':
      // The cursor goes where the details go, and stays there when they close.
      return { ...state, detailTaskId: action.id, cursorTaskId: action.id ?? state.cursorTaskId };

    case 'SET_ROUTINE':
      return { ...state, selectedRoutineId: action.id };

    case 'SET_LAYOUT':
      return { ...state, taskLayout: action.layout };

    case 'SET_GROUPING':
      return { ...state, taskGrouping: action.grouping };

    case 'SET_OUTLINE_SCOPE':
      return { ...state, outlineScope: action.scope };

    case 'SET_TIMELINE_DAY':
      return { ...state, timelineDay: action.day };

    case 'SET_TASK_QUERY':
      return { ...state, taskQuery: action.query };

    case 'SET_PLANNING_FILTER':
      return { ...state, planningFilter: action.filter };

    case 'SET_CURSOR':
      return { ...state, cursorTaskId: action.id };

    case 'SET_SYNC_STATUS':
      return state.syncStatus === action.status ? state : { ...state, syncStatus: action.status };

    case 'SET_TOAST':
      return { ...state, toastMessage: action.message };

    case 'SET_CONFIG':
      return { ...state, apiBase: action.apiBase, authToken: action.authToken };

    case 'LOG_OUT':
      return {
        ...state,
        tasks: [],
        projects: [],
        links: [],
        duties: [],
        reminders: [],
        tags: [],
        filters: [],
        planningZone: null,
        currentView: 'tasks',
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
        toastMessage: 'Logged out',
        apiBase: '',
        authToken: '',
      };
  }
}
