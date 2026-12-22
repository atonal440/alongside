import type { Dispatch } from 'react';
import { ok, err, type Result } from '@shared/result';
import { boundedStringSchema, parseDueDateTime, parseSchema, type BoundedString, type IsoDateTime, type MinuteInstant, type NonEmptyString, type ProjectId } from '@shared/parse';
import { api } from '../api/endpoints';
import type { ApiConfig } from '../api/client';
import { createRoutineAction, createTaskAction, refineTaskAction } from '../context/actions';
import type { TaskUpdatePatch } from '../domain/taskMutations';
import type { AppAction } from '../context/reducer';
import { parseQuickAddTitle } from '../domain/taskForm';
import { browserZone, firstOccurrence, isAllDay, occurrenceLabel, ruleLabel, scheduleFor, type Schedule } from '../domain/routines';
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
  /** The parser guessed ("morning", "at 5"): say what it understood so a wrong guess gets noticed. */
  approx: boolean;
  /** The text was changed (a date or time lifted out, a title written by the model). */
  interpreted: boolean;
}

export interface CaptureDeps {
  parse: (text: string, now: string) => QuickAddParse;
  interpret: (rest: string, signal: AbortSignal) => Promise<{ title: string; notes: string | null; task_type: 'action' | 'plan' } | null>;
}

/** What "water plants every sunday" would create. */
export interface RoutinePlan {
  title: NonEmptyString<200>;
  schedule: Schedule;
  /** When it first happens. */
  first: MinuteInstant;
  /** The parser guessed at the time. */
  approx: boolean;
}

/**
 * Words that limit a repeat, looked for in the typed text because the parser reads "until 5pm" as a plain time. It has
 * no way to say when a repeat ends or what it skips, so a routine made from such text would run too often or for ever.
 * A match only costs a routine: the text becomes a task and the person is told.
 */
const A_DAY = '(?:the )?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun)[a-z]*|next|end|tomorrow|christmas|\\d+(?:st|nd|rd|th)|\\d+[/-]\\d+)';
const LIMITS_REPEAT = new RegExp(
  "\\b(?:until|till|except|excluding|besides|unless|ending|ends|up to|but not|not (?:on|in|at|during)"
  + `|(?:through|thru|before|by|to) ${A_DAY}`
  + '|for (?!the (?:day|week|month|year))(?:the next |next )?(?:a (?:few |couple (?:of )?)?|[a-z]+ |\\d+ )?(?:more )?(?:days?|weeks?|months?|years?)'
  + "|(?:\\d+|[a-z]+) times$)\\b|'til\\b", 'i');
/** Left in the title, these mean the text held a second repeat or a start the parser didn't read. */
const SECOND_REPEAT = /\b(?:every|starting|beginning)\b|\b(?:daily|weekly|monthly|yearly|and)$/i;

/** Whether the text says to repeat, and the routine it stands for; `unusable` when no routine can hold that repeat. */
export function readRepeat(text: string, parse: CaptureDeps['parse'] = parseQuickAdd, now: Date = new Date()): { kind: 'none' } | { kind: 'unusable' } | { kind: 'routine'; routine: RoutinePlan } {
  let parsed: QuickAddParse;
  try { parsed = parse(text, localClock(now)); } catch { return { kind: 'none' }; }
  if (!parsed.recurrence) return { kind: 'none' };
  const title = parseQuickAddTitle(parsed.rest);
  if (!title.ok || LIMITS_REPEAT.test(text.trim()) || SECOND_REPEAT.test(title.value)) return { kind: 'unusable' };
  const schedule = scheduleFor(parsed.recurrence, parsed.date ?? localClock(now).slice(0, 10), parsed.time, browserZone());
  const first = schedule.ok ? firstOccurrence(schedule.value) : null;
  if (!schedule.ok || first === null) return { kind: 'unusable' };
  return { kind: 'routine', routine: { title: title.value, schedule: schedule.value, first, approx: parsed.approx } };
}

