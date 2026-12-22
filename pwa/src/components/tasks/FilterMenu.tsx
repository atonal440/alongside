import { useEffect, useRef, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { compareTags } from '@shared/tags';
import {
  describePlanningFilter, formatEstimate, NO_PLANNING_FILTER, planningFilterSize, PRIORITY_CHOICES, PRIORITY_LABELS, toggled, type PlanningFilter,
} from '../../domain/planning';

const ESTIMATES = [15, 30, 60, 120];

/** The button that opens the filters for priority, estimate and tags, naming those in use. */
export function FilterMenu({ filter }: { filter: PlanningFilter }) {
  const { state: { tags }, dispatch } = useAppState();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inUse = planningFilterSize(filter) > 0;
  const summary = describePlanningFilter(filter, tags);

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

  const change = (part: Partial<PlanningFilter>) => dispatch({ type: 'SET_PLANNING_FILTER', filter: { ...filter, ...part } });
  const choice = (label: string, on: boolean, toggle: () => void) => (
    <button key={label} className={`scope-chip${on ? ' active' : ''}`} aria-pressed={on} onClick={toggle}>{label}</button>
  );

  return (
    <div className="filter-menu" ref={rootRef}>
      <button ref={buttonRef} className={`scope-chip filter-button${inUse ? ' active' : ''}`} aria-expanded={open} aria-label={inUse ? `Filters: ${summary}` : 'Filters'} onClick={() => setOpen(shown => !shown)}>
        {inUse ? summary : 'Filters'}
      </button>
      {open && (
        <div className="filter-panel" role="group" aria-label="Filter by">
          <div className="menu-label">Priority</div>
          <div className="filter-choices">
            {PRIORITY_CHOICES.map(priority => choice(PRIORITY_LABELS[priority], filter.priorities.includes(priority), () => change({ priorities: toggled(filter.priorities, priority) })))}
          </div>
          <div className="menu-label">Takes at most</div>
          <div className="filter-choices">
            {ESTIMATES.map(minutes => choice(formatEstimate(minutes), filter.maxEstimateMinutes === minutes, () => change({ maxEstimateMinutes: filter.maxEstimateMinutes === minutes ? null : minutes })))}
          </div>
          <div className="menu-label">Any of these tags</div>
          <div className="filter-choices">
            {tags.length === 0 && <span className="menu-empty">No tags yet. Type @name when you add a task.</span>}
            {[...tags].sort(compareTags).map(tag => choice(`@${tag.title}`, filter.tagIds.includes(tag.id), () => change({ tagIds: toggled(filter.tagIds, tag.id) })))}
          </div>
          {inUse && <button className="btn-cancel filter-clear" onClick={() => dispatch({ type: 'SET_PLANNING_FILTER', filter: NO_PLANNING_FILTER })}>Clear filters</button>}
        </div>
      )}
    </div>
  );
}
