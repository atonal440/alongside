import { useReducer, type ReactNode } from 'react';
import { render } from '@testing-library/react';
import { AppContext } from '../../src/context/AppContext';
import { reducer, type AppState } from '../../src/context/reducer';

const DEFAULT_STATE: AppState = {
  tasks: [],
  projects: [],
  links: [],
  duties: [],
  reminders: [],
  tags: [], filters: [],
  planningZone: null,
  calendar: null,
  calendarNotice: null,
  currentView: 'tasks',
  taskLayout: 'outline',
  taskGrouping: 'date',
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
  apiBase: 'http://test.example',
  authToken: 'test-token',
};

export function renderWithState(
  ui: ReactNode,
  initialState: Partial<AppState> = {},
) {
  const state: AppState = { ...DEFAULT_STATE, ...initialState };

  function Wrapper({ children }: { children: ReactNode }) {
    const [s, dispatch] = useReducer(reducer, state);
    return (
      <AppContext.Provider value={{ state: s, dispatch }}>
        {children}
      </AppContext.Provider>
    );
  }

  return render(ui, { wrapper: Wrapper });
}
