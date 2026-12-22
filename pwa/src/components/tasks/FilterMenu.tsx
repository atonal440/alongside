import { useEffect, useRef, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import type { ProjectId } from '@shared/parse';
import { archivedBy } from '@shared/readiness';
import { compareTags } from '@shared/tags';
import { QUERY_KINDS, QUERY_SHOW, QUERY_SORTS, QUERY_WHEN, type TaskQuery } from '@shared/taskQuery';
import {
  changedQuery, describeQuery, EMPTY_QUERY, KIND_LABELS, projectsToggled, SHOW_LABELS, showing, SORT_LABELS, tagsWith, toggledIn, usualSort, WHEN_LABELS,
} from '../../domain/filters';
import { formatEstimate, PRIORITY_CHOICES, PRIORITY_LABELS } from '../../domain/planning';
import { flattenTree, projectTree } from '../../domain/projects';

const ESTIMATES = [15, 30, 60, 120];

interface Props {
  query: TaskQuery;
  /** The list is already narrowed to one project, so there are none to choose. */
  inProject: boolean;
  onChange: (query: TaskQuery) => void;
}

/** The button that opens the filters, naming those in use. The text has its own box beside it. */
export function FilterMenu({ query, inProject, onChange }: Props) {
  const { state: { projects, tags } } = useAppState();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const summary = describeQuery(changedQuery(query, { text: undefined, ...(inProject ? { projects: undefined } : {}) }), projects, tags).join(', ');
  const inUse = summary !== '';

  useEffect(() => {
    if (!open) return undefined;
    function onPointer(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    // Ahead of the page's own Escape, which closes the open task.
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const change = (part: Parameters<typeof changedQuery>[1]) => onChange(changedQuery(query, part));
  const choice = (label: string, on: boolean, toggle: () => void, key: string = label) => (
    <button key={key} className={`scope-chip${on ? ' active' : ''}`} aria-pressed={on} onClick={toggle}>{label}</button>
  );
  const choices = (label: string, chips: JSX.Element[]) => (
    <div role="group" aria-label={label}>
      <div className="menu-label">{label}</div>
      <div className="filter-choices">{chips}</div>
    </div>
  );

  const within = query.projects;
  // While this is open, how the projects are meant outlasts taking the last one out, so that another can go in its place.
  const meaning = useRef(within);
  if (within) meaning.current = within;
  const toggleProject = (id: ProjectId | null) => onChange(projectsToggled(query, id, meaning.current));
  const hidden = archivedBy(projects);
  // An archived one is on offer only while it is chosen, so that it can be taken out.
  const offered = flattenTree(projectTree(projects.filter(project => !hidden.has(project.id) || within?.ids.some(id => id === project.id))));
  const usual = usualSort(query.show);
  const sort = query.sort ?? usual;

  return (
    <div className="filter-menu" ref={rootRef}>
      <button ref={buttonRef} className={`scope-chip filter-button${inUse ? ' active' : ''}`} aria-expanded={open} aria-label={inUse ? `Filters: ${summary}` : 'Filters'} onClick={() => { meaning.current = within; setOpen(shown => !shown); }}>
        {inUse ? summary : 'Filters'}
      </button>
      {open && (
        <div className="filter-panel" role="group" aria-label="Filter by">
          {choices('Status', QUERY_SHOW.map(show => choice(SHOW_LABELS[show], query.show?.includes(show) === true, () => onChange(showing(query, toggledIn(query.show, show))))))}
          {choices('When', QUERY_WHEN.map(when => choice(WHEN_LABELS[when], query.when?.includes(when) === true, () => change({ when: toggledIn(query.when, when) }))))}
          {choices('Priority', PRIORITY_CHOICES.map(priority => choice(PRIORITY_LABELS[priority], query.priority?.includes(priority) === true, () => change({ priority: toggledIn(query.priority, priority) }))))}
          {choices('Takes at most', ESTIMATES.map(minutes => choice(formatEstimate(minutes), query.maxEstimateMinutes === minutes, () => change({ maxEstimateMinutes: query.maxEstimateMinutes === minutes ? undefined : minutes }))))}
          {choices('Any of these tags', tags.length === 0
            ? [<span key="none" className="menu-empty">No tags yet. Type @name when you add a task.</span>]
            : [...tags].sort(compareTags).map(tag => choice(`@${tag.title}`, query.tags?.any?.includes(tag.id) === true, () => change({ tags: tagsWith(query.tags, { any: toggledIn(query.tags?.any, tag.id) }) }), tag.id)))}
          {!inProject && projects.length > 0 && choices((within ?? meaning.current)?.exclude ? 'Not in these projects' : 'Projects', [
            ...offered.map(({ project }) => choice(project.title, within?.ids.some(id => id === project.id) === true, () => toggleProject(project.id), project.id)),
            choice('No project', within?.ids.includes(null) === true, () => toggleProject(null), 'none'),
          ])}
          {choices('Kind', QUERY_KINDS.map(kind => choice(KIND_LABELS[kind], query.kinds?.includes(kind) === true, () => change({ kinds: toggledIn(query.kinds, kind) }))))}
          {choices('Sort by', QUERY_SORTS.map(by => choice(SORT_LABELS[by], sort === by, () => change({ sort: by === usual ? undefined : by }))))}
          {inUse && <button className="btn-cancel filter-clear" onClick={() => { meaning.current = undefined; onChange(changedQuery(EMPTY_QUERY, { text: query.text, group: query.group })); }}>Clear filters</button>}
        </div>
      )}
    </div>
  );
}
