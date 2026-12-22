import { useMemo, useRef, useState, type FormEvent } from 'react';
import { archivedBy } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { openProjects } from '../../domain/projects';
import { captureTask, describeRoutine, readRepeat } from '../../quickadd/capture';
import { SYNC_TEXT } from './syncText';

/** The one bar every view shares: menu, and the box that turns typed text into a task. */
export function TopBar({ onMenu, menuOpen }: { onMenu: () => void; menuOpen: boolean }) {
  const { state, dispatch } = useAppState();
  const [draft, setDraft] = useState('');
  /** The repeat in this text is to be left in the title of a plain task. */
  const [asTask, setAsTask] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const sync = state.apiBase && state.authToken ? state.syncStatus : 'logged-out';

  // What is added while looking at a project goes in it, but nothing new goes in an archived one.
  const project = state.currentView === 'tasks' ? state.projects.find(p => p.id === state.selectedProjectId) : undefined;
  const archived = project !== undefined && archivedBy(state.projects).has(project.id);
  const target = archived ? undefined : project;

  const names = useMemo(() => ({ projects: openProjects(state.projects), tags: state.tags }), [state.projects, state.tags]);
  const routine = useMemo(() => {
    const repeat = readRepeat(draft.trim(), undefined, undefined, names);
    return repeat.kind === 'routine' ? repeat.routine : null;
  }, [draft, names]);

  function change(text: string) {
    setDraft(text);
    if (text.trim() === '') setAsTask(false);
  }

  function toggleAsTask() {
    setAsTask(!asTask);
    // Enter has to add the text next, not press this button again.
    box.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !captureTask(text, config, dispatch, { projectId: target?.id ?? null, asTask, names }).accepted) return;
    change('');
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
          ref={box}
          className="capture-input"
          type="text"
          value={draft}
          onChange={event => change(event.target.value)}
          onKeyUp={event => { if (event.key === 'Escape') event.currentTarget.blur(); }}
          placeholder={target ? `Add a task to ${target.title}...` : 'Add a task...'}
          aria-label="Add a task"
          aria-describedby={routine ? 'capture-preview' : undefined}
        />
        <span className="kbd capture-hint" aria-hidden="true">c</span>
        {routine && (
          <div className="capture-preview">
            <span id="capture-preview">{asTask ? 'Adds a plain task with the repeat left in its title' : <>Adds the routine <b>{routine.title}</b> · {describeRoutine(routine)}</>}</span>
            <button type="button" onClick={toggleAsTask}>{asTask ? 'Make it a routine' : 'Keep as a task'}</button>
          </div>
        )}
      </form>
      <span className={`sync-dot ${sync}`} role="img" aria-label={SYNC_TEXT[sync]} title={SYNC_TEXT[sync]} />
    </header>
  );
}
