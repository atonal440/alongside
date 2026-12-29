import { useState } from 'react';
import type { DutyStep } from '@shared/dutyTemplate';
import { setRoutineStepsAction } from '../../context/actions';
import { useAppState } from '../../hooks/useAppState';
import type { Duty } from '../../types';
import { readSteps, stepDrafts } from '../routines/RoutineSteps';

/** Shown when a routine's task has steps the routine doesn't: makes them the routine's own, for the ones still to come. */
export function UseSteps({ routine, steps }: { routine: Duty; steps: DutyStep[] }) {
  const { state, dispatch } = useAppState();
  const [busy, setBusy] = useState(false);

  async function use() {
    const read = readSteps(stepDrafts(steps), routine.lead_days, routine.rrule);
    if (!read.ok) {
      dispatch({ type: 'SET_TOAST', message: read.error });
      return;
    }
    setBusy(true);
    try {
      if (await setRoutineStepsAction(routine.id, read.value, { apiBase: state.apiBase, authToken: state.authToken }, dispatch)) {
        dispatch({ type: 'SET_TOAST', message: 'Saved. The next ones will have these steps.' });
      }
    } catch (error) {
      console.error('The steps could not be saved', error);
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="use-steps">
      <span>These steps differ from the routine's.</span>
      <button className="btn-skip" disabled={busy} onClick={() => void use()}>Use these steps from now on</button>
    </div>
  );
}
