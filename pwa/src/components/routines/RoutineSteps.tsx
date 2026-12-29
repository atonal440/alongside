import { useState } from 'react';
import { repeatsWithinDay } from '@shared/domain/dutySet';
import { DUTY_DAYS_MAX, DUTY_STEP_NOTES_MAX, DUTY_STEP_TITLE_MAX, DUTY_STEPS_MAX, type DutyStep } from '@shared/dutyTemplate';
import { err, ok, type Result } from '@shared/result';
import { ruleParts } from '../../domain/routines';

/** A step while it is edited. The key follows it as it moves. */
export type StepDraft = DutyStep & { key: number };

let lastKey = 0;
const draft = (step: DutyStep): StepDraft => ({ ...step, key: ++lastKey });
export const stepDrafts = (steps: readonly DutyStep[]): StepDraft[] => steps.map(draft);

/** The steps as they are saved, or what is wrong with them. `rrule` is null while the schedule is not settled. */
export function readSteps(drafts: readonly StepDraft[], leadDays: number, rrule: string | null): Result<DutyStep[], string> {
  const steps = drafts.map(({ title, notes, estimateMinutes, dayOffset }) => ({ title: title.trim(), notes, estimateMinutes, dayOffset }));
  if (steps.length > DUTY_STEPS_MAX) return err(`A routine can have up to ${DUTY_STEPS_MAX} steps.`);
  for (const step of steps) {
    if (step.title === '') return err('Give every step a name, or remove it.');
    if (step.title.length > DUTY_STEP_TITLE_MAX) return err(`Steps can be up to ${DUTY_STEP_TITLE_MAX} characters.`);
    if ((step.notes?.length ?? 0) > DUTY_STEP_NOTES_MAX) return err(`The notes on “${step.title}” are too long for a routine, which keeps up to ${DUTY_STEP_NOTES_MAX} characters.`);
  }
  if (rrule !== null && repeatsWithinDay(ruleParts(rrule).FREQ) && (leadDays > 0 || steps.some(step => (step.dayOffset ?? 0) < 0))) {
    return err('A routine that repeats within a day can’t have anything on the days before.');
  }
  return ok(steps);
}

type When = 'none' | 'before' | 'on' | 'after';
const whenOf = (offset: number | null): When => (offset === null ? 'none' : offset < 0 ? 'before' : offset > 0 ? 'after' : 'on');

/** A number of days. What is typed stays as it is until the box is left, so it can be cleared to type another. */
function Days({ value, least, label, onChange }: { value: number; least: number; label?: string; onChange: (days: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const read = (text: string) => (/^\d+$/.test(text) ? Number(text) : null);
  return (
    <input type="number" min={least} max={DUTY_DAYS_MAX} aria-label={label} value={typed ?? value}
      onChange={event => {
        setTyped(event.target.value);
        const days = read(event.target.value);
        if (days !== null && days >= least && days <= DUTY_DAYS_MAX) onChange(days);
      }}
      onBlur={() => {
        const days = typed === null ? null : read(typed);
        if (days !== null) onChange(Math.max(least, Math.min(DUTY_DAYS_MAX, days)));
        setTyped(null);
      }} />
  );
}

interface Props {
  steps: StepDraft[];
  leadDays: number;
  error: string | null;
  disabled: boolean;
  onSteps: (steps: StepDraft[]) => void;
  onLeadDays: (days: number) => void;
}

/** The steps every occurrence starts with, each on its own day, and how early the task shows up. */
export function RoutineSteps({ steps, leadDays, error, disabled, onSteps, onLeadDays }: Props) {
  const change = (key: number, fields: Partial<DutyStep>) => onSteps(steps.map(step => (step.key === key ? { ...step, ...fields } : step)));

  function move(index: number, by: 1 | -1) {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    next.splice(index + by, 0, step!);
    onSteps(next);
  }

  function setWhen(step: StepDraft, when: When) {
    const size = Math.abs(step.dayOffset ?? 0) || 1;
    change(step.key, { dayOffset: when === 'none' ? null : when === 'on' ? 0 : when === 'before' ? -size : size });
  }

  const needed = Math.max(0, ...steps.map(step => -(step.dayOffset ?? 0)));
  const last = Math.max(0, ...steps.map(step => step.dayOffset ?? 0));
  const early = Math.max(needed, leadDays);

  return (
    <fieldset className="routine-steps" disabled={disabled}>
      <legend>Steps <span className="label-note">(every time)</span></legend>
      {steps.map((step, index) => {
        const name = step.title.trim() || `step ${index + 1}`;
        const when = whenOf(step.dayOffset);
        return (
          <div key={step.key} className="routine-step">
            <input type="text" className="routine-step-title" aria-label={`Step ${index + 1}`} value={step.title} onChange={e => change(step.key, { title: e.target.value })} />
            <span className="routine-step-when">
              {(when === 'before' || when === 'after') && (
                <Days least={1} label={`Days for ${name}`} value={Math.abs(step.dayOffset!)} onChange={n => change(step.key, { dayOffset: when === 'before' ? -n : n })} />
              )}
              <select aria-label={`When ${name} is due`} value={when} onChange={e => setWhen(step, e.target.value as When)}>
                <option value="before">{Math.abs(step.dayOffset ?? 0) === 1 ? 'day before' : 'days before'}</option>
                <option value="on">on the day</option>
                <option value="after">{Math.abs(step.dayOffset ?? 0) === 1 ? 'day after' : 'days after'}</option>
                <option value="none">no date</option>
              </select>
              <span className="step-move">
                <button type="button" disabled={index === 0} aria-label={`Move ${name} up`} onClick={() => move(index, -1)}>↑</button>
                <button type="button" disabled={index === steps.length - 1} aria-label={`Move ${name} down`} onClick={() => move(index, 1)}>↓</button>
                <button type="button" aria-label={`Remove ${name}`} onClick={() => onSteps(steps.filter(other => other.key !== step.key))}>×</button>
              </span>
            </span>
          </div>
        );
      })}
      {steps.length < DUTY_STEPS_MAX && (
        <button type="button" className="btn-cancel routine-step-add" onClick={() => onSteps([...steps, draft({ title: '', notes: null, estimateMinutes: null, dayOffset: null })])}>Add a step</button>
      )}
      <label className="routine-early">
        <span>Show it early by</span>
        <Days least={0} value={leadDays} onChange={onLeadDays} />
        <span>{leadDays === 1 ? 'day' : 'days'}</span>
      </label>
      {(early > 0 || last > 0) && (
        <p className="field-hint">
          {early > 0 ? `Shows up ${count(early)} before${needed > leadDays ? ', in time for its first step' : ''}.` : 'Shows up on the day.'}
          {last > 0 && ` Due with its last step, ${count(last)} after.`}
        </p>
      )}
      {error && <span className="field-error" role="alert">{error}</span>}
    </fieldset>
  );
}

const count = (n: number): string => (n === 1 ? '1 day' : `${n} days`);
