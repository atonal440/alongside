import { useEffect, useMemo, useRef, useState } from 'react';
import { subtreeIds } from '@shared/hierarchy';
import { archivedBy, createReadinessIndex, isReadyIndexed } from '@shared/readiness';
import { reopenProjectAction } from '../../context/actions';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { useNavigate } from '../../hooks/useNavigate';
import { TASK_LAYOUTS, LAYOUT_LABELS, type TaskLayout } from '../../domain/layout';
import { logOut } from '../../domain/session';
import { projectColor } from '../../utils/design';
import { SYNC_TEXT } from './syncText';
import type { AppState } from '../../context/reducer';

interface Props {
  onClose: () => void;
  onShowHelp: () => void;
}

/** Layout, destinations and projects: out of the way until asked for. */
export function MenuDrawer({ onClose, onShowHelp }: Props) {
  const { state, dispatch } = useAppState();
  const { goTo, showLayout } = useNavigate();
  const nowIso = useNow();
  const configured = Boolean(state.apiBase && state.authToken);
  const sync = configured ? state.syncStatus : 'logged-out';
  const [showArchived, setShowArchived] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => closeRef.current?.focus(), []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const projectCounts = useMemo(() => {
    const index = createReadinessIndex(state.tasks, state.links, state.projects);
    const own = new Map<string, number>();
    for (const task of state.tasks) {
      if (task.project_id && isReadyIndexed(task, index, nowIso)) own.set(task.project_id, (own.get(task.project_id) ?? 0) + 1);
    }
    // Choosing a project shows its subprojects' tasks too, so they count.
    return new Map<string, number>(state.projects.map(({ id }) => [id, [...subtreeIds(state.projects, id)].reduce((sum, at) => sum + (own.get(at) ?? 0), 0)]));
  }, [state.tasks, state.links, state.projects, nowIso]);

  const { open, archived } = useMemo(() => {
    const hidden = archivedBy(state.projects);
    return {
      open: state.projects.filter(p => !hidden.has(p.id)),
      // One under another archived project comes back only with that, so it waits its turn.
      archived: state.projects.filter(p => p.status === 'archived' && !hidden.has(p.parent_id ?? '')),
    };
  }, [state.projects]);

  function go(view: AppState['currentView'], projectId?: string) {
    goTo(view, projectId);
    onClose();
  }

  function chooseLayout(layout: TaskLayout) {
    showLayout(layout);
    onClose();
  }

  const onTasks = state.currentView === 'tasks';
  return (
    <div className="menu-scrim" onClick={onClose}>
      <div className="menu-drawer" role="dialog" aria-modal="true" aria-label="Menu" onClick={event => event.stopPropagation()}>
        <div className="menu-head">
          <div className="menu-logo">Along<span>side</span></div>
          <button ref={closeRef} className="menu-close" onClick={onClose} aria-label="Close menu">Close</button>
        </div>

        <div className="menu-section">
          <div className="menu-label">Tasks as</div>
          {TASK_LAYOUTS.map(layout => (
            <button
              key={layout}
              className={`menu-item${onTasks && state.taskLayout === layout ? ' active' : ''}`}
              aria-pressed={onTasks && state.taskLayout === layout}
              onClick={() => chooseLayout(layout)}
            >
              <span className="menu-item-title">{LAYOUT_LABELS[layout].title}</span>
              <span className="menu-item-hint">{LAYOUT_LABELS[layout].hint}</span>
            </button>
          ))}
        </div>

        <div className="menu-section">
          <div className="menu-label">Go to</div>
          <button className={`menu-item${state.currentView === 'routines' ? ' active' : ''}`} onClick={() => go('routines')}>
            <span className="menu-item-title">Routines</span>
          </button>
          <button className={`menu-item${state.currentView === 'settings' ? ' active' : ''}`} onClick={() => go('settings')}>
            <span className="menu-item-title">Settings</span>
          </button>
        </div>

        <div className="menu-section menu-projects">
          <div className="menu-label">Projects</div>
          <button className={`menu-item${onTasks && !state.selectedProjectId ? ' active' : ''}`} onClick={() => go('tasks')}>
            <span className="menu-item-title">All projects</span>
          </button>
          {state.projects.length === 0 && <div className="menu-empty">No projects yet</div>}
          {open.map(project => (
            <button
              key={project.id}
              className={`menu-item${onTasks && state.selectedProjectId === project.id ? ' active' : ''}`}
              onClick={() => go('tasks', project.id)}
            >
              <span className="dot" style={{ background: projectColor(project.id) }} />
              <span className="menu-item-title">{project.title}</span>
              <span className="menu-count">{projectCounts.get(project.id) ?? 0}</span>
            </button>
          ))}
          {archived.length > 0 && (
            <button className="menu-item" aria-expanded={showArchived} onClick={() => setShowArchived(v => !v)}>
              <span className="menu-item-title quiet">Archived</span>
              <span className="menu-count">{archived.length}</span>
            </button>
          )}
          {showArchived && archived.map(project => (
            <div key={project.id} className="menu-archived">
              <button className={`menu-item${onTasks && state.selectedProjectId === project.id ? ' active' : ''}`} onClick={() => go('tasks', project.id)}>
                <span className="dot" style={{ background: projectColor(project.id) }} />
                <span className="menu-item-title quiet">{project.title}</span>
              </button>
              <button
                className="menu-reopen"
                aria-label={`Reopen ${project.title}`}
                onClick={() => void reopenProjectAction(project.id, { apiBase: state.apiBase, authToken: state.authToken }, dispatch)}
              >
                Reopen
              </button>
            </div>
          ))}
        </div>

        <div className="menu-foot">
          <button className="menu-item" onClick={() => { onClose(); onShowHelp(); }}>
            <span className="menu-item-title">Keyboard shortcuts</span>
            <span className="kbd" aria-hidden="true">?</span>
          </button>
          <div className={`menu-sync ${sync}`}>
            <span>{SYNC_TEXT[sync]}</span>
            {configured && <button className="menu-logout" onClick={() => void logOut(dispatch)}>Log out</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
