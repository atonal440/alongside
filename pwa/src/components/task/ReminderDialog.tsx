import { useEffect, useRef, useState } from 'react';
import { nonEmptyStringSchema, parseSchema } from '@shared/parse';
import { parseReminderTriggerText, resolveReminder, type ReminderTrigger } from '@shared/reminders';
import { REMINDER_TITLE_MAX } from '@shared/wire/rows';
import {
  createReminderAction, removeReminderAction, setWorkspaceZoneAction, updateReminderAction,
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
  /** What the dialog opened on. Changes are measured from here, not from the live reminder, which a sync can move meanwhile. */
  const [opened] = useState(() => {
    const saved = reminder ? parseReminderTriggerText(reminder.trigger_json) : null;
    const trigger = saved?.ok ? saved.value : null;
    return { trigger, form: trigger ? formFromTrigger(trigger, nowIso) : defaultForm(task, tasks, planningZone, nowIso), words: reminder?.title ?? '' };
  });
  const [form, setForm] = useState<ReminderForm>(opened.form);
  const [words, setWords] = useState(opened.words);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pressedScrim = useRef(false);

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
  // An untouched form keeps its trigger as stored: a clock time can't say which side of a clock change it meant.
  const moved = opened.trigger === null || (['anchor', 'day', 'time', 'offset'] as const).some(key => form[key] !== opened.form[key]);
  const resolution = !moved && reminder ? resolveReminder(reminder, tasks, planningZone)
    : trigger.ok ? previewTrigger(trigger.value, task, tasks, planningZone) : null;
  const trimmed = words.trim();
  const title = trimmed ? parseSchema(nonEmptyStringSchema(REMINDER_TITLE_MAX), trimmed) : null;
  const reworded = trimmed !== opened.words;
  const past = resolution?.state === 'scheduled' && resolution.dueAt <= nowIso;
  // An all-day due date has no zone of its own. A timed one does fire without a workspace zone, but reads "09:00" as UTC.
  const needsZone = planningZone === null && anchor === 'target'
    && (isDayOffset(form.offset) || (resolution?.state === 'waiting' && resolution.reason === 'no_planning_zone'));
  const willRing = resolution?.state === 'scheduled' && !past && !needsZone;
  // Rewording leaves the time alone, so only a new time has to be one that will ring.
  const canSave = !busy && title?.ok !== false && (moved ? trigger.ok && willRing : reworded);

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

  function create(chosen: ReminderTrigger, message: string) {
    if (title?.ok === false) return;
    void run(() => createReminderAction(task.id, { trigger: chosen, title: title?.value ?? null }, config, dispatch), message);
  }

  function save() {
    if (!canSave) return;
    if (!reminder) {
      if (trigger.ok) create(trigger.value, 'Reminder set');
      return;
    }
    const changes = { ...(reworded ? { title: title?.value ?? null } : {}), ...(moved && trigger.ok ? { trigger: trigger.value } : {}) };
    void run(() => updateReminderAction(reminder, changes, config, dispatch), 'Reminder changed');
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
    <div
      className="modal-scrim"
      onPointerDown={event => { pressedScrim.current = event.target === event.currentTarget; }}
      // A drag that selects text and ends out here also clicks the scrim, so the press has to start here too.
      onClick={() => { if (pressedScrim.current) onClose(); }}
    >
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
                onClick={() => create(quick.trigger, `Reminder set: ${quick.label.toLowerCase()}`)}>
                {quick.label}
              </button>
            ))}
          </div>
        )}

        <form className="reminder-form" onSubmit={event => { event.preventDefault(); save(); }}>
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
          {needsZone ? (
            <div className="reminder-zone">
              <p>This needs a time zone to ring in, and the workspace doesn't have one yet.</p>
              <button type="button" className="btn-skip" disabled={busy} onClick={() => void adoptBrowserZone()}>Use {browserZone()}</button>
            </div>
          ) : resolution !== null && resolution.state !== 'scheduled' && <p className="field-hint">{resolutionLabel(resolution, nowIso)}</p>}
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
