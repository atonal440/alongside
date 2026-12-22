import type { Dispatch } from 'react';
import { ok, err, type Result } from '@shared/result';
import { boundedStringSchema, parseDueDateTime, parseSchema, type BoundedString, type IsoDateTime, type NonEmptyString, type Priority, type ProjectId, type TagId } from '@shared/parse';
import { TagTitleSchema } from '@shared/wire/tagCommands';
import { readMarks, type MarkNames } from '@shared/quickadd/marks';
import { api } from '../api/endpoints';
import type { ApiConfig } from '../api/client';
import { createTaskAction, refineTaskAction } from '../context/actions';
import type { TaskEdit } from '../domain/taskMutations';
import { formatEstimate, PRIORITY_LABELS, type TagTitle } from '../domain/planning';
import { loadView } from '../sync/view';
import type { AppAction } from '../context/reducer';
import { parseQuickAddTitle } from '../domain/taskForm';
import { dueDateLabel } from '../utils/design';
import { localClock, parse as parseQuickAdd, type QuickAddParse } from '@shared/quickadd/parser';

/** How long capture waits for the model before it keeps the parser's reading. The task is never held up by it for longer. */
export const INTERPRET_TIMEOUT_MS = 3000;

export interface CapturePlan {
  title: NonEmptyString<200>;
  notes: BoundedString<10000> | null;
  taskType: 'action' | 'plan';
  dueDate: IsoDateTime | null;
  dueAllDay: boolean;
  /** The text said "every ...": nothing can be created for that yet, so it stays in the title. */
  repeatIgnored: boolean;
  /** The parser guessed ("morning", "at 5"): say what it understood so a wrong guess gets noticed. */
  approx: boolean;
  /** What the typed marks (`#project`, `@tag`, `!high`, `~30m`) say. */
  marks: CaptureMarks;
  /** The text was changed (a mark, date or time lifted out, a title written by the model). */
  interpreted: boolean;
}

export interface CaptureMarks {
  project: { id: ProjectId; title: string } | null;
  tags: readonly { id: TagId; title: string }[];
  newTags: readonly TagTitle[];
  priority: Priority | null;
  estimateMinutes: number | null;
}

export type CaptureNames = MarkNames<ProjectId, TagId>;
const NO_NAMES: CaptureNames = { projects: [], tags: [] };
const NO_MARKS: CaptureMarks = { project: null, tags: [], newTags: [], priority: null, estimateMinutes: null };

/** The marks in the text, and the text without them. Text that is nothing but marks is left alone: a task needs a title. */
function liftMarks(text: NonEmptyString<200>, names: CaptureNames): { marks: CaptureMarks; title: NonEmptyString<200> } {
  const read = readMarks(text, names);
  const title = parseQuickAddTitle(read.rest);
  if (!title.ok) return { marks: NO_MARKS, title: text };
  return {
    title: title.value,
    marks: {
      project: names.projects.find(p => p.id === read.projectId) ?? null,
      tags: read.tagIds.flatMap(id => names.tags.find(tag => tag.id === id) ?? []),
      newTags: read.newTags.flatMap(name => { const parsed = parseSchema(TagTitleSchema, name); return parsed.ok ? [parsed.value] : []; }),
      priority: read.priority,
      estimateMinutes: read.estimateMinutes,
    },
  };
}

export interface CaptureDeps {
  parse: (text: string, now: string) => QuickAddParse;
  interpret: (rest: string, signal: AbortSignal) => Promise<{ title: string; notes: string | null; task_type: 'action' | 'plan' } | null>;
}

export function dueFromParse(p: Pick<QuickAddParse, 'date' | 'time'>): { dueDate: IsoDateTime; dueAllDay: boolean } | null {
  if (!p.date) return null;
  if (!p.time) {
    const day = parseDueDateTime(p.date);
    return day.ok ? { dueDate: day.value, dueAllDay: true } : null;
  }
  // A wall-clock time in the browser's own zone, like the parser's clock; a time that does not exist (spring forward) shifts forward.
  const at = new Date(`${p.date}T${p.time}:00`);
  if (Number.isNaN(at.getTime())) return null;
  const instant = parseDueDateTime(at.toISOString());
  return instant.ok ? { dueDate: instant.value, dueAllDay: false } : null;
}

/**
 * Turn what was typed into a task: the marks are lifted out first, then the shared parser (`shared/quickadd`) lifts out the date and time, the model (Workers AI) writes
 * the title, notes and type from what is left. Every step degrades to the one before it, down to the typed text as the
 * title, so capture works offline and with the model off.
 */
