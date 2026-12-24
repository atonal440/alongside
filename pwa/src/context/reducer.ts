import type { Timezone } from '@shared/parse';
import type { Task, Project, TaskLink, Duty, Reminder, SavedFilter, Tag } from '../types';
import type { CalendarView } from '@shared/calendar';
import type { TaskQuery } from '@shared/taskQuery';
import { settledDraft } from '../domain/filters';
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
  /** Google Calendar as the server last sent it. Null until it is read once. */
  calendar: CalendarView | null;
  /** What came of the last thing done to the calendar's settings, shown in Settings until the view changes. */
  calendarNotice: string | null;
  currentView: 'tasks' | 'routines' | 'tags' | 'settings';
  /** How the tasks view is arranged (outline, columns, timeline). */
  taskLayout: TaskLayout;
  /** What the outline and columns are grouped by. */
  taskGrouping: TaskGrouping;
  outlineScope: OutlineScope;
  /** The day (YYYY-MM-DD) open in the timeline; null follows today. */
  timelineDay: string | null;
  /** The saved filter that is open; `selectedProjectId` is null meanwhile. */
  openFilterId: string | null;
  /** What the task list is narrowed to besides a project: a filter of its own, or changes to the open saved one. See `currentFilter`. */
  filterDraft: TaskQuery | null;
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
  /** `apiBase`: the server it came from. An answer that arrives after logging out is dropped. */
  | { type: 'SET_CALENDAR'; apiBase: string; view: CalendarView }
  | { type: 'SET_CALENDAR_NOTICE'; notice: string | null }
  | { type: 'SET_VIEW'; view: AppState['currentView'] }
  /** Look at one project, one saved filter, or everything. */
  | { type: 'SET_PLACE'; projectId: string | null; filterId: string | null }
  | { type: 'SET_EDITING'; id: string | null }
  | { type: 'SET_DETAIL'; id: string | null }
  | { type: 'SET_ROUTINE'; id: string | null }
  | { type: 'SET_LAYOUT'; layout: TaskLayout }
  | { type: 'SET_GROUPING'; grouping: TaskGrouping }
  | { type: 'SET_OUTLINE_SCOPE'; scope: OutlineScope }
  | { type: 'SET_TIMELINE_DAY'; day: string | null }
  | { type: 'SET_FILTER_DRAFT'; query: TaskQuery | null }
  /** This draft is saved. One changed meanwhile stays. */
  | { type: 'DROP_FILTER_DRAFT'; saved: TaskQuery | null }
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
    calendar: null,
    calendarNotice: null,
    currentView: 'tasks',
    taskLayout: loadLayout(),
    taskGrouping: loadGrouping(),
    outlineScope: 'open',
    timelineDay: null,
    openFilterId: null,
    filterDraft: null,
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
    case 'SET_DATA': {
      const open = (filters: readonly SavedFilter[]) => filters.find(filter => filter.id === state.openFilterId);
      return { ...state, filterDraft: settledDraft(state.filterDraft, open(state.filters), open(action.filters)), tasks: action.tasks, projects: action.projects, links: action.links, duties: action.duties, reminders: action.reminders, tags: action.tags, filters: action.filters, planningZone: action.planningZone };
    }

    case 'SET_CALENDAR':
      return action.apiBase === state.apiBase ? { ...state, calendar: action.view } : state;

    case 'SET_CALENDAR_NOTICE':
      return { ...state, calendarNotice: action.notice };

    case 'SET_VIEW':
      return { ...state, currentView: action.view, calendarNotice: null, editingTaskId: null, detailTaskId: null };

    case 'SET_PLACE':
      return {
        ...state, selectedProjectId: action.projectId, openFilterId: action.filterId, detailTaskId: null,
        // A filter of its own carries over from project to project. Changes to a saved one belong to that one.
        filterDraft: action.filterId === state.openFilterId ? state.filterDraft : null,
      };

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

    case 'SET_FILTER_DRAFT':
      return { ...state, filterDraft: action.query };

    case 'DROP_FILTER_DRAFT':
      return state.filterDraft === action.saved ? { ...state, filterDraft: null } : state;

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
        calendar: null,
        calendarNotice: null,
        currentView: 'tasks',
        outlineScope: 'open',
        timelineDay: null,
        openFilterId: null,
        filterDraft: null,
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
