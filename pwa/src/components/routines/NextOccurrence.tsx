import { useState } from 'react';
import type { MinuteInstant } from '@shared/parse';
import { setRoutineNextAction, startRoutineEarlyAction } from '../../context/actions';
import { isAllDay, occurrenceAfter, occurrenceLabel, occurrenceOnOrAfter } from '../../domain/routines';
import { setDue } from '@shared/domain/dutySet';
import { useAppState } from '../../hooks/useAppState';
import type { Duty } from '../../types';

/** When a routine happens next, and what can be done about that one before it has a task: skip it, skip further, or make its task now. */
export function NextOccurrence({ duty, next }: { duty: Duty; next: MinuteInstant }) {
  const { state, dispatch } = useAppState();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState('');
  /** The one that was next before the last skip made here, for taking it back. */
  const [skipped, setSkipped] = useState<MinuteInstant | null>(null);
  const [busy, setBusy] = useState(false);
  const label = (at: string) => occurrenceLabel(at, isAllDay({ timezone: duty.timezone, dtstart: at }));
  const due = setDue(duty, next);
  const picked = day ? occurrenceOnOrAfter(duty, day) : null;
  // The worker refuses one that has passed.
  const canUndo = skipped !== null && skipped !== next && Date.parse(skipped) > Date.now();

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try { await work(); } catch (error) {
      console.error('The routine could not be changed', error);
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
    } finally { setBusy(false); }
  }
  const moveTo = (to: MinuteInstant, undo: MinuteInstant | null) => run(async () => {
    if (!await setRoutineNextAction(duty.id, next, to, config, dispatch)) return;
    setSkipped(undo);
    setPicking(false);
    setDay('');
  });
  const skip = () => {
    const after = occurrenceAfter(duty, next);
    if (after) return moveTo(after, next);
    dispatch({ type: 'SET_TOAST', message: 'That is the last one. End the routine instead.' });
  };
  const start = () => run(async () => {
    if (!await startRoutineEarlyAction(duty.id, next, config, dispatch)) return;
    setSkipped(null);
    dispatch({ type: 'SET_TOAST', message: `Added to your tasks, due ${occurrenceLabel(due.due_date, due.due_all_day)}` });
  });

  return (
    <div className="routine-next">
      <div className="routine-next-row">
        <span className="routine-next-label">Next {label(next)}</span>
        <button className="btn-cancel" disabled={busy} onClick={() => void skip()}>Skip this one</button>
        <button className="btn-cancel" disabled={busy} aria-expanded={picking} onClick={() => setPicking(open => !open)}>Skip until…</button>
        {duty.status === 'active' && <button className="btn-cancel" disabled={busy} onClick={() => void start()}>Do it early</button>}
      </div>
      {canUndo && (
        <div className="routine-next-row" role="status">
          <span>Skipped {label(skipped)}.</span>
          <button className="btn-cancel" disabled={busy} onClick={() => void moveTo(skipped, null)}>Undo</button>
        </div>
      )}
      {picking && (
        <div className="routine-next-row">
          <label htmlFor="routine-skip-until">Nothing before</label>
          <input id="routine-skip-until" type="date" value={day} onChange={e => setDay(e.target.value)} />
          {day && !picked && <span>There are none from then on.</span>}
          {picked && picked === next && <span>{label(next)} is already the next one.</span>}
          {picked && picked !== next && <button className="btn-save" disabled={busy} onClick={() => void moveTo(picked, picked > next ? next : null)}>Make {label(picked)} the next one</button>}
        </div>
      )}
    </div>
  );
}
