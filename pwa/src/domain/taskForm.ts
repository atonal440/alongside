import { ok, err, type Result } from '@shared/result';
import {
  parseNonEmpty,
  parseBounded,
  parseDueDateTime,
  parseIsoDate,
  type IsoDateTime,
  type NonEmptyString,
  type BoundedString,
  type ProjectId,
  type TaskType,
  type Timezone,
} from '@shared/parse';
import { localParts, parseTemporalPoint, parseTemporalPointText, storedDateRoleProblem, temporalPointText, type TemporalPointText } from '@shared/temporal';
import {
  TASK_TITLE_MAX,
  TASK_NOTES_MAX,
  TASK_KICKOFF_MAX,
  TASK_SESSION_LOG_MAX,
} from '@shared/wire/rows';
import { localDateOf } from '../utils/design';
import { browserZone, zonedInstant } from './routines';
import type { Task } from '../types';
import type { TaskUpdatePatch } from './taskMutations';

export interface TaskFormInput {
  title: string;
  notes: string;
  kickoffNote: string;
  dueDate: string;
  /** A clock time on the due day; empty means all day. */
  dueTime: string;
  startDate: string;
  startTime: string;
  deadlineDate: string;
  deadlineTime: string;
  taskType: TaskType;
  projectId: ProjectId | null;
  sessionLog: string;
  deferKind: 'none' | 'until' | 'someday';
  deferUntil: string;
  // Original ISO timestamp from task.defer_until — preserved when deferUntil
  // date is unchanged, so editing unrelated fields doesn't silently shift time.
  existingDeferUntil?: string;
  // The original due date — kept as stored while the form still shows its day and time, because an
  // all-day value is not midnight and a clock time can fall twice on the day clocks change.
  existingDueDate?: string;
  existingDueAllDay?: boolean;
  /** The hard dates as stored, for the same reason. Each also keeps the zone it was entered in. */
  existingStart?: TemporalPointText | null;
  existingDeadline?: TemporalPointText | null;
}

/** A day and a clock time as a form shows them, each empty when unset. A time without a day means nothing. */
export interface DayTime { day: string; time: string }

const EMPTY: DayTime = { day: '', time: '' };

/** How the form shows a due date. */
export function dueFields(dueDate: string | null | undefined, allDay: boolean | null | undefined): DayTime {
  if (!dueDate) return EMPTY;
  return { day: localDateOf(dueDate), time: allDay === false ? localParts(Date.parse(dueDate), browserZone()).time : '' };
}

/** How the form shows a start date or a deadline, in the zone it was entered in. */
export function pointFields(text: string | null | undefined): DayTime {
  const point = text ? parseTemporalPointText(text) : null;
  if (!point?.ok) return EMPTY;
  if (point.value.kind === 'date') return { day: point.value.date, time: '' };
  const { date, time } = localParts(Date.parse(point.value.at), point.value.timezone);
  return { day: date, time };
}

/** The zone a hard date is in when that is not the browser's, to say so beside it. */
export function foreignZone(text: string | null | undefined): Timezone | null {
  const point = text ? parseTemporalPointText(text) : null;
  return point?.ok && point.value.timezone !== browserZone() ? point.value.timezone : null;
}

const same = (a: DayTime, b: DayTime) => a.day === b.day && a.time === b.time;
/** "7/3/26" typed into a date box is the year 26, which is a complete date to the browser. */
const badYear = (day: string) => /^\d{4}-/.test(day) && day < '1970';
const BAD_YEAR = 'Check the year; it needs four digits.';
const NO_SUCH_TIME = 'That time does not exist on that day, because the clocks change.';

/** A start date or deadline from its fields; an unchanged one stays as stored. */
function parsePoint(fields: DayTime, existing: TemporalPointText | null | undefined): Result<TemporalPointText | null, string> {
  if (existing && same(fields, pointFields(existing))) return ok(existing);
  if (fields.day === '') return ok(null);
  if (badYear(fields.day)) return err(BAD_YEAR);
  const timezone = foreignZone(existing) ?? browserZone();
  if (fields.time !== '' && !parseIsoDate(fields.day).ok) return err('Invalid date.');
  const at = fields.time === '' ? null : zonedInstant(fields.day, fields.time, timezone);
  if (fields.time !== '' && at === null) return err(NO_SUCH_TIME);
  const point = parseTemporalPoint(at === null ? { kind: 'date', date: fields.day, timezone } : { kind: 'instant', at: `${at.toISOString().slice(0, 16)}:00Z`, timezone });
  return point.ok ? ok(temporalPointText(point.value)) : err('Invalid date.');
}

