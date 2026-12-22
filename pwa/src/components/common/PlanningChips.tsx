import { useAppState } from '../../hooks/useAppState';
import { formatEstimate, PRIORITY_LABELS, tagsOn, type PlanningFields } from '../../domain/planning';

/** Priority, estimate and tags as chips for a dense row. A normal or unset priority is left out there. */
export function PlanningChips({ row }: { row: PlanningFields }) {
  const { state: { tags } } = useAppState();
  const { priority, estimate_minutes: estimate } = row;
  return (
    <>
      {priority !== 'none' && priority !== 'normal' && <span className={`chip chip-priority ${priority}`} title="Priority">{PRIORITY_LABELS[priority]}</span>}
      {estimate !== null && <span className="chip chip-estimate" title="Estimate">{formatEstimate(estimate)}</span>}
      {tagsOn(row, tags).map(tag => <span key={tag.id} className="chip chip-tag">@{tag.title}</span>)}
    </>
  );
}