export async function planCapture(text: string, deps: CaptureDeps, now: Date = new Date(), names: CaptureNames = NO_NAMES): Promise<Result<CapturePlan, string>> {
  const typed = parseQuickAddTitle(text);
  if (!typed.ok) return err(typed.error);
  const { marks, title: unmarked } = liftMarks(typed.value, names);
  const plain: CapturePlan = { title: unmarked, notes: null, taskType: 'action', dueDate: null, dueAllDay: true, repeatIgnored: false, approx: false, marks, interpreted: unmarked !== typed.value };

  let parsed: QuickAddParse;
  try {
    parsed = deps.parse(unmarked, localClock(now));
  } catch (e) {
    console.warn('[quick-add] parser unavailable', e);
    return ok(plain);
  }
  if (parsed.recurrence) return ok({ ...plain, repeatIgnored: true });

  const rest = parsed.rest.trim();
  const due = rest ? dueFromParse(parsed) : null;
  if (!rest) return ok(plain);

  let title = parseQuickAddTitle(rest);
  let notes: BoundedString<10000> | null = null;
  let taskType: 'action' | 'plan' = 'action';
  const signal = AbortSignal.timeout(INTERPRET_TIMEOUT_MS);
  const model = await deps.interpret(rest, signal).catch(() => null);
  if (model) {
    const modelTitle = parseQuickAddTitle(model.title);
    if (modelTitle.ok) {
      title = modelTitle;
      const modelNotes = model.notes?.trim() || null;
      const parsedNotes = modelNotes !== null ? parseSchema(boundedStringSchema(10000), modelNotes) : null;
      // The task's notes limit is 10,000 characters; longer model output is dropped rather than failing the edit.
      notes = parsedNotes?.ok ? parsedNotes.value : null;
      taskType = model.task_type;
    }
  }
  if (!title.ok) return ok(plain);

  const interpreted = due !== null || title.value !== typed.value || notes !== null || taskType !== 'action';
  return ok({
    title: title.value,
    notes,
    taskType,
    dueDate: due?.dueDate ?? null,
    dueAllDay: due?.dueAllDay ?? true,
    repeatIgnored: false,
    approx: due !== null && parsed.approx,
    marks,
    interpreted,
  });
}

const liveDeps = (config: ApiConfig): CaptureDeps => ({
  parse: parseQuickAdd,
  interpret: async (rest, signal) => {
    const res = await api.interpretQuickAdd(rest, config, signal);
    return res.kind === 'ok' ? res.value : null;
  },
});

export function describeCapture(plan: CapturePlan): string | null {
  if (plan.repeatIgnored) return 'Repeating tasks are created in Routines, so this was added as a one-off with the repeat left in its title.';
  if (!plan.interpreted) return null;
  const { project, tags, newTags, priority, estimateMinutes } = plan.marks;
  const marks = [
    ...(project ? [`in ${project.title}`] : []),
    ...(priority !== null && priority !== 'none' ? [`${PRIORITY_LABELS[priority].toLowerCase()} priority`] : []),
    ...(estimateMinutes !== null ? [`takes ${formatEstimate(estimateMinutes)}`] : []),
    ...tags.map(tag => `@${tag.title}`),
    ...newTags.map(title => `new tag @${title}`),
  ].map(part => ` · ${part}`).join('');
  const due = plan.dueDate ? ` · due ${dueDateLabel({ due_date: plan.dueDate, due_all_day: plan.dueAllDay })}` : '';
  return `Added “${plan.title}”${due}${marks}${plan.approx ? ' (guessed from a vague time; edit it if that is wrong)' : ''}`;
}

export interface CaptureHandle {
  /** False only when the text cannot be a task (empty, too long): keep it in the box. */
  accepted: boolean;
  /** Settles when the date, time and model's title have been applied (or skipped). Never rejects. */
  refined: Promise<void>;
}

/**
 * The quick-add entry point for the add boxes. The task is queued as typed straight away, exactly as before, so capture
 * is instant and survives a reload or going offline mid-read. Then the parser and the model read the text, and the
 * result is applied to that task as an ordinary edit (title, notes, type, due date) unless the task was changed
 * or removed in the meantime.
 */
export function captureTask(
  text: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  deps: CaptureDeps = liveDeps(config),
  now: Date = new Date(),
): CaptureHandle {
  const typed = parseQuickAddTitle(text);
  if (!typed.ok) {
    dispatch({ type: 'SET_TOAST', message: typed.error });
    return { accepted: false, refined: Promise.resolve() };
  }
  const refined = (async () => {
    const created = createTaskAction(typed.value, config, dispatch);
    const { projects, tags } = await loadView(config.apiBase);
    const plan = await planCapture(typed.value, deps, now, { projects: projects.filter(project => project.status === 'active'), tags });
    const id = await created;
    if (!plan.ok) return;
    const p = plan.value;
    if (p.repeatIgnored) dispatch({ type: 'SET_TOAST', message: describeCapture(p) });
    if (!p.interpreted) return;
    const { project, tags: marked, newTags, priority, estimateMinutes } = p.marks;
    let titleApplied = false;
    await refineTaskAction(id, config, dispatch, current => {
      // Each field is filled in only if the user has not touched it since the task was created as typed.
      const titleFree = current.title === typed.value;
      const patch: TaskEdit = {
        ...(titleFree ? { title: p.title } : {}),
        ...(p.notes !== null && !current.notes ? { notes: p.notes } : {}),
        ...(p.taskType !== 'action' && current.task_type === 'action' ? { task_type: p.taskType } : {}),
        ...(p.dueDate && !current.due_date ? { due_date: p.dueDate, due_all_day: p.dueAllDay } : {}),
        ...(project && !current.project_id ? { project_id: project.id } : {}),
        ...(priority !== null && current.priority === 'none' ? { priority } : {}),
        ...(estimateMinutes !== null && current.estimate_minutes === null ? { estimate_minutes: estimateMinutes } : {}),
        ...(marked.length + newTags.length > 0 ? { tags: { add: marked.map(tag => tag.id), remove: [], create: newTags } } : {}),
      };
      if (Object.keys(patch).length === 0) return null;
      titleApplied = titleFree;
      return patch;
    });
    if (titleApplied && !p.repeatIgnored) dispatch({ type: 'SET_TOAST', message: describeCapture(p) });
  })().catch(e => { console.warn('[quick-add] refinement failed', e); });
  return { accepted: true, refined };
}