export type FieldErrors = Partial<Record<keyof TaskFormInput, string>>;

// Parse a full edit-form submission into a typed update patch.
// Returns field-scoped errors (one per field) on validation failure.
// Three-layer contract: form parses for UX; domain re-guards; server re-validates.
export function parseTaskForm(input: TaskFormInput): Result<TaskUpdatePatch, FieldErrors> {
  const errors: FieldErrors = {};

  // title — validate using trimmed length (mirrors rowTitleSchema in shared/wire/rows.ts)
  // but preserve the original value so a round-trip through EditView never silently
  // rewrites stored whitespace (e.g. a title imported as "  Foo  " stays "  Foo  ").
  let title: NonEmptyString<200> | undefined;
  const titleTrimmed = input.title.trim();
  if (titleTrimmed.length === 0) {
    errors.title = 'Title is required.';
  } else if (titleTrimmed.length > TASK_TITLE_MAX) {
    errors.title = `Title must be ${TASK_TITLE_MAX} characters or fewer.`;
  } else {
    title = input.title as NonEmptyString<200>;
  }

  // notes — optional, ≤10 000
  let notes: BoundedString<typeof TASK_NOTES_MAX> | null = null;
  if (input.notes !== '') {
    const r = parseBounded(TASK_NOTES_MAX, input.notes);
    if (r.ok) {
      notes = r.value;
    } else {
      errors.notes = r.error[0]?.message ?? 'Notes too long.';
    }
  }

  // kickoffNote — optional, ≤2 000
  let kickoffNote: BoundedString<typeof TASK_KICKOFF_MAX> | null = null;
  if (input.kickoffNote !== '') {
    const r = parseBounded(TASK_KICKOFF_MAX, input.kickoffNote);
    if (r.ok) {
      kickoffNote = r.value;
    } else {
      errors.kickoffNote = r.error[0]?.message ?? 'Kickoff note too long.';
    }
  }

  // sessionLog — optional, ≤10 000
  let sessionLog: BoundedString<typeof TASK_SESSION_LOG_MAX> | null = null;
  if (input.sessionLog !== '') {
    const r = parseBounded(TASK_SESSION_LOG_MAX, input.sessionLog);
    if (r.ok) {
      sessionLog = r.value;
    } else {
      errors.sessionLog = r.error[0]?.message ?? 'Session note too long.';
    }
  }

  // dueDate — empty → null. A day alone is all-day, anchored to noon UTC (see shared/parse/primitives.ts
  // DueDateTimeSchema); with a time it is that clock time in the browser's zone.
  let dueDate: IsoDateTime | null = null;
  let dueAllDay: boolean | null = null; // Null exactly when there is no due date; the worker refuses any other pairing.
  const due = { day: input.dueDate, time: input.dueTime };
  if (input.existingDueDate && same(due, dueFields(input.existingDueDate, input.existingDueAllDay))) {
    dueDate = input.existingDueDate as IsoDateTime;
    dueAllDay = input.existingDueAllDay ?? true;
  } else if (due.day !== '') {
    dueAllDay = due.time === '';
    const day = parseDueDateTime(due.day);
    const at = day.ok && due.time !== '' ? zonedInstant(due.day, due.time, browserZone()) : null;
    const r = at ? parseDueDateTime(at.toISOString()) : day;
    if (badYear(due.day)) errors.dueDate = BAD_YEAR;
    else if (!r.ok) errors.dueDate = r.error[0]?.message ?? 'Invalid date.';
    else if (due.time !== '' && at === null) errors.dueDate = NO_SUCH_TIME;
    else dueDate = r.value;
  }

  // The hard dates. The worker refuses a start that leaves no time before the deadline, so say so here.
  const start = parsePoint({ day: input.startDate, time: input.startTime }, input.existingStart);
  const deadline = parsePoint({ day: input.deadlineDate, time: input.deadlineTime }, input.existingDeadline);
  if (!start.ok) errors.startDate = start.error;
  if (!deadline.ok) errors.deadlineDate = deadline.error;
  if (start.ok && deadline.ok && (start.value !== (input.existingStart ?? null) || deadline.value !== (input.existingDeadline ?? null))) {
    const problem = storedDateRoleProblem({ available_from: start.value, deadline: deadline.value });
    if (problem) errors.deadlineDate = 'The deadline has to be after the start.';
  }

  // deferUntil — required when deferKind === 'until', forbidden otherwise
  let deferUntil: IsoDateTime | null = null;
  if (input.deferKind === 'until') {
    if (!input.deferUntil) {
      errors.deferUntil = 'Please select a date.';
    } else {
      const dateResult = parseIsoDate(input.deferUntil);
      if (badYear(input.deferUntil)) {
        errors.deferUntil = BAD_YEAR;
      } else if (!dateResult.ok) {
        errors.deferUntil = 'Invalid date.';
      } else {
        // Preserve the original timestamp when date is unchanged so editing an
        // unrelated field doesn't silently shift e.g. 17:00 UTC to 09:00 local.
        const existingDate = input.existingDeferUntil ? localDateOf(input.existingDeferUntil) : undefined;
        if (existingDate === dateResult.value && input.existingDeferUntil) {
          deferUntil = input.existingDeferUntil as IsoDateTime;
        } else {
          // New date (or no existing timestamp) → normalize to 9am local.
          deferUntil = new Date(`${dateResult.value}T09:00:00`).toISOString() as IsoDateTime;
        }
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return err(errors);
  }

  const patch: TaskUpdatePatch = {
    title: title!,
    notes,
    kickoff_note: kickoffNote,
    due_date: dueDate,
    due_all_day: dueAllDay,
    available_from: start.ok ? start.value : null,
    deadline: deadline.ok ? deadline.value : null,
    task_type: input.taskType,
    project_id: input.projectId,
    session_log: sessionLog,
    defer_kind: input.deferKind,
    defer_until: deferUntil,
    ...(input.deferKind === 'none' ? {} : { focused_until: null }),
  };

  return ok(patch);
}

/** The stored values an edit form was opened on. */
export type TaskFormOrigin = Pick<Task, 'title' | 'notes' | 'kickoff_note' | 'session_log' | 'due_date' | 'due_all_day' | 'available_from' | 'deadline' | 'task_type' | 'project_id' | 'defer_kind' | 'defer_until'>;

/**
 * The part of a parsed form the user actually changed since opening it. A sync can bring in another
 * device's edit while the form is open; sending the untouched fields too would write the older values
 * back over that edit, and the revision guard could not tell.
 */
export function changedTaskFields(patch: TaskUpdatePatch, opened: TaskFormOrigin): TaskUpdatePatch {
  const { title, notes, kickoff_note, session_log, due_date, due_all_day, available_from, deadline, task_type, project_id, defer_kind, defer_until, focused_until } = patch;
  return {
    ...(title !== undefined && title !== opened.title ? { title } : {}),
    ...(notes !== undefined && notes !== (opened.notes || null) ? { notes } : {}),
    ...(kickoff_note !== undefined && kickoff_note !== (opened.kickoff_note || null) ? { kickoff_note } : {}),
    ...(session_log !== undefined && session_log !== (opened.session_log || null) ? { session_log } : {}),
    ...(due_date !== undefined && due_all_day !== undefined && (due_date !== opened.due_date || due_all_day !== (due_date === null ? null : opened.due_all_day ?? true))
      ? { due_date, due_all_day } : {}),
    ...(available_from !== undefined && available_from !== opened.available_from ? { available_from } : {}),
    ...(deadline !== undefined && deadline !== opened.deadline ? { deadline } : {}),
    ...(task_type !== undefined && task_type !== opened.task_type ? { task_type } : {}),
    ...(project_id !== undefined && project_id !== opened.project_id ? { project_id } : {}),
    ...(defer_kind !== undefined && defer_until !== undefined && (defer_kind !== opened.defer_kind || defer_until !== opened.defer_until)
      ? { defer_kind, defer_until, ...(focused_until !== undefined ? { focused_until } : {}) } : {}),
  };
}

// Parse a quick-add title (AddBar). Returns a human error string on failure.
export function parseQuickAddTitle(raw: string): Result<NonEmptyString<200>, string> {
  const r = parseNonEmpty(TASK_TITLE_MAX, raw);
  if (!r.ok) {
    return err(r.error[0]?.message ?? 'Title is required.');
  }
  return ok(r.value);
}
