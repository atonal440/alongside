import type { ReminderId } from '@shared/parse';
import { followsLabel, resolutionLabel, type ReminderItem } from '../../domain/reminders';

interface Props {
  items: ReminderItem[];
  nowIso: string;
  /** Absent when the task is finished, so nothing would ring. */
  onAdd: (() => void) | undefined;
  onEdit: (id: ReminderId) => void;
  onDismiss: (id: ReminderId) => void;
  onResume: (id: ReminderId) => void;
}

/** A task's reminders, each with when it rings. One whose time has passed stays until it is dismissed or moved. */
export function ReminderList({ items, nowIso, onAdd, onEdit, onDismiss, onResume }: Props) {
  if (items.length === 0 && !onAdd) return null;
  return (
    <div className="dependency-section">
      <div className="dep-section-label">Reminders</div>
      {items.map(({ reminder, resolution }) => {
        const when = resolutionLabel(resolution, nowIso);
        const past = resolution.state === 'scheduled' && resolution.dueAt <= nowIso;
        const detail = [reminder.title, followsLabel(reminder)].filter(Boolean).join(' · ');
        return (
          <div key={reminder.id} className={`reminder-row${past || resolution.state !== 'scheduled' ? ' quiet' : ''}`}>
            <button className="reminder-open" onClick={() => onEdit(reminder.id)} aria-label={`Change reminder: ${when}`}>
              <span>{when}</span>
              {detail && <span className="reminder-detail">{detail}</span>}
            </button>
            {past && <button className="btn-skip" onClick={() => onDismiss(reminder.id)}>Dismiss</button>}
            {resolution.state === 'paused' && <button className="btn-skip" onClick={() => onResume(reminder.id)}>Resume</button>}
          </div>
        );
      })}
      {onAdd && <button className="btn-skip reminder-add" onClick={onAdd}>Remind me</button>}
    </div>
  );
}
