import { useMemo, useRef, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { parseHistoryState } from '../../hooks/useHistory';
import { updateTaskAction, deleteTaskAction, createLinkAction, deleteLinkAction } from '../../context/actions';
import { changedTaskFields, dueFields, foreignZone, parseTaskForm, pointFields, type DayTime, type FieldErrors, type TaskFormOrigin } from '../../domain/taskForm';
import { localDateOf } from '../../utils/design';
import type { TaskEdit } from '../../domain/taskMutations';
import { changedPlanning, planningInput, type PlanningErrors, type PlanningFields as PlanningValues } from '../../domain/planning';
import { PlanningFields } from '../common/PlanningFields';
import { flattenTree, openProjects, pathTitle, projectTree } from '../../domain/projects';
import { parseTaskId, type TaskId } from '@shared/parse';
import type { Project, Task, TaskLink } from '../../types';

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

  /** Finish `write`, then step back to where the editor was opened. A write that failed or was refused (`false`) keeps the editor, and its text, open. */
  async function leaveAfter(write: () => Promise<void | boolean>) {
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
        available_from: task.available_from,
        deadline: task.deadline,
        task_type: task.task_type,
        project_id: task.project_id,
        parent_id: task.parent_id,
        session_log: task.session_log,
        defer_kind: task.defer_kind,
        defer_until: task.defer_until,
        priority: task.priority,
        estimate_minutes: task.estimate_minutes,
        tag_ids: task.tag_ids,
      }}
      projects={state.projects}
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
  task: TaskFormOrigin & Pick<Task, 'id' | 'parent_id'> & PlanningValues;
  projects: readonly Project[];
  taskLinks: TaskLink[];
  otherTasks: { id: TaskId; title: string }[];
  taskMap: Record<string, { id: TaskId; title: string }>;
  onSave: (updates: TaskEdit) => Promise<void>;
  onCancel: () => void;
  onDelete: () => Promise<void>;
  onAddLink: (toId: TaskId, linkType: TaskLink['link_type']) => Promise<void>;
  onRemoveLink: (fromId: TaskId, toId: TaskId, linkType: TaskLink['link_type']) => Promise<void>;
}

/** The date and time boxes and where their errors show. */
const DATE_FIELDS: Record<string, keyof FieldErrors> = {
  'edit-due': 'dueDate', 'edit-due-time': 'dueDate', 'edit-start': 'startDate', 'edit-start-time': 'startDate',
  'edit-deadline': 'deadlineDate', 'edit-deadline-time': 'deadlineDate', 'edit-defer-until': 'deferUntil',
};

/** A half-typed or impossible date reads as empty, which would save as "no date"; only the browser knows the difference. */
function unfinishedDates(form: HTMLElement | null): FieldErrors {
  const errors: FieldErrors = {};
  for (const input of form?.querySelectorAll('input') ?? []) {
    const field = DATE_FIELDS[input.id];
    if (field && !input.disabled && input.validity.badInput) errors[field] = 'Finish this date or time, or clear it.';
  }
  return errors;
}

type DeferKind = EditFormProps['task']['defer_kind'];

