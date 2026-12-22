import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { archivedBy } from '@shared/readiness';
import { readStoredQuery } from '@shared/taskQuery';
import { reopenProjectAction } from '../../context/actions';
import { useAppState } from '../../hooks/useAppState';
import { useNavigate } from '../../hooks/useNavigate';
import { useNow } from '../../hooks/useNow';
import { buildBoard, buildDone } from '../../domain/board';
import { sortedFilters } from '../../domain/filters';
import { loadFolded, saveFolded, TASK_LAYOUTS, LAYOUT_LABELS, type TaskLayout } from '../../domain/layout';
import { openCounts, projectTree, type ProjectNode } from '../../domain/projects';
import { logOut } from '../../domain/session';
import { projectColor } from '../../utils/design';
import { SYNC_TEXT } from './syncText';
import type { AppState } from '../../context/reducer';

interface Props {
  onClose: () => void;
  onShowHelp: () => void;
  onNewProject: () => void;
}

/** Layout, destinations and projects: out of the way until asked for. */
export function MenuDrawer({ onClose, onShowHelp, onNewProject }: Props) {
  const { state, dispatch } = useAppState();
  const { goTo, openFilter, showLayout } = useNavigate();
  const configured = Boolean(state.apiBase && state.authToken);
  const sync = configured ? state.syncStatus : 'logged-out';
  const [folded, setFolded] = useState(loadFolded);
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

  const { open, archived, counts } = useMemo(() => {
    const hidden = archivedBy(state.projects);
    const visible = state.projects.filter(p => !hidden.has(p.id));
    return {
      open: projectTree(visible),
      counts: openCounts(visible, state.tasks),
      // One under another archived project comes back only with that, so it waits its turn.
      archived: state.projects.filter(p => p.status === 'archived' && !hidden.has(p.parent_id ?? '')),
    };
  }, [state.projects, state.tasks]);

  const nowIso = useNow();
  const filters = useMemo(() => {
    const { tasks, links, projects, tags } = state;
    return sortedFilters(state.filters).map(filter => {
      const query = readStoredQuery(filter.query_json);
      if (!query.ok) return { filter, found: null };
      const board = { query: query.value, projectId: null, projects, tags };
      return { filter, found: buildBoard(tasks, links, nowIso, board).length + (query.value.show ? buildDone(tasks, links, nowIso, board).length : 0) };
    });
  }, [state, nowIso]);

  const onTasks = state.currentView === 'tasks';

  function go(view: AppState['currentView'], projectId?: string) {
    goTo(view, projectId);
    onClose();
  }

  function toggleFold(id: string) {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    saveFolded(next);
    setFolded(next);
  }

  const projectRow = ({ project, depth, children }: ProjectNode): JSX.Element => {
    const shut = folded.has(project.id);
    return (
      <Fragment key={project.id}>
        <div className="menu-project" style={{ paddingLeft: depth * 16 }}>
          {children.length > 0 ? (
            <button className={`row-caret${shut ? '' : ' open'}`} aria-expanded={!shut} aria-label={`Subprojects of ${project.title}`} onClick={() => toggleFold(project.id)} />
          ) : <span className="row-caret" aria-hidden="true" />}
          <button className={`menu-item${onTasks && state.selectedProjectId === project.id ? ' active' : ''}`} onClick={() => go('tasks', project.id)}>
            <span className="dot" style={{ background: projectColor(project.id) }} />
            <span className="menu-item-title">{project.title}</span>
            <span className="menu-count" title="Open tasks">{counts.get(project.id) ?? 0}</span>
          </button>
        </div>
        {!shut && children.map(projectRow)}
      </Fragment>
    );
  };

  function chooseLayout(layout: TaskLayout) {
    showLayout(layout);
    onClose();
  }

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
          <button className={`menu-item${state.currentView === 'tags' ? ' active' : ''}`} onClick={() => go('tags')}>
            <span className="menu-item-title">Tags</span>
          </button>
          <button className={`menu-item${state.currentView === 'settings' ? ' active' : ''}`} onClick={() => go('settings')}>
            <span className="menu-item-title">Settings</span>
          </button>
        </div>

        {filters.length > 0 && (
          <div className="menu-section">
            <div className="menu-label">Saved filters</div>
            {filters.map(({ filter, found }) => (
              <button key={filter.id} className={`menu-item${onTasks && state.openFilterId === filter.id ? ' active' : ''}`} onClick={() => { openFilter(filter.id); onClose(); }}>
                <span className="menu-item-title">{filter.title}</span>
                {found === null ? <span className="menu-item-hint">Can’t be read</span> : <span className="menu-count" title="Tasks it finds">{found}</span>}
              </button>
            ))}
          </div>
        )}

        <div className="menu-section menu-projects">
          <div className="menu-label">Projects<button className="menu-new" onClick={onNewProject}>New project</button></div>
          <button className={`menu-item${onTasks && !state.selectedProjectId && !state.openFilterId ? ' active' : ''}`} onClick={() => go('tasks')}>
            <span className="menu-item-title">All projects</span>
          </button>
          {state.projects.length === 0 && <div className="menu-empty">No projects yet</div>}
          {open.map(projectRow)}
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
