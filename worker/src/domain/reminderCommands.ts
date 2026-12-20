import { parseRevision, parseSchema, type EventInstant, type Timezone } from '@shared/parse';
import { reminderTriggerText, resolveReminder } from '@shared/reminders';
import type { Task } from '@shared/types';
import type { ChangesResult, CommandEnvelope } from '@shared/wire/commands';
import { ReminderRowSchema } from '@shared/wire/rows';
import type { EntitySnapshot } from '@shared/wire/versions';
import { reminderFromRow } from '@shared/domain/reminder';
import { CommandError, creationConflict, entityCommandConflict } from './commands';
import type { Plan, ReminderRow } from './Op';
import { invalidInput } from './temporalFoundation';

type Command = CommandEnvelope['commands'][number];
type ReminderCommand = Extract<Command, { kind: `reminder.${string}` }>;
export const isReminderCommand = (command: Command): command is ReminderCommand => command.kind.startsWith('reminder.');

/** What the firing time depends on, read in the same transaction as the plan. */
export interface ReminderContext { tasks: Task[]; planningZone: Timezone | null }

const exhausted = (path: string[]) => new CommandError({ code: 'revision_exhausted', path, message: 'Entity or workspace revision reached its supported limit.',
  retryable: false, recoveryHint: 'Contact the administrator; do not reset a revision.' });
const invalid = (path: string[], code: string, message: string) => new CommandError(invalidInput([{ path, code, message }]), 400);

/** The row the command would store, after the wire codec's invariants hold. */
function validRow(candidate: unknown, path: string[]) {
  const row = parseSchema(ReminderRowSchema, candidate);
  if (!row.ok) throw new CommandError(invalidInput(row.error.map(issue => ({ ...issue, path: [...path, ...issue.path] }))), 400);
  return row.value;
}

/**
 * A reminder without a task (made before every reminder needed one) has no task to name it or to
 * anchor on, so its edits must keep a title and a fixed time. New reminders always have a task.
 */
function standaloneProblem(taskId: string | null, title: string | null, triggerKind: string, path: string[]): CommandError | null {
  if (taskId !== null) return null;
  if (triggerKind !== 'at') return invalid([...path, 'trigger'], 'missing_task', 'A reminder relative to a task date needs a task; this one has none, so it fires at a fixed time.');
  if (title === null) return invalid([...path, 'title'], 'missing_title', 'A reminder without a task needs a title.');
  return null;
}

