import type { TaskId } from '@shared/parse';
import type { Task } from '../../types';
import { currentStep } from '../../utils/steps';

interface Props {
  steps: Task[];
  onComplete: (id: TaskId) => void;
  onOpen: (id: TaskId) => void;
}

/**
 * Steps of a multi-step task. The task itself can't be checked until every step is done, so the
 * current step owns the check; later steps wait. (Android shows this as a swipeable carousel;
 * with a mouse a vertical list is quicker to scan.)
 */
export function StepList({ steps, onComplete, onOpen }: Props) {
  if (steps.length === 0) return null;
  const current = currentStep(steps);
  const doneCount = steps.filter(s => s.status === 'done').length;

  return (
    <div className="dependency-section">
      <div className="dep-section-label">Steps · {doneCount} of {steps.length} done</div>
      <div className="steps-progress" aria-hidden="true"><span style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
      <div className="steps">
        {steps.map((step, index) => {
          const finished = step.status === 'done';
          const isCurrent = step.id === current?.id;
          return (
            <div key={step.id} className={`step${isCurrent ? ' current' : ''}${finished ? ' finished' : ''}${!isCurrent && !finished ? ' waiting' : ''}`}>
              <button
                className={`check${finished ? ' done' : ''}${!isCurrent && !finished ? ' step-lock' : ''}`}
                disabled={!isCurrent}
                aria-label={finished ? `Step ${index + 1} done` : isCurrent ? `Mark step ${index + 1} done` : `Step ${index + 1} waits for earlier steps`}
                onClick={() => onComplete(step.id)}
              />
              <button className="step-title" onClick={() => onOpen(step.id)}>{step.title}</button>
              {isCurrent && <span className="step-tag">Now</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
