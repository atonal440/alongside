import { useState, type FormEvent } from 'react';
import { archivedBy } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { captureTask } from '../../quickadd/capture';
import { SYNC_TEXT } from './syncText';

/** The one bar every view shares: menu, and the box that turns typed text into a task. */
export function TopBar({ onMenu, menuOpen }: { onMenu: () => void; menuOpen: boolean }) {
  const { state, dispatch } = useAppState();
  const [draft, setDraft] = useState('');
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const sync = state.apiBase && state.authToken ? state.syncStatus : 'logged-out';

  // What is added while looking at a project goes in it, but nothing new goes in an archived one.
  const project = state.currentView === 'tasks' ? state.projects.find(p => p.id === state.selectedProjectId) : undefined;
  const archived = project !== undefined && archivedBy(state.projects).has(project.id);
  const target = archived ? undefined : project;

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !captureTask(text, config, dispatch, target?.id).accepted) return;
    setDraft('');
    if (archived) dispatch({ type: 'SET_TOAST', message: 'Added with no project, because this one is archived.' });
  }

  return (
    <header className="top-bar">
      <button className="menu-button" onClick={onMenu} aria-label="Menu" aria-haspopup="dialog" aria-expanded={menuOpen}>
        <span aria-hidden="true" />
      </button>
      <form className="capture" onSubmit={submit}>
        <span className="capture-icon" aria-hidden="true">+</span>
        <input
          className="capture-input"
          type="text"
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyUp={event => { if (event.key === 'Escape') event.currentTarget.blur(); }}
          placeholder={target ? `Add a task to ${target.title}...` : 'Add a task...'}
          aria-label="Add a task"
        />
        <span className="kbd capture-hint" aria-hidden="true">c</span>
      </form>
      <span className={`sync-dot ${sync}`} role="img" aria-label={SYNC_TEXT[sync]} title={SYNC_TEXT[sync]} />
    </header>
  );
}
