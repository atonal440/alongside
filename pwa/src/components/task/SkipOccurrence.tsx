import { useState } from 'react';
import { hasDone, skipOccurrenceAction } from '../../context/actions';
import { useAppState } from '../../hooks/useAppState';
import type { Task } from '../../types';

/** Lets go of a task a routine made, and leaves the routine as it is. Asks first, since the task is deleted. */
export function SkipOccurrence({ task }: { task: Task }) {
  const { state, dispatch } = useAppState();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const steps = state.tasks.some(t => t.parent_id === task.id);
  const started = hasDone(task, state.tasks);

  async function skip(how: 'drop' | 'finish') {
    setBusy(true);
    try {
      if (!await skipOccurrenceAction(task.id, how, { apiBase: state.apiBase, authToken: state.authToken }, dispatch)) return;
      dispatch({ type: 'SET_TOAST', message: how === 'drop' ? 'Skipped. The routine carries on.' : 'Finished as it is.' });
    } catch (error) {
      console.error('The task could not be skipped', error);
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }

  if (!asking) return <button className="btn-skip" onClick={() => setAsking(true)}>Skip this one</button>;
  return (
    <div className="skip-occurrence" role="group" aria-label="Skip this one">
      <span>
        {started ? 'Some steps are done. You can finish it and drop the steps left, or delete all of it.'
          : `This deletes the task${steps ? ' and its steps' : ''}. The routine carries on.`}
      </span>
      {started && <button className="btn-skip" disabled={busy} onClick={() => void skip('finish')}>Finish as it is</button>}
      <button className="btn-delete" disabled={busy} onClick={() => void skip('drop')}>{started ? 'Delete it all' : 'Delete and skip'}</button>
      <button className="btn-skip" disabled={busy} onClick={() => setAsking(false)}>Keep</button>
    </div>
  );
}