function EditForm({ taskGone, task, projects, taskLinks, otherTasks, taskMap, onSave, onCancel, onDelete, onAddLink, onRemoveLink }: EditFormProps) {
  const { state: { tags }, dispatch } = useAppState();
  // Saving compares with what the form was opened on, not with `task`, which a sync can change underneath it.
  const [opened] = useState(task);
  const [title, setTitle] = useState<string>(task.title);
  const [notes, setNotes] = useState(task.notes ?? '');
  const [kickoff, setKickoff] = useState(task.kickoff_note ?? '');
  const [taskType, setTaskType] = useState(task.task_type);
  const [projectId, setProjectId] = useState(task.project_id);
  const [due, setDue] = useState(() => dueFields(task.due_date, task.due_all_day));
  const [start, setStart] = useState(() => pointFields(task.available_from));
  const [deadline, setDeadline] = useState(() => pointFields(task.deadline));
  const [sessionLog, setSessionLog] = useState(task.session_log ?? '');
  const [deferKind, setDeferKind] = useState(task.defer_kind);
  const [deferUntil, setDeferUntil] = useState(task.defer_until ? localDateOf(task.defer_until) : '');
  const [planning, setPlanning] = useState(() => planningInput(task));
  const [planningErrors, setPlanningErrors] = useState<PlanningErrors>({});
  const [linkToId, setLinkToId] = useState('');
  const [linkType, setLinkType] = useState<TaskLink['link_type']>('blocks');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const form = useRef<HTMLDivElement>(null);

  function handleSave() {
    const unfinished = unfinishedDates(form.current);
    const result = parseTaskForm({
      title,
      notes,
      kickoffNote: kickoff,
      dueDate: due.day,
      dueTime: due.time,
      startDate: start.day,
      startTime: start.time,
      deadlineDate: deadline.day,
      deadlineTime: deadline.time,
      taskType,
      projectId,
      sessionLog,
      deferKind,
      deferUntil,
      existingStart: opened.available_from,
      existingDeadline: opened.deadline,
      ...(opened.defer_until !== null ? { existingDeferUntil: opened.defer_until } : {}),
      ...(opened.due_date !== null ? { existingDueDate: opened.due_date } : {}),
      ...(opened.due_all_day !== null ? { existingDueAllDay: opened.due_all_day } : {}),
    });
    const planned = changedPlanning(planning, tags, opened);
    setFieldErrors({ ...(result.ok ? {} : result.error), ...unfinished });
    setPlanningErrors(planned.ok ? {} : planned.error);
    if (!result.ok || !planned.ok || Object.keys(unfinished).length > 0) return;
    void onSave({ ...changedTaskFields(result.value, opened), ...planned.value });
  }

  return (
    <div className="edit-form" ref={form}>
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

      <div className="schedule-row">
        <div className="schedule-field">
          <label htmlFor="edit-project">Project</label>
          <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} isStep={task.parent_id !== null} />
        </div>
        <div className="schedule-field">
          <label htmlFor="edit-type">Kind</label>
          <select id="edit-type" value={taskType} onChange={e => setTaskType(e.target.value as Task['task_type'])}>
            <option value="action">Action (something to do)</option>
            <option value="plan">Plan (something to think through)</option>
          </select>
        </div>
      </div>

      <DayTimeField id="edit-due" label="Due date" timeLabel="Due time" value={due} onChange={setDue} error={fieldErrors.dueDate} />
      <DayTimeField id="edit-start" label="Start date" note="(hidden until then)" timeLabel="Start time" value={start} onChange={setStart}
        zone={foreignZone(opened.available_from)} error={fieldErrors.startDate} />
      <DayTimeField id="edit-deadline" label="Deadline" note="(can't be later than this)" timeLabel="Deadline time" value={deadline} onChange={setDeadline}
        zone={foreignZone(opened.deadline)} error={fieldErrors.deadlineDate} />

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
            id="edit-defer-until"
            type="date"
            aria-label="Defer until"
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

/** The open projects as an indented list. A step is always in its parent's project, so it can only show it. */
function ProjectSelect({ projects, value, onChange, isStep }: {
  projects: readonly Project[];
  value: Task['project_id'];
  onChange: (id: Task['project_id']) => void;
  isStep: boolean;
}) {
  const choices = useMemo(() => flattenTree(projectTree(openProjects(projects))), [projects]);
  const unlisted = value !== null && !choices.some(choice => choice.project.id === value);
  return (
    <>
      <select id="edit-project" value={value ?? ''} disabled={isStep} aria-describedby={isStep ? 'edit-project-note' : undefined}
        onChange={e => onChange(projects.find(p => p.id === e.target.value)?.id ?? null)}>
        <option value="">No project</option>
        {unlisted && <option value={value}>{projects.some(p => p.id === value) ? `${pathTitle(projects, value)} (archived)` : 'A project that was deleted'}</option>}
        {choices.map(({ project, depth }) => <option key={project.id} value={project.id}>{'\u00a0\u00a0\u00a0'.repeat(depth)}{project.title}</option>)}
      </select>
      {isStep && <span id="edit-project-note" className="field-hint">A step is in the same project as its task.</span>}
    </>
  );
}

/** A day with an optional clock time. `zone` names the zone the value is in when that is not the browser's. */
function DayTimeField({ id, label, note, timeLabel, value, onChange, zone = null, error }: {
  id: string;
  label: string;
  note?: string;
  timeLabel: string;
  value: DayTime;
  onChange: (value: DayTime) => void;
  zone?: string | null;
  error: string | undefined;
}) {
  const described = [zone && `${id}-zone`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <>
      <div className="schedule-row">
        <div className="schedule-field">
          <label htmlFor={id}>{label}{note && <span className="label-note"> {note}</span>}</label>
          <input id={id} type="date" value={value.day} onChange={e => onChange({ ...value, day: e.target.value })} aria-describedby={described} />
        </div>
        <div className="schedule-field">
          <label htmlFor={`${id}-time`}>{timeLabel} <span className="label-note">(empty for all day)</span></label>
          {/* Kept while the day is being retyped, when the browser reports it as empty. */}
          <input id={`${id}-time`} type="time" value={value.day === '' ? '' : value.time} disabled={value.day === ''}
            onChange={e => onChange({ ...value, time: e.target.value })} aria-describedby={described} />
        </div>
      </div>
      {zone && <span id={`${id}-zone`} className="field-hint">In the {zone} time zone.</span>}
      {error && <span id={`${id}-error`} className="field-error" role="alert">{error}</span>}
    </>
  );
}
