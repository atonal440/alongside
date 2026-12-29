import { useEffect, useMemo, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import {
  changeRoutineScheduleAction, createRoutineAction, setRoutineStatusAction, updateRoutineAction, type RoutineTemplate,
} from '../../context/actions';
import { endedRoutines, liveRoutines, nextLabel, ruleLabel, type Schedule } from '../../domain/routines';
import { madeThrough, type RoutineDraft } from '../../domain/routineSteps';
import { stepsOf as dutySteps } from '@shared/domain/dutySet';
import { dutyStepsText } from '@shared/dutyTemplate';
import { projectColor } from '../../utils/design';
import { changedPlanning, formatEstimate, planningInput, PRIORITY_LABELS, tagsOn } from '../../domain/planning';
import { PlanningFields } from '../common/PlanningFields';
import { NextOccurrence } from '../routines/NextOccurrence';
import { readSteps, RoutineSteps, stepDrafts, type StepDraft } from '../routines/RoutineSteps';
import { SchedulePicker } from '../routines/SchedulePicker';
import type { Duty, Project, Tag } from '../../types';
import { archivedBy } from '@shared/readiness';
import type { Result } from '@shared/result';
import { boundedStringSchema, nonEmptyStringSchema, parseProjectId, parseSchema } from '@shared/parse';
import { TASK_NOTES_MAX, TASK_TITLE_MAX } from '@shared/wire/rows';

/**
 * Routines: repeating series (duties). The worker makes a task from a routine each time an occurrence comes due;
 * this view lists them and edits the template, status and schedule. Nothing here is created unless asked for.
 */
export function RoutinesView() {
  const { state, dispatch } = useAppState();
  const [creating, setCreating] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const live = liveRoutines(state.duties);
  const ended = endedRoutines(state.duties);
  const draft = state.routineDraft;
  const selected = state.duties.find(d => d.id === state.selectedRoutineId) ?? null;

  function open(id: string | null) {
    setCreating(false);
    dispatch({ type: 'SET_ROUTINE', id });
  }

  return (
    <section className="routines-view">
      <div className="page-header routines-header">
        <div className="page-title">Routines</div>
        <p>Things that repeat. Each one becomes a task when it comes due.</p>
        <div>
          <button className="btn-act" onClick={() => { dispatch({ type: 'SET_ROUTINE', id: null }); setCreating(true); }}>New routine</button>
        </div>
      </div>

      <div className="routines-layout">
        <div className="routines-list" aria-label="Routines">
          {live.length === 0 && <div className="page-empty">No routines yet.</div>}
          {live.map(duty => <RoutineRow key={duty.id} duty={duty} projects={state.projects} tags={state.tags} active={duty.id === selected?.id} onOpen={() => open(duty.id)} />)}
          {ended.length > 0 && (
            <button className="btn-cancel routines-ended-toggle" onClick={() => setShowEnded(v => !v)} aria-expanded={showEnded}>
              {showEnded ? 'Hide ended' : `Show ended (${ended.length})`}
            </button>
          )}
          {showEnded && ended.map(duty => <RoutineRow key={duty.id} duty={duty} projects={state.projects} tags={state.tags} active={duty.id === selected?.id} onOpen={() => open(duty.id)} />)}
        </div>

        {draft && (
          <RoutineEditor key={`repeat-${draft.task.id}`} duty={null} from={draft}
            onDone={id => dispatch({ type: 'SET_ROUTINE', id })} onCancel={() => dispatch({ type: 'SET_ROUTINE', id: null })} />
        )}
        {!draft && creating && <RoutineEditor key="new" duty={null} onDone={id => { setCreating(false); dispatch({ type: 'SET_ROUTINE', id }); }} onCancel={() => setCreating(false)} />}
        {!draft && !creating && selected && <RoutineEditor key={selected.id} duty={selected} onDone={id => dispatch({ type: 'SET_ROUTINE', id })} onCancel={() => open(null)} />}
      </div>
    </section>
  );
}

/** An active routine whose project, or one above it, is archived makes nothing until that is reopened. */
function isStopped(duty: Duty, projects: readonly Project[]): boolean {
  return duty.status === 'active' && duty.project_id !== null && archivedBy(projects).has(duty.project_id);
}
const STOPPED = 'Stopped by an archived project';

function RoutineRow({ duty, projects, tags, active, onOpen }: { duty: Duty; projects: Project[]; tags: Tag[]; active: boolean; onOpen: () => void }) {
  const steps = dutySteps(duty).length;
  const project = duty.project_id ? projects.find(p => p.id === duty.project_id) : undefined;
  const stopped = isStopped(duty, projects);
  const next = stopped ? null : nextLabel(duty);
  return (
    <button className={`routine-row${active ? ' active' : ''}${duty.status !== 'active' || stopped ? ' quiet' : ''}`} onClick={onOpen} aria-current={active || undefined}>
      <span className="routine-title">{duty.title}</span>
      <span className="routine-meta">
        <span className="routine-chip">{ruleLabel(duty.rrule)}</span>
        {duty.status === 'paused' && <span className="routine-chip paused">Paused</span>}
        {duty.status === 'ended' && <span className="routine-chip ended">Ended</span>}
        {stopped && <span className="routine-chip ended">{STOPPED}</span>}
        {duty.status === 'active' && next && <span>Next {next}</span>}
        {steps > 0 && <span>{steps === 1 ? '1 step' : `${steps} steps`}</span>}
        {duty.priority !== 'none' && <span>{PRIORITY_LABELS[duty.priority]}</span>}
        {duty.estimate_minutes !== null && <span>{formatEstimate(duty.estimate_minutes)}</span>}
        {tagsOn(duty, tags).map(tag => <span key={tag.id}>@{tag.title}</span>)}
        {project && <span className="routine-project"><span className="dot" style={{ background: projectColor(project.id) }} />{project.title}</span>}
      </span>
    </button>
  );
}

function RoutineEditor({ duty, from, onDone, onCancel }: { duty: Duty | null; /** For a new routine, the task it is made from. */ from?: RoutineDraft; onDone: (id: string | null) => void; onCancel: () => void }) {
  const { state, dispatch } = useAppState();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const hidden = useMemo(() => archivedBy(state.projects), [state.projects]);
  const openProjects = state.projects.filter(p => !hidden.has(p.id));
  const stopped = duty !== null && isStopped(duty, state.projects);
  const [title, setTitle] = useState(duty?.title ?? from?.task.title ?? '');
  const [notes, setNotes] = useState(duty?.notes ?? from?.task.notes ?? '');
  const [taskType, setTaskType] = useState<RoutineTemplate['taskType']>((duty ?? from?.task)?.task_type === 'plan' ? 'plan' : 'action');
  const [catchUp, setCatchUp] = useState<RoutineTemplate['catchUp']>(duty?.catch_up === 'all' ? 'all' : 'next');
  const [projectId, setProjectId] = useState<string>(duty?.project_id ?? (from ? from.task.project_id ?? '' : undefined) ?? openProjects.find(p => p.id === state.selectedProjectId)?.id ?? '');
  const [planning, setPlanning] = useState(() => planningInput(duty ?? from?.task));
  const [steps, setSteps] = useState<StepDraft[]>(() => stepDrafts(duty ? dutySteps(duty) : from?.steps ?? []));
  const [leadDays, setLeadDays] = useState(duty?.lead_days ?? 0);
  /** What the three fields were when the editor opened or last saved, so a sync underneath isn't taken for an edit. */
  const [opened, setOpened] = useState(duty ?? undefined);
  const [saves, setSaves] = useState(0);
  const [schedule, setSchedule] = useState<Result<Schedule, string>>({ ok: false, error: '' });
  const [changingSchedule, setChangingSchedule] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setConfirmEnd(false); }, [changingSchedule]);
  // Saving can turn typed names into tags, so start over from the saved routine.
  useEffect(() => {
    if (saves === 0 || !duty) return;
    setOpened(duty);
    setPlanning(planningInput(duty));
    setSteps(stepDrafts(dutySteps(duty)));
    setLeadDays(duty.lead_days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saves]);

  /** Tasks already made for days ahead stay, so a new schedule starts after them. */
  const made = duty ? madeThrough(duty, state.tasks) : null;
  const ended = duty?.status === 'ended';
  const trimmedTitle = title.trim();
  const trimmedNotes = notes.trim();
  const titleParsed = parseSchema(nonEmptyStringSchema(TASK_TITLE_MAX), trimmedTitle);
  const notesParsed = trimmedNotes ? parseSchema(boundedStringSchema(TASK_NOTES_MAX), trimmedNotes) : null;
  const titleError = trimmedTitle.length > TASK_TITLE_MAX ? `Titles can be up to ${TASK_TITLE_MAX} characters.` : null;
  const notesError = trimmedNotes.length > TASK_NOTES_MAX ? `Notes can be up to ${TASK_NOTES_MAX} characters.` : null;
  const planned = changedPlanning(planning, state.tags, opened);
  const picked = schedule.ok ? schedule.value.rrule : null;
  const own = readSteps(steps, leadDays, duty ? duty.rrule : picked);
  // A new schedule has to suit the steps too, or the old routine would end and the new one be refused.
  const listed = own.ok && changingSchedule ? readSteps(steps, leadDays, picked) : own;
  const template: RoutineTemplate | null = titleParsed.ok && (notesParsed === null || notesParsed.ok) && planned.ok && listed.ok
    ? {
      title: titleParsed.value, notes: notesParsed?.ok ? notesParsed.value : null, taskType, catchUp,
      ...(planned.value.priority !== undefined ? { priority: planned.value.priority } : {}),
      ...(planned.value.estimate_minutes !== undefined ? { estimateMinutes: planned.value.estimate_minutes } : {}),
      ...(planned.value.tags ? { tags: planned.value.tags } : {}),
      ...(dutyStepsText(listed.value) !== (opened?.steps ?? '[]') ? { steps: listed.value } : {}),
      ...(leadDays !== (opened?.lead_days ?? 0) ? { leadDays } : {}),
    }
    : null;
  const templateValid = template !== null;
  const templateChanged = duty !== null && template !== null && (template.title !== duty.title || template.notes !== (duty.notes ?? null)
    || template.taskType !== duty.task_type || template.catchUp !== duty.catch_up
    || template.priority !== undefined || template.estimateMinutes !== undefined || template.tags !== undefined
    || template.steps !== undefined || template.leadDays !== undefined);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try { await work(); } finally { setBusy(false); }
  }

  const create = () => run(async () => {
    if (!schedule.ok || !template) return;
    let parsedProjectId = null;
    if (projectId) {
      const parsed = parseProjectId(projectId);
      if (!parsed.ok) {
        dispatch({ type: 'SET_TOAST', message: 'That project could not be found. Pick it again.' });
        return;
      }
      parsedProjectId = parsed.value;
    }
    const id = await createRoutineAction({ ...template, kickoffNote: from?.task.kickoff_note ?? null, projectId: parsedProjectId }, schedule.value, config, dispatch);
    if (id === null) return;
    dispatch({ type: 'SET_TOAST', message: 'Routine started' });
    onDone(id);
  });
  const save = () => run(async () => {
    if (!duty || !template) return;
    if (!await updateRoutineAction(duty.id, template, config, dispatch)) return;
    setSaves(n => n + 1);
    dispatch({ type: 'SET_TOAST', message: 'Saved. Changes apply to the ones still to come.' });
  });
  const setStatus = (status: 'active' | 'paused' | 'ended') => run(async () => {
    if (!duty) return;
    await setRoutineStatusAction(duty.id, status, config, dispatch);
    dispatch({ type: 'SET_TOAST', message: status === 'ended' ? 'Routine ended' : status === 'paused' ? 'Routine paused' : 'Routine resumed' });
    setConfirmEnd(false);
  });
  const reschedule = () => run(async () => {
    if (!duty || !schedule.ok || !template) return;
    // Save any template edits first, so the new routine starts from what is on screen.
    if (templateChanged && !await updateRoutineAction(duty.id, template, config, dispatch)) return;
    const id = await changeRoutineScheduleAction(duty, schedule.value, config, dispatch);
    dispatch({ type: 'SET_TOAST', message: 'Old routine ended; new schedule started' });
    setChangingSchedule(false);
    onDone(id);
  });

  return (
    <div className="edit-form routine-editor" aria-label={duty ? `Routine ${duty.title}` : 'New routine'}>
      <h2 className="routine-editor-title">{duty ? (ended ? 'Ended routine' : 'Routine') : 'New routine'}</h2>
      {duty && (
        <p className="routine-editor-sub">
          <span className="routine-chip">{ruleLabel(duty.rrule)}</span>{' '}
          {stopped && STOPPED}
          {duty.status === 'paused' && 'Paused'}
        </p>
      )}
      {duty && !ended && !stopped && !changingSchedule && duty.next_occurrence_at && <NextOccurrence duty={duty} next={duty.next_occurrence_at} />}

      {from && <p className="field-hint">The task you started from stays as it is. The routine makes the ones after it.</p>}

      <label htmlFor="routine-title">What repeats</label>
      <input id="routine-title" type="text" value={title} disabled={ended} onChange={e => setTitle(e.target.value)} />
      {titleError && <span className="field-error" role="alert">{titleError}</span>}

      <label htmlFor="routine-notes">Notes</label>
      <textarea id="routine-notes" value={notes} disabled={ended} onChange={e => setNotes(e.target.value)} />
      {notesError && <span className="field-error" role="alert">{notesError}</span>}

      {duty === null && <SchedulePicker onChange={setSchedule} idPrefix="routine-new" after={from && { day: from.day, time: from.time }} />}

      <RoutineSteps steps={steps} leadDays={leadDays} error={listed.ok ? null : listed.error} disabled={ended || busy} onSteps={setSteps} onLeadDays={setLeadDays} />

      <label htmlFor="routine-kind">Kind</label>
      <select id="routine-kind" value={taskType} disabled={ended} onChange={e => setTaskType(e.target.value as RoutineTemplate['taskType'])}>
        <option value="action">Action</option>
        <option value="plan">Plan</option>
      </select>

      <label htmlFor="routine-catchup">If some get missed</label>
      <select id="routine-catchup" value={catchUp} disabled={ended} onChange={e => setCatchUp(e.target.value as RoutineTemplate['catchUp'])}>
        <option value="next">Only make the latest</option>
        <option value="all">Make every one</option>
      </select>

      <PlanningFields idPrefix="routine" value={planning} errors={planned.ok ? {} : planned.error} disabled={ended || busy} onChange={setPlanning} />

      {duty === null && openProjects.length > 0 && (
        <>
          <label htmlFor="routine-project">Project</label>
          <select id="routine-project" value={projectId} onChange={e => setProjectId(e.target.value)}>
            <option value="">No project</option>
            {openProjects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </>
      )}

      {duty && !ended && changingSchedule && (
        <div className="routine-reschedule">
          <SchedulePicker initialRrule={duty.rrule} after={made === null ? undefined : { day: made }} onChange={setSchedule} idPrefix="routine-change" />
          <p className="field-hint">This ends the current routine and starts a new one with the same details. Tasks it already made stay.</p>
        </div>
      )}

      {duty && !ended && <p className="field-hint">Changes apply to the ones still to come.</p>}
      {ended && <p className="field-hint">An ended routine makes no more tasks. Tasks it already made stay.</p>}

      <div className="edit-actions">
        {duty === null && (
          <>
            <button className="btn-save" disabled={busy || !templateValid || !schedule.ok} onClick={create}>Start routine</button>
            <button className="btn-cancel" onClick={onCancel}>Cancel</button>
          </>
        )}
        {duty && !ended && !changingSchedule && (
          <>
            {!confirmEnd && <button className="btn-delete" disabled={busy} onClick={() => setConfirmEnd(true)}>End routine</button>}
            {confirmEnd && (
              <span className="routine-confirm">
                <span>Ending can't be undone.</span>
                <button className="btn-delete" disabled={busy} onClick={() => setStatus('ended')}>End it</button>
                <button className="btn-cancel" onClick={() => setConfirmEnd(false)}>Keep</button>
              </span>
            )}
            {/* A new schedule is a new routine, which an archived project can't take, so the old one would end for nothing. */}
            {!hidden.has(duty.project_id ?? '') && <button className="btn-cancel" disabled={busy} onClick={() => setChangingSchedule(true)}>Change schedule</button>}
            <button className="btn-cancel" disabled={busy} onClick={() => setStatus(duty.status === 'paused' ? 'active' : 'paused')}>
              {duty.status === 'paused' ? 'Resume' : 'Pause'}
            </button>
            <button className="btn-save" disabled={busy || !templateValid || !templateChanged} onClick={save}>Save changes</button>
          </>
        )}
        {duty && !ended && changingSchedule && (
          <>
            <button className="btn-cancel" onClick={() => setChangingSchedule(false)}>Cancel</button>
            <button className="btn-save" disabled={busy || !schedule.ok || !templateValid} onClick={reschedule}>End this and start the new schedule</button>
          </>
        )}
        {ended && <button className="btn-cancel" onClick={onCancel}>Close</button>}
      </div>
    </div>
  );
}
