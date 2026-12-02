import type { ReactNode } from 'react';
import { ACTION_KEYS } from '../../utils/actionKeys';
import type { TaskFlow, TaskFlowAction, TaskFlowActionId } from '../../utils/taskFlow';

interface Props {
  flow: TaskFlow;
  onAction: (action: TaskFlowActionId) => void;
  /** Extra style for session view stacking */
  style?: React.CSSProperties;
  /** Steps of a multi-step task, shown between the note and the actions. */
  steps?: ReactNode;
  /** When set, replaces the complete action: the task can't be done until its steps are. */
  stepAction?: { label: string; onClick: () => void } | undefined;
}

export function TaskCard({ flow, onAction, style, steps, stepAction }: Props) {
  const hasSteps = Boolean(stepAction);
  const visible = (action: TaskFlowAction) => !(hasSteps && action.id === 'complete');
  return (
    <article className={`task-card ${flow.mode} ${flow.emphasis}`} style={style}>
      <div className="focus-card-top">
        <div className="card-label">
          {flow.mode === 'focused' && <span className="focus-pulse" />}
          {flow.statusLabel}
        </div>
        <div className="card-title">{flow.title}</div>
        {flow.mode === 'focused' && <div className="focus-timer">In focus - now</div>}
      </div>
      <div className="focus-card-body">
        {flow.kickoff ? (
          <div className="card-kickoff">{flow.kickoff}</div>
        ) : (
          <div className="card-kickoff muted">Add a starting point...</div>
        )}
        {flow.mode === 'focused' && flow.notePreview && (
          <div className="card-notes">
            <div className="detail-section-label">Notes</div>
            {flow.notePreview}
          </div>
        )}
      </div>
      {flow.secondaryActions.some(action => action.id === 'edit') && (
        <button className="card-edit-link" onClick={() => onAction('edit')}>Edit &gt;</button>
      )}
      {steps}
      <div className="card-actions">
        {flow.secondaryActions
          .filter(action => action.id !== 'edit' && visible(action))
          .map(action => (
            <ActionButton key={action.id} action={action} onAction={onAction} />
          ))}
        {stepAction && (
          <button className="btn-act" onClick={stepAction.onClick}>
            {stepAction.label}<span className="kbd" aria-hidden="true">x</span>
          </button>
        )}
        {flow.primaryAction && visible(flow.primaryAction) && <ActionButton action={flow.primaryAction} onAction={onAction} />}
      </div>
    </article>
  );
}

function ActionButton({ action, onAction }: {
  action: TaskFlowAction;
  onAction: (action: TaskFlowActionId) => void;
}) {
  const className = action.tone === 'primary'
    ? 'btn-act'
    : action.tone === 'danger'
      ? 'btn-delete'
      : 'btn-skip';

  return (
    <button className={className} onClick={() => onAction(action.id)}>
      {action.label}
      {ACTION_KEYS[action.id] && <span className="kbd" aria-hidden="true">{ACTION_KEYS[action.id]}</span>}
    </button>
  );
}
