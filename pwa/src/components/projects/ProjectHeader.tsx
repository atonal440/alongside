import { useMemo, useState } from 'react';
import { MAX_PROJECT_DEPTH, subtreeIds } from '@shared/hierarchy';
import { projectFacts, projectPath } from '@shared/projects';
import { archivedBy } from '@shared/readiness';
import { reopenProjectAction } from '../../context/actions';
import { dayName, formatDay, todayKey } from '../../domain/board';
import { openCounts, openProjects, subprojectsOf } from '../../domain/projects';
import { useAppState } from '../../hooks/useAppState';
import { useNavigate } from '../../hooks/useNavigate';
import { count } from '../../utils/count';
import { localDateOf, projectColor } from '../../utils/design';
import { ProjectDialog } from './ProjectDialog';
import type { Project } from '../../types';

/** The project the tasks are narrowed to: where it sits, what is in it, and what can be done to it. */
export function ProjectHeader({ project, nowIso }: { project: Project; nowIso: string }) {
  const { state, dispatch } = useAppState();
  const { tasks, projects, duties } = state;
  const { goTo } = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'add' | null>(null);

  const view = useMemo(() => {
    const hiddenBy = projects.find(p => p.id === archivedBy(projects).get(project.id));
    // What the list below shows: an open project without its archived parts, or all of an archived one.
    const shown = hiddenBy ? projects : openProjects(projects);
    const scope = subtreeIds(shown, project.id);
    const inside = (row: { project_id: string | null }) => row.project_id !== null && scope.has(row.project_id);
    return {
      above: projectPath(projects, project.id).slice(0, -1),
      hiddenBy,
      children: subprojectsOf(shown, project.id),
      counts: openCounts(shown, tasks),
      facts: projectFacts(tasks.filter(inside), { now: nowIso, dayOf: localDateOf }),
      routines: duties.filter(d => inside(d) && d.status !== 'ended'),
    };
  }, [projects, tasks, duties, project.id, nowIso]);
  const { facts, hiddenBy } = view;

  function openRoutine(id: string) {
    dispatch({ type: 'SET_ROUTINE', id });
    goTo('routines');
  }

  return (
    <header className="project-header">
      <div className="project-heading">
        <nav className="project-path" aria-label="Project path">
          <button onClick={() => goTo('tasks')}>All</button>
          {view.above.map(p => <button key={p.id} onClick={() => goTo('tasks', p.id)}>{p.title}</button>)}
        </nav>
        <h1 className="project-title"><span className="dot" style={{ background: projectColor(project.id) }} />{project.title}</h1>
        <div className="project-buttons">
          {!hiddenBy && view.above.length + 1 < MAX_PROJECT_DEPTH && <button onClick={() => setDialog('add')}>Add subproject</button>}
          <button onClick={() => setDialog('edit')} aria-label={`Edit project ${project.title}`}>Edit</button>
        </div>
      </div>
      <p className="project-facts">
        <span>{view.counts.get(project.id) ?? 0} open</span>
        {facts.overdue > 0 && <span className="late">{facts.overdue} overdue</span>}
        {facts.undated > 0 && <span>{facts.undated} undated</span>}
        {facts.next_date && <span>Next: {dayName(facts.next_date, todayKey(nowIso))}</span>}
        {facts.last_activity && <span>Changed {formatDay(localDateOf(facts.last_activity), 'monthDate')}</span>}
      </p>
      {hiddenBy && (
        <p className="project-archived">
          <span>{hiddenBy.id === project.id ? 'Archived' : `Archived with ${hiddenBy.title}`}</span>
          <button onClick={() => void reopenProjectAction(hiddenBy.id, { apiBase: state.apiBase, authToken: state.authToken }, dispatch)}>Reopen {hiddenBy.title}</button>
        </p>
      )}
      {view.children.length + view.routines.length > 0 && (
        <div className="project-chips" role="group" aria-label="Subprojects and routines">
          {view.children.map(child => (
            <button key={child.id} className="chip" onClick={() => goTo('tasks', child.id)} aria-label={`${child.title}, ${count(view.counts.get(child.id) ?? 0, 'open task')}`}>
              <span className="dot" style={{ background: projectColor(child.id) }} />{child.title}<span>{view.counts.get(child.id) ?? 0}</span>
            </button>
          ))}
          {view.routines.map(duty => (
            <button key={duty.id} className="chip chip-routine" onClick={() => openRoutine(duty.id)} aria-label={`Routine: ${duty.title}`}>{duty.title}</button>
          ))}
        </div>
      )}
      {dialog === 'edit' && <ProjectDialog project={project} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <ProjectDialog project={null} parentId={project.id} onClose={() => setDialog(null)} />}
    </header>
  );
}
