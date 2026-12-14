import { useMemo } from 'react';
import { createReadinessIndex, isReadyIndexed } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { pushNav } from '../../hooks/useHistory';
import { projectColor } from '../../utils/design';
import type { AppState } from '../../context/reducer';
import { idbClearPendingOps } from '../../idb/pendingOps';
import { idbClearLandedOps } from '../../idb/landedOps';
import { idbClearRetainedOps } from '../../idb/retainedOps';
import { idbClearCanonical } from '../../idb/canonical';
import { RetainedOps } from './RetainedOps';
import { resetPullCache } from '../../sync/pull';

const VIEWS: { id: AppState['currentView']; label: string }[] = [
  { id: 'suggest', label: 'Today' },
  { id: 'all', label: 'All Tasks' },
  { id: 'routines', label: 'Routines' },
  { id: 'settings', label: 'Settings' },
];

async function clearLocalAppData(): Promise<void> {
  await Promise.all([
    idbClearPendingOps(),
    idbClearLandedOps(),
    idbClearRetainedOps(),
    idbClearCanonical().finally(resetPullCache),
  ]);
}

function clearCredentials() {
  localStorage.removeItem('alongside_api');
  localStorage.removeItem('alongside_token');
  localStorage.removeItem('alongside_session');
  localStorage.setItem('alongside_logged_out', 'true');
}

export function Sidebar({ onShowHelp }: { onShowHelp?: () => void } = {}) {
  const { state, dispatch } = useAppState();
  const isConfigured = Boolean(state.apiBase && state.authToken);
  const now = useNow();

  const { readyCount, projectCounts } = useMemo(() => {
    const index = createReadinessIndex(state.tasks, state.links);
    const counts = new Map<string, number>();
    let ready = 0;
    for (const task of state.tasks) {
      if (!isReadyIndexed(task, index, now)) continue;
      ready += 1;
      if (task.project_id) counts.set(task.project_id, (counts.get(task.project_id) ?? 0) + 1);
    }
    return { readyCount: ready, projectCounts: counts };
  }, [state.tasks, state.links, now]);

  function navigate(view: AppState['currentView']) {
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view });
    pushNav({ view, detailId: null, editId: null });
  }

  function openProject(projectId: string) {
    dispatch({ type: 'SET_PROJECT_FILTER', id: projectId });
    dispatch({ type: 'SET_VIEW', view: 'all' });
    pushNav({ view: 'all', detailId: null, editId: null });
  }

  function footerText(): string {
    if (!isConfigured) return 'Logged out';
    switch (state.syncStatus) {
      case 'offline': return 'Worker unreachable - changes saved locally';
      case 'syncing': return 'Syncing...';
      case 'online': return 'Synced';
      case 'idle': return 'Ready to sync';
    }
  }

  async function handleLogout() {
    try {
      await clearLocalAppData();
    } catch {
      dispatch({ type: 'SET_TOAST', message: 'Could not clear local data. Log out was cancelled.' });
      return;
    }
    clearCredentials();
    dispatch({ type: 'LOG_OUT' });
    pushNav({ view: 'suggest', detailId: null, editId: null });
  }

  return (
    <aside className="sidebar" aria-label="Primary">
      <div className="sidebar-logo">Along<span>side</span></div>

      <div className="sidebar-section">
        <div className="sidebar-label">Work</div>
        {VIEWS.map(view => (
          <button
            key={view.id}
            className={`sidebar-item${state.currentView === view.id && !state.selectedProjectId ? ' active' : ''}`}
            onClick={() => navigate(view.id)}
          >
            <span className="sidebar-dot" style={{ background: view.id === 'suggest' ? 'var(--peach)' : 'var(--on-nav-muted)' }} />
            <span>{view.label}</span>
            {view.id === 'suggest' && <span className="sidebar-count">{readyCount}</span>}
          </button>
        ))}
      </div>

      <div className="sidebar-section sidebar-projects">
        <div className="sidebar-label">Projects</div>
        {state.projects.length === 0 ? (
          <div className="sidebar-empty">No projects yet</div>
        ) : (
          state.projects.slice(0, 8).map(project => (
            <button
              key={project.id}
              className={`sidebar-item${state.selectedProjectId === project.id ? ' active' : ''}`}
              onClick={() => openProject(project.id)}
            >
              <span className="sidebar-dot" style={{ background: projectColor(project.id) }} />
              <span className="sidebar-title">{project.title}</span>
              <span className="sidebar-count">{projectCounts.get(project.id) ?? 0}</span>
            </button>
          ))
        )}
      </div>

      <RetainedOps />

      {onShowHelp && (
        <button className="sidebar-item sidebar-shortcuts-button" onClick={onShowHelp}>
          <span>Keyboard shortcuts</span>
          <span className="kbd" aria-hidden="true">?</span>
        </button>
      )}

      <div className={`sidebar-footer ${isConfigured ? state.syncStatus : 'logged-out'}`}>
        <div className="sidebar-footer-status">
          <span className="session-dot" />
          <span>{footerText()}</span>
        </div>
        {isConfigured && (
          <button className="sidebar-logout" onClick={handleLogout}>
            Log out
          </button>
        )}
      </div>
    </aside>
  );
}

export function CompactNavigation() {
  const { state, dispatch } = useAppState();
  const isConfigured = Boolean(state.apiBase && state.authToken);

  function navigate(view: AppState['currentView']) {
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view });
    pushNav({ view, detailId: null, editId: null });
  }

  async function handleLogout() {
    try {
      await clearLocalAppData();
    } catch {
      dispatch({ type: 'SET_TOAST', message: 'Could not clear local data. Log out was cancelled.' });
      return;
    }
    clearCredentials();
    dispatch({ type: 'LOG_OUT' });
    pushNav({ view: 'suggest', detailId: null, editId: null });
  }

  function startCapture() {
    const focusInput = () => document.querySelector<HTMLInputElement>('.search-input, .list-search-input')?.focus();
    window.scrollTo({ top: 0 });
    if (document.querySelector('.search-input, .list-search-input')) {
      focusInput();
      return;
    }
    dispatch({ type: 'SET_DETAIL', id: null });
    dispatch({ type: 'SET_EDITING', id: null });
    navigate('suggest');
    setTimeout(focusInput, 50);
  }

  return (
    <>
      <div className="compact-top">
        <div className="compact-logo">Along<span>side</span></div>
        {isConfigured && (
          <button className="compact-logout" onClick={handleLogout}>Log out</button>
        )}
      </div>
      <nav className="compact-nav" aria-label="Primary">
        {VIEWS.map(view => (
          <button
            key={view.id}
            className={`compact-nav-item${state.currentView === view.id && !state.selectedProjectId ? ' active' : ''}`}
            onClick={() => navigate(view.id)}
          >
            <span>{view.id === 'all' ? 'All' : view.label}</span>
          </button>
        ))}
      </nav>
      <button className="compact-fab" onClick={startCapture} aria-label="Add a task">+</button>
    </>
  );
}