export function planReminderCommand(
  input: CommandEnvelope, current: EntitySnapshot, task: EntitySnapshot | null, context: ReminderContext, hash: string, now: EventInstant,
): { plan: Plan; result: ChangesResult } {
  const command = input.commands[0]!;
  if (!isReminderCommand(command) || current.entity !== 'reminder' || current.id !== command.id) throw new Error('Reminder snapshot identity mismatch.');
  const bookkeeping = (result: ChangesResult): Plan['ops'] => [
    { kind: 'command.audit', commandId: input.commandId, actor: input.actor, reason: input.reason ?? null, result }];
  const key = { entity: 'reminder' as const, id: current.id };

  if (command.kind === 'reminder.create') {
    const conflict = creationConflict(input, current);
    if (conflict) throw conflict;
    if (!parseRevision(current.structuralRevision + 1).ok) throw exhausted(['commands', '0', 'expectedStructuralRevision']);
    const rev = parseRevision(1);
    if (!rev.ok) throw new Error('Invalid initial revision.');
    const { title, notes, taskId, trigger, pastDue, expiresAfterMinutes } = command.values;
    const assertions: Plan['assertions'] = [{ kind: 'entity.revision', key, expected: null },
      { kind: 'workspace.structural_revision', expected: command.expectedStructuralRevision }];
    if (task?.entity !== 'task' || task.id !== taskId) throw new Error('Task snapshot identity mismatch.');
    if (task.row === null) throw new CommandError({ code: 'revision_conflict', path: ['commands', '0', 'values', 'taskId'],
      message: 'The task is missing.', retryable: false, currentEntity: task, expectedRevision: null,
      recoveryHint: 'Keep the proposed reminder, pick an existing task, and submit a new command ID.' });
    assertions.push({ kind: 'task.exists', id: taskId });
    const row = validRow({ id: command.id, title, notes, task_id: taskId, trigger_json: reminderTriggerText(trigger), status: 'active',
      past_due: pastDue, expires_after_minutes: expiresAfterMinutes, snoozed_until: null, snoozed_fire_at: null,
      created_at: now, updated_at: now }, ['commands', '0', 'values']);
    const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true,
      changes: [{ entity: 'reminder', id: command.id, before: null, after: { revision: rev.value, row } }], warnings: [],
      refs: command.clientRef === undefined ? {} : { [command.clientRef]: command.id } };
    return { result, plan: { assertions, ops: [{ kind: 'receipt.insert', result }, { kind: 'reminder.insert', row }, ...bookkeeping(result)] } };
  }

  const conflict = entityCommandConflict(input, current);
  if (conflict) throw conflict;
  const before = current.row;
  if (before === null || current.version === null) throw new Error('Reminder snapshot has no live row.');
  const next = parseRevision(current.version.revision + 1);
  if (!next.ok || !parseRevision(current.structuralRevision + 1).ok) throw exhausted(['commands', '0', 'expectedRevision']);
  const reject = (message: string): never => { throw new CommandError({ code: 'invalid_transition', path: ['commands', '0'], message, retryable: false, currentEntity: current,
    recoveryHint: 'Keep the intended change and inspect currentEntity before choosing a valid transition with a new command ID.' }); };
  if (before.status === 'cancelled') reject('A cancelled reminder cannot change; create a new reminder instead.');
  const unsnoozed = { snoozed_until: null, snoozed_fire_at: null };
  let candidate: ReminderRow;
  switch (command.kind) {
    case 'reminder.content.set': {
      const problem = standaloneProblem(before.task_id, command.values.title, JSON.parse(before.trigger_json).kind, ['commands', '0', 'values']);
      if (problem) throw problem;
      candidate = { ...before, title: command.values.title, notes: command.values.notes, updated_at: now };
      break;
    }
    case 'reminder.trigger.set': {
      const { trigger, pastDue, expiresAfterMinutes } = command.values;
      const problem = standaloneProblem(before.task_id, before.title, trigger.kind, ['commands', '0', 'values']);
      if (problem) throw problem;
      // A new time is a new reminder as far as the user is concerned: an acknowledged one re-arms.
      candidate = {
        ...before,
        trigger_json: reminderTriggerText(trigger),
        past_due: pastDue,
        expires_after_minutes: expiresAfterMinutes,
        ...unsnoozed,
        ...(before.status === 'acknowledged' ? { status: 'active' as const } : {}),
        updated_at: now,
      };
      break;
    }
    case 'reminder.status.set':
      if (before.status === command.status) reject(`The reminder is already ${command.status}.`);
      candidate = { ...before, status: command.status, ...unsnoozed, updated_at: now };
      break;
    case 'reminder.snooze': {
      if (before.status !== 'active') reject(`Only an active reminder can be snoozed; this one is ${before.status}.`);
      const resolution = resolveReminder(before, context.tasks, context.planningZone);
      if (resolution.state !== 'scheduled') return reject(`The reminder has no firing to snooze (${resolution.state === 'waiting' ? resolution.reason : resolution.state}).`);
      if (Date.parse(command.until) <= Date.parse(now)) throw invalid(['commands', '0', 'until'], 'not_future', 'Snooze until a time in the future.');
      // A snooze only delays: a time at or before the current due time would make the reminder fire sooner.
      if (Date.parse(command.until) <= Date.parse(resolution.dueAt)) throw invalid(['commands', '0', 'until'], 'not_later', `Snooze until a time after the reminder is due (${resolution.dueAt}).`);
      candidate = { ...before, snoozed_until: command.until, snoozed_fire_at: resolution.fireAt, updated_at: now };
      break;
    }
    case 'reminder.acknowledge':
      if (before.status !== 'active') reject(`Only an active reminder can be acknowledged; this one is ${before.status}.`);
      candidate = { ...before, status: 'acknowledged', ...unsnoozed, updated_at: now };
      break;
  }
  const row = validRow(candidate, ['commands', '0']);
  const domain = reminderFromRow(row);
  if (!domain.ok) throw new CommandError(invalidInput(domain.error.map(issue => ({ ...issue, path: ['commands', '0', ...issue.path] }))), 400);
  const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true,
    changes: [{ entity: 'reminder', id: current.id, before: { revision: current.version.revision, row: before }, after: { revision: next.value, row: domain.value.row } }], warnings: [], refs: {} };
  return { result, plan: { assertions: [{ kind: 'entity.revision', key, expected: command.expectedRevision }],
    ops: [{ kind: 'receipt.insert', result }, { kind: 'reminder.replace', row: domain.value.row }, ...bookkeeping(result)] } };
}