/** "Weekly on Sun · first Tomorrow at 9:00 AM", for the line under the box and the toast. */
export function describeRoutine({ schedule, first, approx }: RoutinePlan, now: Date = new Date()): string {
  return `${ruleLabel(schedule.rrule)} · first ${occurrenceLabel(first, isAllDay(schedule), now)}${approx ? ' (guessed from a vague time)' : ''}`;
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
 * Turn what was typed into a task: the shared parser (`shared/quickadd`) lifts out the date and time, the model (Workers AI) writes
 * the title, notes and type from what is left. Every step degrades to the one before it, down to the typed text as the
 * title, so capture works offline and with the model off.
 */
export async function planCapture(text: string, deps: CaptureDeps, now: Date = new Date()): Promise<Result<CapturePlan, string>> {
  const typed = parseQuickAddTitle(text);
  if (!typed.ok) return err(typed.error);
  const plain: CapturePlan = { title: typed.value, notes: null, taskType: 'action', dueDate: null, dueAllDay: true, approx: false, interpreted: false };

  let parsed: QuickAddParse;
  try {
    parsed = deps.parse(typed.value, localClock(now));
  } catch (e) {
    console.warn('[quick-add] parser unavailable', e);
    return ok(plain);
  }
  // Repeating text only gets this far when it is to stay a task, or is a repeat no routine can hold: it is kept as typed.
  if (parsed.recurrence) return ok(plain);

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
    approx: due !== null && parsed.approx,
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
  if (!plan.interpreted) return null;
  const due = plan.dueDate ? ` · due ${dueDateLabel({ due_date: plan.dueDate, due_all_day: plan.dueAllDay })}` : '';
  return `Added “${plan.title}”${due}${plan.approx ? ' (guessed from a vague time; edit it if that is wrong)' : ''}`;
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
 * or removed in the meantime. `projectId` files it in the project on show.
 *
 * Text that repeats ("every sunday") creates a routine instead, titled with what the parser leaves, so what is made is
 * what the box previewed. `asTask` keeps such text as a plain task, unchanged.
 */
export function captureTask(
  text: string,
  config: ApiConfig,
  dispatch: Dispatch<AppAction>,
  { projectId = null, asTask = false }: { projectId?: ProjectId | null; asTask?: boolean } = {},
  deps: CaptureDeps = liveDeps(config),
  now: Date = new Date(),
): CaptureHandle {
  const typed = parseQuickAddTitle(text);
  if (!typed.ok) {
    dispatch({ type: 'SET_TOAST', message: typed.error });
    return { accepted: false, refined: Promise.resolve() };
  }
  const repeat = asTask ? null : readRepeat(typed.value, deps.parse, now);
  const refined = (async () => {
    if (repeat?.kind === 'routine') {
      const { title, schedule } = repeat.routine;
      await createRoutineAction({ title, notes: null, taskType: 'action', catchUp: 'next', projectId }, schedule, config, dispatch);
      dispatch({ type: 'SET_TOAST', message: `Added routine “${title}” · ${describeRoutine(repeat.routine, now)}` });
      return;
    }
    const created = createTaskAction(typed.value, config, dispatch, projectId);
    const plan = await planCapture(typed.value, deps, now);
    const id = await created;
    if (!plan.ok) return;
    const p = plan.value;
    if (repeat?.kind === 'unusable') {
      dispatch({ type: 'SET_TOAST', message: "Couldn't make a routine from that, so it was added as a task with the text unchanged." });
      return;
    }
    if (!p.interpreted) return;
    let titleApplied = false;
    await refineTaskAction(id, config, dispatch, current => {
      // Each field is filled in only if the user has not touched it since the task was created as typed.
      const titleFree = current.title === typed.value;
      const patch: TaskUpdatePatch = {
        ...(titleFree ? { title: p.title } : {}),
        ...(p.notes !== null && !current.notes ? { notes: p.notes } : {}),
        ...(p.taskType !== 'action' && current.task_type === 'action' ? { task_type: p.taskType } : {}),
        ...(p.dueDate && !current.due_date ? { due_date: p.dueDate, due_all_day: p.dueAllDay } : {}),
      };
      if (Object.keys(patch).length === 0) return null;
      titleApplied = titleFree;
      return patch;
    });
    if (titleApplied) dispatch({ type: 'SET_TOAST', message: describeCapture(p) });
  })().catch(e => { console.warn('[quick-add] refinement failed', e); });
  return { accepted: true, refined };
}
