import { useCallback, useState } from 'react';
import { nonEmptyStringSchema, parseSchema, type ProjectId } from '@shared/parse';
import { archivedBy } from '@shared/readiness';
import { PROJECT_TITLE_MAX } from '@shared/wire/rows';
import {
  archiveProjectAction, createProjectAction, deleteProjectAction, reopenProjectAction, updateProjectAction, type ProjectChanges,
} from '../../context/actions';
import { namedByLine } from '../../domain/filters';
import { affectedBy, parentChoices, subprojectsOf, type Affected } from '../../domain/projects';
import { useAppState } from '../../hooks/useAppState';
import { useNavigate } from '../../hooks/useNavigate';
import { useNow } from '../../hooks/useNow';
import { count } from '../../utils/count';
import { Dialog } from '../common/Dialog';
import type { Project } from '../../types';

interface Props {
  /** The project to change, or null for a new one. */
  project: Project | null;
  /** Where a new project starts out. */
  parentId?: ProjectId | null;
  onClose: () => void;
}

type Step = 'edit' | 'archive' | 'delete';

/** Create a project, or rename, move, archive or delete one. */
export function ProjectDialog({ project, parentId = null, onClose }: Props) {
  const { state, dispatch } = useAppState();
  const { projects } = state;
  const { goTo } = useNavigate();
  const nowIso = useNow();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  /** What the dialog opened on. Changes are measured from here, not from the live project, which a sync can move meanwhile. */
  const [opened] = useState(() => {
    // Archived ones are not on offer in the order, so the next one that shows is what this is before.
    const siblings = project ? subprojectsOf(projects, project.parent_id).filter(p => p.id === project.id || !archivedBy(projects).has(p.id)) : [];
    return {
      title: project?.title ?? '',
      parentId: project ? project.parent_id : parentId,
      beforeId: project ? siblings[siblings.findIndex(p => p.id === project.id) + 1]?.id ?? null : null,
    };
  });
  const [step, setStep] = useState<Step>('edit');
  const [title, setTitle] = useState(opened.title);
  const [chosenParent, setInside] = useState<ProjectId | null>(opened.parentId);
  const [before, setBefore] = useState<ProjectId | null>(opened.beforeId);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);

  const hidden = archivedBy(projects);
  const parsed = parseSchema(nonEmptyStringSchema(PROJECT_TITLE_MAX), title.trim());
  const choices = parentChoices(projects, project?.id ?? null);
  // A sync can delete the chosen one meanwhile. Then there is no place to save until another is chosen.
  const parent = projects.find(p => p.id === chosenParent);
  const inside = parent?.id ?? null;
  // One that is hidden, or full, is not on offer, but a project already in it can stay.
  const missing = parent && !choices.some(node => node.project.id === parent.id) ? parent : null;
  const gone = chosenParent !== inside;
  const siblings = project && !gone && !(inside && hidden.has(inside)) ? subprojectsOf(projects, inside).filter(p => p.id !== project.id && !hidden.has(p.id)) : [];
  const beforeId = siblings.some(p => p.id === before) ? before : null;
  const moved = project !== null && !gone && (inside !== opened.parentId || (before !== opened.beforeId && siblings.length > 0));
  const renamed = parsed.ok && parsed.value !== opened.title.trim();

  const canSave = !busy && parsed.ok && (project ? renamed || moved : !gone);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch {
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
      setBusy(false);
      return;
    }
    onClose();
  }

  function save() {
    if (!canSave) return;
    if (!project) {
      void run(async () => goTo('tasks', await createProjectAction(parsed.value, inside, config, dispatch)));
      return;
    }
    const changes: ProjectChanges = { ...(renamed ? { title: parsed.value } : {}), ...(moved ? { place: { parentId: inside, beforeId } } : {}) };
    void run(() => updateProjectAction(project.id, changes, config, dispatch));
  }

  if (project && step !== 'edit') {
    const deleting = step === 'delete';
    const affected = affectedBy(project.id, step, state, nowIso);
    const lines = deleting ? deleteLines(affected, hidden.has(project.id), namedByLine(project.id, state.filters)) : archiveLines(affected);
    const confirm = () => run(async () => {
      if (!deleting) await archiveProjectAction(project.id, config, dispatch);
      else if (await deleteProjectAction(project.id, config, dispatch)) goTo('tasks', project.parent_id);
    });
    return (
      <Dialog label={`${deleting ? 'Delete' : 'Archive'} ${project.title}`} onClose={close}>
        <div className="defer-menu-title">{deleting ? 'Delete' : 'Archive'} "{project.title}"?</div>
        <ul className="dialog-lines">{lines.map(line => <li key={line}>{line}</li>)}</ul>
        <div className="edit-actions">
          <button className="btn-cancel" disabled={busy} onClick={() => setStep('edit')}>Back</button>
          <button className={deleting ? 'btn-delete' : 'btn-save'} disabled={busy || (deleting && affected.subprojects > 0)} onClick={() => void confirm()}>
            {deleting ? 'Delete' : 'Archive'}
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog label={project ? `Edit ${project.title}` : 'New project'} onClose={close}>
      <div className="defer-menu-title">{project ? 'Edit project' : 'New project'}</div>
      <form className="dialog-form" onSubmit={event => { event.preventDefault(); save(); }}>
        <label>
          Name
          <input type="text" value={title} maxLength={PROJECT_TITLE_MAX} autoFocus onChange={event => setTitle(event.target.value)} />
        </label>
        <label>
          Inside
          <select value={chosenParent ?? ''} onChange={event => { setInside(projects.find(p => p.id === event.target.value)?.id ?? null); setBefore(null); }}>
            <option value="">Nothing (top level)</option>
            {gone && <option value={chosenParent ?? ''}>A project that was deleted</option>}
            {missing && <option value={missing.id}>{missing.title}</option>}
            {choices.map(({ project: choice, depth }) => <option key={choice.id} value={choice.id}>{'\u00a0\u00a0\u00a0'.repeat(depth)}{choice.title}</option>)}
          </select>
        </label>
        {siblings.length > 0 && (
          <label>
            Order
            <select value={beforeId ?? ''} onChange={event => setBefore(siblings.find(p => p.id === event.target.value)?.id ?? null)}>
              {siblings.map(p => <option key={p.id} value={p.id}>Before {p.title}</option>)}
              <option value="">Last</option>
            </select>
          </label>
        )}
        {project && (
          <div className="dialog-more">
            {project.status === 'archived'
              ? <button type="button" className="btn-skip" disabled={busy} onClick={() => void run(() => reopenProjectAction(project.id, config, dispatch))}>Reopen</button>
              : <button type="button" className="btn-skip" onClick={() => setStep('archive')}>Archive...</button>}
            <button type="button" className="btn-delete" onClick={() => setStep('delete')}>Delete...</button>
          </div>
        )}
        <div className="edit-actions">
          <button type="button" className="btn-cancel" onClick={close}>Cancel</button>
          <button type="submit" className="btn-save" disabled={!canSave}>{project ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function archiveLines({ subprojects, open, activeRoutines, reminders, waiting }: Affected): string[] {
  const it = subprojects > 0 ? `It, ${count(subprojects, 'subproject')} and ` : 'It and ';
  return [
    `${it}${count(open, 'open task')} leave your lists. Reopening it brings everything back.`,
    ...(activeRoutines > 0 ? [`${count(activeRoutines, 'routine')} will make no tasks until then.`] : []),
    ...(reminders > 0 ? [`${count(reminders, 'reminder')} on those tasks will still ring.`] : []),
    ...(waiting > 0 ? [`${count(waiting, 'task')} elsewhere will still wait on them.`] : []),
  ];
}

function deleteLines({ subprojects, open, tasks, routines, activeRoutines }: Affected, isHidden: boolean, named: readonly string[]): string[] {
  if (subprojects > 0) return [`It has ${count(subprojects, 'subproject')}. Move or delete ${subprojects === 1 ? 'that' : 'those'} first.`];
  const kept = [...(tasks > 0 ? [count(tasks, 'task')] : []), ...(routines > 0 ? [count(routines, 'routine')] : [])];
  return [
    kept.length > 0 ? `Its ${kept.join(' and ')} ${tasks + routines === 1 ? 'stays' : 'stay'}, with no project.` : 'It is empty.',
    ...(isHidden && open > 0 ? [`${count(open, 'open task')} will be back in your lists.`] : []),
    ...(isHidden && activeRoutines > 0 ? [`${count(activeRoutines, 'active routine')} will be paused.`] : []),
    ...named,
    "This can't be undone.",
  ];
}
