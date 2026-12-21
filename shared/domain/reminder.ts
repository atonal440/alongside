import {
  parseSchema,
  type IsoDateTime,
  type MinuteInstant,
  type NonEmptyString,
  type ReminderId,
  type StoredText,
  type TaskId,
  type ValidationError,
} from '../parse';
import {
  parseReminderTriggerText,
  type ReminderTrigger,
} from '../reminders';
import { err, ok, type Result } from '../result';
import type { Reminder } from '../types';
import { REMINDER_TITLE_MAX, ReminderRowSchema } from '../wire/rows';

export type ReminderTarget =
  | {
    kind: 'task';
    taskId: TaskId;
    title: NonEmptyString<typeof REMINDER_TITLE_MAX> | null;
    trigger: ReminderTrigger;
  }
  | {
    kind: 'standalone';
    taskId: null;
    title: NonEmptyString<typeof REMINDER_TITLE_MAX>;
    trigger: Extract<ReminderTrigger, { kind: 'at' }>;
  };

export type ReminderSnooze =
  | { kind: 'none' }
  | { kind: 'snoozed'; until: MinuteInstant; fireAt: MinuteInstant };

export interface ReminderDomain {
  id: ReminderId;
  notes: StoredText | null;
  target: ReminderTarget;
  status: Reminder['status'];
  pastDue: Reminder['past_due'];
  expiresAfterMinutes: number;
  snooze: ReminderSnooze;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  row: Reminder;
}

export function reminderFromRow(row: Reminder): Result<ReminderDomain, ValidationError[]> {
  const parsed = parseSchema(ReminderRowSchema, row);
  if (!parsed.ok) return err(parsed.error);
  const trigger = parseReminderTriggerText(parsed.value.trigger_json);
  if (!trigger.ok) {
    return err(trigger.error.map(issue => ({ ...issue, path: ['trigger_json', ...issue.path] })));
  }

  let target: ReminderTarget;
  if (parsed.value.task_id !== null) {
    target = {
      kind: 'task',
      taskId: parsed.value.task_id,
      title: parsed.value.title,
      trigger: trigger.value,
    };
  } else {
    if (parsed.value.title === null) {
      return err([{ path: ['title'], code: 'missing_title', message: 'A reminder without a task needs a title.' }]);
    }
    if (trigger.value.kind !== 'at') {
      return err([{ path: ['trigger_json'], code: 'missing_task', message: 'A reminder without a task must use a fixed time trigger.' }]);
    }
    target = {
      kind: 'standalone',
      taskId: null,
      title: parsed.value.title,
      trigger: trigger.value,
    };
  }

  const snooze: ReminderSnooze = parsed.value.snoozed_until !== null && parsed.value.snoozed_fire_at !== null
    ? { kind: 'snoozed', until: parsed.value.snoozed_until, fireAt: parsed.value.snoozed_fire_at }
    : { kind: 'none' };

  return ok({
    id: parsed.value.id,
    notes: parsed.value.notes,
    target,
    status: parsed.value.status,
    pastDue: parsed.value.past_due,
    expiresAfterMinutes: parsed.value.expires_after_minutes,
    snooze,
    createdAt: parsed.value.created_at,
    updatedAt: parsed.value.updated_at,
    row: parsed.value,
  });
}
