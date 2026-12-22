import { useEffect, useRef, useState } from 'react';
import { nonEmptyStringSchema, parseSchema } from '@shared/parse';
import { parseReminderTriggerText, reminderTriggerText, type ReminderTrigger } from '@shared/reminders';
import { REMINDER_TITLE_MAX } from '@shared/wire/rows';
import {
  createReminderAction, removeReminderAction, setWorkspaceZoneAction, updateReminderAction, type ReminderDraft,
} from '../../context/actions';
import {
  anchorsOf, defaultForm, formFromTrigger, isDayOffset, momentLabel, offsetLabel, offsetsFor, previewTrigger, quickTimes, resolutionLabel, roleLabel,
  triggerFromForm, type OffsetKey, type ReminderForm,
} from '../../domain/reminders';
import { browserZone } from '../../domain/routines';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import type { Reminder, Task } from '../../types';

interface Props {
  task: Task;
  /** The reminder being changed, or null for a new one. */
  reminder: Reminder | null;
  onClose: () => void;
}

/** "Remind me": set a reminder on a task, or change or remove one it has. */
export function ReminderDialog({ task, reminder, onClose }: Props) {
  const { state, dispatch } = useAppState();
  const { tasks, planningZone } = state;
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const nowIso = useNow();
  const [form, setForm] = useState<ReminderForm>(() => {
    const saved = reminder ? parseReminderTriggerText(reminder.trigger_json) : null;
    return saved?.ok ? formFromTrigger(saved.value, nowIso) : defaultForm(task, tasks, planningZone, nowIso);
  });
  const [words, setWords] = useState(reminder?.title ?? '');
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const anchors = anchorsOf(task, tasks);
  const { anchor } = form;
  // Keep showing the date a reminder follows after that date is cleared.
  const roles = anchor === 'at' || anchors.some(a => a.role === anchor) ? anchors.map(a => a.role) : [...anchors.map(a => a.role), anchor];
  const timed = anchors.find(a => a.role === anchor)?.timed ?? false;

  const trigger = triggerFromForm(form);
  const resolution = trigger.ok ? previewTrigger(trigger.value, task, tasks, planningZone) : null;
  const trimmed = words.trim();
  const title = trimmed ? parseSchema(nonEmptyStringSchema(REMINDER_TITLE_MAX), trimmed) : null;
  const moved = trigger.ok && reminderTriggerText(trigger.value) !== reminder?.trigger_json;
  const changed = moved || reminder?.status === 'paused' || (title?.ok ? title.value : null) !== (reminder?.title ?? null);
  const past = resolution?.state === 'scheduled' && resolution.dueAt <= nowIso;
  // Rewording leaves the time alone, so only a new or resumed time has to be one that will ring.
  const willRing = resolution?.state === 'scheduled' && !past;
  const timeOk = willRing || (reminder?.status === 'active' && !moved);
  const canSave = !busy && trigger.ok && title?.ok !== false && changed && timeOk;

  function choose(patch: Partial<ReminderForm>) {
    setForm(current => ({ ...current, ...patch }));
  }

  function chooseAnchor(next: ReminderForm['anchor']) {
    const nextTimed = anchors.find(a => a.role === next)?.timed ?? false;
    choose({ anchor: next, offset: offsetsFor(nextTimed, 'd:0').includes(form.offset) ? form.offset : 'd:0' });
  }

  async function run(work: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await work();
    } catch {
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
      setBusy(false);
      return;
    }
    dispatch({ type: 'SET_TOAST', message });
    onClose();
  }

  function save(chosen: ReminderTrigger, message: string) {
    if (title?.ok === false) return;
    const draft: ReminderDraft = { trigger: chosen, title: title?.value ?? null };
    void run(() => (reminder ? updateReminderAction(reminder, draft, config, dispatch) : createReminderAction(task.id, draft, config, dispatch)), message);
  }

  async function adoptBrowserZone() {
    setBusy(true);
    try {
      await setWorkspaceZoneAction(browserZone(), config, dispatch);
    } catch {
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="defer-menu reminder-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={reminder ? `Change reminder for ${task.title}` : `Remind me about ${task.title}`}
        tabIndex={-1}
        ref={dialogRef}
        onClick={event => event.stopPropagation()}
      >
        <div className="defer-menu-title">{reminder ? 'Change reminder' : `Remind me about "${task.title}"`}</div>

        {!reminder && (
          <div className="defer-menu-options">
            {quickTimes(nowIso).map(quick => (
              <button key={quick.label} className="defer-option" disabled={busy || title?.ok === false}
                onClick={() => save(quick.trigger, `Reminder set: ${quick.label.toLowerCase()}`)}>
                {quick.label}
              </button>
            ))}
          </div>
        )}

        <form className="reminder-form" onSubmit={event => { event.preventDefault(); if (canSave && trigger.ok) save(trigger.value, reminder ? 'Reminder changed' : 'Reminder set'); }}>
          <label>
            When
            <select value={anchor} onChange={event => chooseAnchor(event.target.value as ReminderForm['anchor'])}>
              <option value="at">At a set time</option>
              {roles.map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
          </label>
          {anchor === 'at' ? (
            <label className="half">
              Day
              <input type="date" value={form.day} onChange={event => choose({ day: event.target.value })} />
            </label>
          ) : (
            <label>
              Exactly when
              <select value={form.offset} onChange={event => choose({ offset: event.target.value as OffsetKey })}>
                {offsetsFor(timed, form.offset).map(key => <option key={key} value={key}>{offsetLabel(key, anchor)}</option>)}
              </select>
            </label>
          )}
          {(anchor === 'at' || isDayOffset(form.offset)) && (
            <label className={anchor === 'at' ? 'half' : undefined}>
              Time
              <input type="time" value={form.time} onChange={event => choose({ time: event.target.value })} />
            </label>
          )}
          <label>
            Message (optional)
            <input type="text" value={words} placeholder={task.title} maxLength={REMINDER_TITLE_MAX} onChange={event => setWords(event.target.value)} />
          </label>

          {!trigger.ok && <p className="field-error" role="alert">{trigger.error}</p>}
          {past && moved && <p className="field-error" role="alert">That time has already passed.</p>}
          {resolution?.state === 'waiting' && resolution.reason === 'no_planning_zone' ? (
            <div className="reminder-zone">
              <p>An all-day date needs a time zone to ring in, and this workspace doesn't have one yet.</p>
              <button type="button" className="btn-skip" disabled={busy} onClick={() => void adoptBrowserZone()}>Use {browserZone()}</button>
            </div>
          ) : resolution?.state === 'waiting' && <p className="field-hint">{resolutionLabel(resolution, nowIso)}</p>}
          {willRing && resolution.state === 'scheduled' && (
            <p className="reminder-preview">Rings in the Android app: {momentLabel(resolution.dueAt, nowIso)}</p>
          )}

          <div className="edit-actions">
            {reminder && (
              <button type="button" className="btn-delete" disabled={busy} onClick={() => void run(() => removeReminderAction(reminder.id, config, dispatch), 'Reminder removed')}>Remove</button>
            )}
            <button type="button" className="btn-cancel" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-save" disabled={!canSave}>{reminder ? 'Save' : 'Set reminder'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
