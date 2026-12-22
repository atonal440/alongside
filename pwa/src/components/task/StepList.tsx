import { useState, type FormEvent } from 'react';
import { nonEmptyStringSchema, parseSchema, type NonEmptyString, type TaskId } from '@shared/parse';
import { TASK_TITLE_MAX } from '@shared/wire/rows';
import type { Task } from '../../types';
import { currentStep } from '../../utils/steps';

interface StepEditing {
  add: (title: NonEmptyString<200>) => void;
  move: (id: TaskId, by: 1 | -1) => void;
}

interface Props {
  steps: Task[];
  onComplete: (id: TaskId) => void;
  onOpen: (id: TaskId) => void;
  /** Add and reorder steps. Absent when nothing can be added, as in a finished task. */
  edit?: StepEditing | undefined;
}

/** A step's check. Only the current step can be checked: later ones wait, finished ones stay finished. */
export function StepCheck({ step, index, current, onComplete }: {
  step: Task;
  index: number;
  current: boolean;
  onComplete: (id: TaskId) => void;
}) {
  const finished = step.status === 'done';
  return (
    <button
      className={`check${finished ? ' done' : ''}${!current && !finished ? ' step-lock' : ''}`}
      disabled={!current}
      aria-label={finished ? `Step ${index + 1} done` : current ? `Mark step ${index + 1} done` : `Step ${index + 1} waits for earlier steps`}
      onClick={event => { event.stopPropagation(); onComplete(step.id); }}
    />
  );
}

/**
 * Steps of a multi-step task. The task itself can't be checked until every step is done, so the
 * current step owns the check; later steps wait. (Android shows this as a swipeable carousel;
 * with a mouse a vertical list is quicker to scan.)
 */
export function StepList({ steps, onComplete, onOpen, edit }: Props) {
  if (steps.length === 0 && !edit) return null;
  const current = currentStep(steps);
  const doneCount = steps.filter(s => s.status === 'done').length;

  return (
    <div className="dependency-section">
      {steps.length > 0 && (
        <>
          <div className="dep-section-label">Steps · {doneCount} of {steps.length} done</div>
          <div className="steps-progress" aria-hidden="true"><span style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
          <div className="steps">
            {steps.map((step, index) => {
              const finished = step.status === 'done';
              const isCurrent = step.id === current?.id;
              return (
                <div key={step.id} className={`step${isCurrent ? ' current' : ''}${finished ? ' finished' : ''}${!isCurrent && !finished ? ' waiting' : ''}`}>
                  <StepCheck step={step} index={index} current={isCurrent} onComplete={onComplete} />
                  <button className="step-title" onClick={() => onOpen(step.id)}>{step.title}</button>
                  {isCurrent && <span className="step-tag">Now</span>}
                  {edit && steps.length > 1 && (
                    <span className="step-move">
                      <button disabled={index === 0} aria-label={`Move ${step.title} up`} onClick={() => edit.move(step.id, -1)}>↑</button>
                      <button disabled={index === steps.length - 1} aria-label={`Move ${step.title} down`} onClick={() => edit.move(step.id, 1)}>↓</button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {edit && <AddStep onAdd={edit.add} />}
    </div>
  );
}

function AddStep({ onAdd }: { onAdd: (title: NonEmptyString<200>) => void }) {
  const [draft, setDraft] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    const title = parseSchema(nonEmptyStringSchema(TASK_TITLE_MAX), draft.trim());
    if (!title.ok) return;
    onAdd(title.value);
    // The box keeps the focus, so several steps can be typed in a row.
    setDraft('');
  }

  return (
    <form className="step-add" onSubmit={submit}>
      <input type="text" value={draft} maxLength={TASK_TITLE_MAX} placeholder="Add a step..." aria-label="Add a step" enterKeyHint="done"
        onChange={event => setDraft(event.target.value)}
        onKeyUp={event => { if (event.key === 'Escape') event.currentTarget.blur(); }} />
      {draft.trim() && <button type="submit" className="btn-skip">Add</button>}
    </form>
  );
}
