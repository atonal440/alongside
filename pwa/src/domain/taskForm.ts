import { ok, err, type Result } from '@shared/result';
import {
  parseNonEmpty,
  parseBounded,
  parseDueDateTime,
  parseIsoDate,
  type IsoDateTime,
  type NonEmptyString,
  type BoundedString,
} from '@shared/parse';
import {
  TASK_TITLE_MAX,
  TASK_NOTES_MAX,
  TASK_KICKOFF_MAX,
  TASK_SESSION_LOG_MAX,
} from '@shared/wire/rows';
import { localDateOf } from '../utils/design';
import type { Task } from '../types';
import type { TaskUpdatePatch } from './taskMutations';

export interface TaskFormInput {
  title: string;
  notes: string;
  kickoffNote: string;
  dueDate: string;
  sessionLog: string;
  deferKind: 'none' | 'until' | 'someday';
  deferUntil: string;
  // Original ISO timestamp from task.defer_until — preserved when deferUntil
  // date is unchanged, so editing unrelated fields doesn't silently shift time.
  existingDeferUntil?: string;
  // Original due_date/due_all_day — preserved when the date-only picker's
  // value still matches its viewer-local date, so editing an unrelated field
  // doesn't silently collapse a due_date with a real time-of-day (e.g. one
  // set via MCP/REST) down to the noon-UTC all-day anchor. Mirrors
  // existingDeferUntil. This picker can only ever express all-day intent, so
  // a genuinely *changed* date always ends up due_all_day: true.
  existingDueDate?: string;
  existingDueAllDay?: boolean;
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

  // dueDate — empty → null, non-empty → IsoDateTime (the date-only picker
  // value is anchored to noon UTC — see shared/parse/primitives.ts DueDateTimeSchema).
  // Preserve the original due_date/due_all_day when the picker's date is
  // unchanged, so editing an unrelated field doesn't silently collapse a
  // due_date with a real time-of-day to the noon-UTC all-day anchor (mirrors
  // existingDeferUntil).
  let dueDate: IsoDateTime | null = null;
  let dueAllDay: boolean | null = null; // Null exactly when there is no due date; the worker refuses any other pairing.
  if (input.dueDate !== '') {
    dueAllDay = true;
    if (input.existingDueDate && localDateOf(input.existingDueDate) === input.dueDate) {
      dueDate = input.existingDueDate as IsoDateTime;
      dueAllDay = input.existingDueAllDay ?? true;
    } else {
      const r = parseDueDateTime(input.dueDate);
      if (r.ok) {
        dueDate = r.value;
      } else {
        errors.dueDate = r.error[0]?.message ?? 'Invalid date.';
      }
    }
  }

  // deferUntil — required when deferKind === 'until', forbidden otherwise
  let deferUntil: IsoDateTime | null = null;
  if (input.deferKind === 'until') {
    if (!input.deferUntil) {
      errors.deferUntil = 'Please select a date.';
    } else {
      const dateResult = parseIsoDate(input.deferUntil);
      if (!dateResult.ok) {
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
    session_log: sessionLog,
    defer_kind: input.deferKind,
    defer_until: deferUntil,
    ...(input.deferKind === 'none' ? {} : { focused_until: null }),
  };

  return ok(patch);
}

/** The stored values an edit form was opened on. */
export type TaskFormOrigin = Pick<Task, 'title' | 'notes' | 'kickoff_note' | 'session_log' | 'due_date' | 'defer_kind' | 'defer_until'>;

/**
 * The part of a parsed form the user actually changed since opening it. A sync can bring in another
 * device's edit while the form is open; sending the untouched fields too would write the older values
 * back over that edit, and the revision guard could not tell.
 */
export function changedTaskFields(patch: TaskUpdatePatch, opened: TaskFormOrigin): TaskUpdatePatch {
  const { title, notes, kickoff_note, session_log, due_date, due_all_day, defer_kind, defer_until, focused_until } = patch;
  return {
    ...(title !== undefined && title !== opened.title ? { title } : {}),
    ...(notes !== undefined && notes !== (opened.notes || null) ? { notes } : {}),
    ...(kickoff_note !== undefined && kickoff_note !== (opened.kickoff_note || null) ? { kickoff_note } : {}),
    ...(session_log !== undefined && session_log !== (opened.session_log || null) ? { session_log } : {}),
    ...(due_date !== undefined && due_all_day !== undefined && due_date !== opened.due_date ? { due_date, due_all_day } : {}),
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
