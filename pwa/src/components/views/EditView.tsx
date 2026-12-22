import { useRef, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { parseHistoryState } from '../../hooks/useHistory';
import { updateTaskAction, deleteTaskAction, createLinkAction, deleteLinkAction } from '../../context/actions';
import { changedTaskFields, parseTaskForm, type FieldErrors, type TaskFormOrigin } from '../../domain/taskForm';
import { localDateOf } from '../../utils/design';
import type { TaskEdit } from '../../domain/taskMutations';
import { changedPlanning, planningInput, type PlanningErrors, type PlanningFields as PlanningValues } from '../../domain/planning';
import { PlanningFields } from '../common/PlanningFields';
import { parseTaskId, type TaskId } from '@shared/parse';
import type { Task, TaskLink } from '../../types';

export function EditView() {
  const { state, dispatch } = useAppState();
  /** Set once the editor is on its way out, so another click can't step back twice. */
  const leaving = useRef(false);
  const config = { apiBase: state.apiBase, authToken: state.authToken };

  /** The task as last seen, so a sync that removes it (deleted on another device) can't take unsaved text with it. */
  const lastSeen = useRef<Task | null>(null);
  const live = state.tasks.find(t => t.id === state.editingTaskId);
  if (live) lastSeen.current = live;
  const task = live ?? (lastSeen.current?.id === state.editingTaskId ? lastSeen.current : undefined);
  if (!task) return null;
  const taskGone = !live && !leaving.current;

  /** Finish `write`, then step back to where the editor was opened. A failed or refused (`false`) write keeps the editor, and its text, open. */
  async function leaveAfter(write: () => Promise<boolean | void>) {
    if (leaving.current) return;
    leaving.current = true;
    try {
      if (await write() === false) {
        leaving.current = false;
        return;
      }
    } catch {
      leaving.current = false;
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
      return;
    }
    // The browser's own Back may have left already.
    if (parseHistoryState(history.state)?.editId === task?.id) history.back();
    else dispatch({ type: 'SET_EDITING', id: null });
  }

  const taskLinks = state.links.filter(
    l => l.from_task_id === task.id || l.to_task_id === task.id,
  );
  const otherTasks = state.tasks.filter(t => t.id !== task.id && t.status !== 'done');
  const taskMap = Object.fromEntries(state.tasks.map(t => [t.id, t]));

  return (
    <EditForm
      key={task.id}
      taskGone={taskGone}
      task={{
        id: task.id,
        title: task.title,
        notes: task.notes,
        kickoff_note: task.kickoff_note,
        due_date: task.due_date,
        due_all_day: task.due_all_day,
        session_log: task.session_log,
        defer_kind: task.defer_kind,
        defer_until: task.defer_until,
        priority: task.priority,
        estimate_minutes: task.estimate_minutes,
        tag_ids: task.tag_ids,
      }}
      taskLinks={taskLinks}
      otherTasks={otherTasks}
      taskMap={taskMap}
      onSave={async (patch) => {
        await leaveAfter(() => updateTaskAction(task.id, patch, config, dispatch));
      }}
      onCancel={() => void leaveAfter(async () => undefined)}
      onDelete={async () => {
        if (!leaving.current && confirm('Delete this task?')) await leaveAfter(() => deleteTaskAction(task.id, config, dispatch));
      }}
      onAddLink={async (toId, linkType) => {
        await createLinkAction(task.id, toId, linkType, config, dispatch);
      }}
      onRemoveLink={async (fromId, toId, linkType) => {
        await deleteLinkAction(fromId, toId, linkType, config, dispatch);
      }}
    />
  );
}

interface EditFormProps {
  /** The task is gone, so nothing can be saved; the form stays up so its text can be copied. */
  taskGone: boolean;
  task: TaskFormOrigin & Pick<Task, 'id' | 'due_all_day'> & PlanningValues;
  taskLinks: TaskLink[];
  otherTasks: { id: TaskId; title: string }[];
  taskMap: Record<string, { id: TaskId; title: string }>;
  onSave: (updates: TaskEdit) => Promise<void>;
  onCancel: () => void;
  onDelete: () => Promise<void>;
  onAddLink: (toId: TaskId, linkType: TaskLink['link_type']) => Promise<void>;
  onRemoveLink: (fromId: TaskId, toId: TaskId, linkType: TaskLink['link_type']) => Promise<void>;
}

type DeferKind = EditFormProps['task']['defer_kind'];

function EditForm({ taskGone, task, taskLinks, otherTasks, taskMap, onSave, onCancel, onDelete, onAddLink, onRemoveLink }: EditFormProps) {
  const { state: { tags }, dispatch } = useAppState();
  // Saving compares with what the form was opened on, not with `task`, which a sync can change underneath it.
  const [opened] = useState(task);
  const [title, setTitle] = useState<string>(task.title);
  const [notes, setNotes] = useState(task.notes ?? '');
  const [kickoff, setKickoff] = useState(task.kickoff_note ?? '');
  // due_date is a UTC instant (Decision 4); the date input needs its date
  // part in the viewer's local zone so a noon-UTC all-day value round-trips
  // to the calendar date it was meant to represent.
  const [dueDate, setDueDate] = useState(task.due_date ? localDateOf(task.due_date) : '');
  const [sessionLog, setSessionLog] = useState(task.session_log ?? '');
  const [deferKind, setDeferKind] = useState(task.defer_kind);
  const [deferUntil, setDeferUntil] = useState(task.defer_until ? localDateOf(task.defer_until) : '');
  const [planning, setPlanning] = useState(() => planningInput(task));
  const [planningErrors, setPlanningErrors] = useState<PlanningErrors>({});
  const [linkToId, setLinkToId] = useState('');
  const [linkType, setLinkType] = useState<TaskLink['link_type']>('blocks');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  function handleSave() {
    const result = parseTaskForm({
      title,
      notes,
      kickoffNote: kickoff,
      dueDate,
      sessionLog,
      deferKind,
      deferUntil,
      ...(opened.defer_until !== null ? { existingDeferUntil: opened.defer_until } : {}),
      ...(opened.due_date !== null ? { existingDueDate: opened.due_date } : {}),
      ...(opened.due_all_day !== null ? { existingDueAllDay: opened.due_all_day } : {}),
    });
    const planned = changedPlanning(planning, tags, opened);
    setFieldErrors(result.ok ? {} : result.error);
    setPlanningErrors(planned.ok ? {} : planned.error);
    if (!result.ok || !planned.ok) return;
    void onSave({ ...changedTaskFields(result.value, opened), ...planned.value });
  }

  return (
    <div className="edit-form">
      {taskGone && (
        <p className="field-error" role="alert">This task no longer exists (it may have been deleted on another device), so it can't be saved. Copy any text you want to keep before you close this.</p>
      )}
      <label htmlFor="edit-title">Title</label>
      <input
        id="edit-title"
        type="text"
        value={title}
        onChange={e => setTitle(e.target.value)}
        aria-describedby={fieldErrors.title ? 'edit-title-error' : undefined}
      />
      {fieldErrors.title && (
        <span id="edit-title-error" className="field-error" role="alert">{fieldErrors.title}</span>
      )}

      <label htmlFor="edit-notes">Notes</label>
      <textarea
        id="edit-notes"
        value={notes}
        onChange={e => setNotes(e.target.value)}
        aria-describedby={fieldErrors.notes ? 'edit-notes-error' : undefined}
      />
      {fieldErrors.notes && (
        <span id="edit-notes-error" className="field-error" role="alert">{fieldErrors.notes}</span>
      )}

      <label htmlFor="edit-kickoff">
        Kickoff note{' '}
        <span style={{ fontWeight: 'normal', color: 'var(--muted)' }}>(what do you need to start?)</span>
      </label>
      <textarea
        id="edit-kickoff"
        value={kickoff}
        onChange={e => setKickoff(e.target.value)}
        aria-describedby={fieldErrors.kickoffNote ? 'edit-kickoff-error' : undefined}
      />
      {fieldErrors.kickoffNote && (
        <span id="edit-kickoff-error" className="field-error" role="alert">{fieldErrors.kickoffNote}</span>
      )}

      <label htmlFor="edit-due">Due date</label>
      <input
        id="edit-due"
        type="date"
        value={dueDate}
        onChange={e => setDueDate(e.target.value)}
        aria-describedby={fieldErrors.dueDate ? 'edit-due-error' : undefined}
      />
      {fieldErrors.dueDate && (
        <span id="edit-due-error" className="field-error" role="alert">{fieldErrors.dueDate}</span>
      )}

      <label htmlFor="edit-defer">Defer</label>
      <select
        id="edit-defer"
        value={deferKind}
        onChange={e => setDeferKind(e.target.value as DeferKind)}
      >
        <option value="none">None</option>
        <option value="until">Until…</option>
        <option value="someday">Someday</option>
      </select>
      {deferKind === 'until' && (
        <>
          <input
            type="date"
            value={deferUntil}
            onChange={e => setDeferUntil(e.target.value)}
            aria-describedby={fieldErrors.deferUntil ? 'edit-defer-until-error' : undefined}
          />
          {fieldErrors.deferUntil && (
            <span id="edit-defer-until-error" className="field-error" role="alert">{fieldErrors.deferUntil}</span>
          )}
        </>
      )}

      <PlanningFields idPrefix="edit" value={planning} errors={planningErrors} onChange={setPlanning} />

      <label htmlFor="edit-session-log">Session note</label>
      <textarea
        id="edit-session-log"
        value={sessionLog}
        onChange={e => setSessionLog(e.target.value)}
        aria-describedby={fieldErrors.sessionLog ? 'edit-session-log-error' : undefined}
      />
      {fieldErrors.sessionLog && (
        <span id="edit-session-log-error" className="field-error" role="alert">{fieldErrors.sessionLog}</span>
      )}

      <label>Relationships</label>
      <div id="link-list">
        {taskLinks.length === 0 ? (
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)', marginBottom: 6 }}>None</div>
        ) : (
          taskLinks.map(l => {
            const otherId = l.from_task_id === task.id ? l.to_task_id : l.from_task_id;
            const other = taskMap[otherId];
            const desc = l.link_type === 'related'
              ? `Related: ${other?.title ?? otherId}`
              : l.from_task_id === task.id
                ? `Blocks: ${other?.title ?? otherId}`
                : `Blocked by: ${other?.title ?? otherId}`;
            return (
              <div key={`${l.from_task_id}-${l.to_task_id}-${l.link_type}`} className="link-item">
                <span>{desc}</span>
                <button
                  className="link-remove"
                  onClick={() => onRemoveLink(l.from_task_id, l.to_task_id, l.link_type)}
                >
                  ✕
                </button>
              </div>
            );
          })
        )}
      </div>
      {otherTasks.length > 0 && !taskGone && (
        <div className="link-add-row">
          <select value={linkToId} onChange={e => setLinkToId(e.target.value)}>
            <option value="">— add relationship —</option>
            {otherTasks.map(t => (
              <option key={t.id} value={t.id}>{t.title}</option>
            ))}
          </select>
          <select
            value={linkType}
            onChange={e => setLinkType(e.target.value as TaskLink['link_type'])}
          >
            <option value="blocks">Blocks it</option>
            <option value="related">Related</option>
          </select>
          <button onClick={async () => {
            if (!linkToId) return;
            const parsed = parseTaskId(linkToId);
            if (!parsed.ok) {
              dispatch({ type: 'SET_TOAST', message: 'That task could not be found. Pick it again.' });
              return;
            }
            await onAddLink(parsed.value, linkType);
            setLinkToId('');
          }}>
            Add
          </button>
        </div>
      )}
      <div className="edit-actions">
        <button
          className="btn-save"
          onClick={handleSave}
          disabled={taskGone}
        >
          Save
        </button>
        <button className="btn-cancel" onClick={onCancel}>Cancel</button>
        <button className="btn-delete" onClick={onDelete} disabled={taskGone}>Delete</button>
      </div>
    </div>
  );
}
