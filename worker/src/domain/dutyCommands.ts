import { parseRevision, type EventInstant } from '@shared/parse';
import type { ChangesResult, CommandEnvelope } from '@shared/wire/commands';
import type { ParsedTaskId } from '@shared/parse/ids';
import type { StoredText } from '@shared/parse/primitives';
import type { EntitySnapshot } from '@shared/wire/versions';
import { DutyRowSchema, tagIdsText } from '@shared/wire/rows';
import { noticeDays, repeatsWithinDay } from '@shared/domain/dutySet';
import { dutyStepsText } from '@shared/dutyTemplate';
import { parseSchema } from '@shared/parse';
import { nextOccurrenceAfter, parseSeriesRrule } from '@shared/parse/recurrence';
import { parseIsoDateTimeMinute } from '@shared/parse/primitives';
import { invalidInput } from './temporalFoundation';
import { assertTagsExist } from './tagCommands';
import { CommandError, creationConflict, entityCommandConflict } from './commands';
import { dutyFromRow, positionAfterNext, positionFrom } from './duty';
import { instanceFromTemplate } from './ops/duty';
import type { DutyRow, Plan, TaskRow } from './Op';

type Command = CommandEnvelope['commands'][number];
type DutyCommand = Extract<Command, { kind: `duty.${string}` }>;
type SelectedProject = NonNullable<Extract<Command, { kind: 'duty.create' }>['values']['project']>;
export const isDutyCommand = (command: Command): command is DutyCommand => command.kind.startsWith('duty.');

const exhausted = (path: string[]) => new CommandError({ code: 'revision_exhausted', path, message: 'Entity or workspace revision reached its supported limit.',
  retryable: false, recoveryHint: 'Contact the administrator; do not reset a revision.' });

function firstRevision() {
  const rev = parseRevision(1);
  if (!rev.ok) throw new Error('Invalid initial revision.');
  return rev.value;
}

/** What moving a series along its calendar has to know about its tasks. */
export interface DutyInstances {
  /** Whether the series already has a task for this occurrence or a later one. Moving to before it would make it again. */
  hasTaskFrom: (occurrenceAt: string) => boolean;
  /** session_log of the most recently completed instance, carried into the next kickoff note. */
  priorSessionLog: StoredText | null;
  /** Whether this task ID has been used before, also by something deleted since. */
  taskIdUsed: (id: string) => boolean;
  /** A new ID for a step. */
  mintTaskId: () => TaskRow['id'];
}

/** The row the command would store, as a wire row, after the series invariants hold. */
function validRow(candidate: unknown, path: string[]) {
  const row = parseSchema(DutyRowSchema, candidate);
  if (!row.ok) throw new CommandError(invalidInput(row.error.map(issue => ({ ...issue, path: [...path, ...issue.path] }))), 400);
  const series = dutyFromRow(row.value);
  if (!series.ok) throw new CommandError(invalidInput(series.error.map(issue => ({ ...issue, path: [...path, ...issue.path] }))), 400);
  if (row.value.status !== 'ended' && noticeDays(row.value) > 0 && repeatsWithinDay(series.value.parts.freq)) {
    throw new CommandError(invalidInput([{ path: [...path, 'leadDays'], code: 'notice_within_day', message: 'A routine that repeats within a day cannot appear days ahead, for leadDays or for a step before its day.' }]), 400);
  }
  return row.value;
}

/** The project a duty's template names must exist at the revision the caller saw. */
function projectAssertions(project: EntitySnapshot | null, selected: SelectedProject | null, path: string[]): Plan['assertions'] {
  if (selected === null) return [];
  if (project?.entity !== 'project' || project.id !== selected.id) throw new Error('Project snapshot identity mismatch.');
  if (project.row === null || project.version?.revision !== selected.expectedRevision) throw new CommandError({ code: 'revision_conflict', path,
    message: 'The selected project is missing or changed.', retryable: false, currentEntity: project, expectedRevision: selected.expectedRevision,
    recoveryHint: 'Retain the proposed duty, inspect the project and submit a fresh command ID after rebasing.',
  });
  return [{ kind: 'entity.revision', key: { entity: 'project', id: selected.id }, expected: selected.expectedRevision }, { kind: 'project.exists', id: selected.id }];
}

export function planDutyCommand(input: CommandEnvelope, current: EntitySnapshot, project: EntitySnapshot | null, tags: ReadonlyMap<string, EntitySnapshot>, instances: DutyInstances, hash: string, now: EventInstant): { plan: Plan; result: ChangesResult } {
  const command = input.commands[0]!;
  if (!isDutyCommand(command) || current.entity !== 'duty' || current.id !== command.id) throw new Error('Duty snapshot identity mismatch.');
  const bookkeeping = (result: ChangesResult): Plan['ops'] => [{ kind: 'receipt.insert', result },
    { kind: 'command.audit', commandId: input.commandId, actor: input.actor, reason: input.reason ?? null, result }];
  const key = { entity: 'duty' as const, id: current.id };

  if (command.kind === 'duty.create') {
    const conflict = creationConflict(input, current);
    if (conflict) throw conflict;
    if (!parseRevision(current.structuralRevision + 1).ok) throw exhausted(['commands', '0', 'expectedStructuralRevision']);
    const { schedule, project: selected, title, notes, kickoffNote, taskType, catchUp, priority = 'none', estimateMinutes = null, tagIds = [], steps = [], leadDays = 0 } = command.values;
    const rule = parseSeriesRrule(schedule.rrule);
    if (!rule.ok) throw new CommandError(invalidInput(rule.error), 400);
    const start = parseIsoDateTimeMinute(schedule.dtstart);
    if (!start.ok) throw new CommandError(invalidInput(start.error), 400);
    let first: string | null;
    try { first = nextOccurrenceAfter(rule.value.parts, start.value, schedule.timezone, null); }
    catch (cause) { throw new CommandError(invalidInput([{ path: ['commands', '0', 'values', 'schedule'], code: 'series_search', message: cause instanceof Error ? cause.message : 'The schedule could not be expanded.' }]), 400); }
    if (first === null) throw new CommandError(invalidInput([{ path: ['commands', '0', 'values', 'schedule', 'rrule'], code: 'empty_series', message: 'The schedule has no occurrence at or after its start.' }]), 400);
    const row = validRow({ id: command.id, title, notes, kickoff_note: kickoffNote, task_type: taskType, project_id: selected?.id ?? null,
      rrule: schedule.rrule, dtstart: schedule.dtstart, timezone: schedule.timezone, status: 'active', catch_up: catchUp,
      last_spawned_at: null, next_occurrence_at: first, priority, estimate_minutes: estimateMinutes, tag_ids: tagIdsText(tagIds), steps: dutyStepsText(steps), lead_days: leadDays, created_at: now, updated_at: now }, ['commands', '0', 'values']);
    const assertions: Plan['assertions'] = [{ kind: 'entity.revision', key, expected: null },
      { kind: 'workspace.structural_revision', expected: command.expectedStructuralRevision },
      ...projectAssertions(project, selected, ['commands', '0', 'values', 'project']),
      ...assertTagsExist(tagIds, null, tags, ['commands', '0', 'values', 'tagIds'])];
    const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true,
      changes: [{ entity: 'duty', id: command.id, before: null, after: { revision: firstRevision(), row } }], warnings: [],
      refs: command.clientRef === undefined ? {} : { [command.clientRef]: command.id } };
    return { result, plan: { assertions, ops: [{ kind: 'receipt.insert', result }, { kind: 'duty.insert', row }, ...bookkeeping(result).slice(1)] } };
  }

  const conflict = entityCommandConflict(input, current);
  if (conflict) throw conflict;
  const before = current.row;
  if (before === null || current.version === null) throw new Error('Duty snapshot has no live row.');
  const next = parseRevision(current.version.revision + 1);
  if (!next.ok || !parseRevision(current.structuralRevision + 1).ok) throw exhausted(['commands', '0', 'expectedRevision']);
  const reject = (message: string): never => { throw new CommandError({ code: 'invalid_transition', path: ['commands', '0'], message, retryable: false, currentEntity: current,
    recoveryHint: 'Keep the intended change and inspect currentEntity before choosing a valid transition with a new command ID.' }); };
  let candidate: DutyRow;
  let made: { id: ParsedTaskId; row: TaskRow }[] = [];
  let assertions: Plan['assertions'] = [{ kind: 'entity.revision', key, expected: command.expectedRevision }];
  if (command.kind === 'duty.content.set') {
    const { title, notes, kickoffNote, taskType, project: selected, catchUp, priority, estimateMinutes, tagIds, steps, leadDays } = command.values;
    candidate = { ...before, title, notes, kickoff_note: kickoffNote, task_type: taskType, project_id: selected?.id ?? null, catch_up: catchUp, updated_at: now,
      priority: priority ?? before.priority, estimate_minutes: estimateMinutes === undefined ? before.estimate_minutes : estimateMinutes,
      tag_ids: tagIds === undefined ? before.tag_ids : tagIdsText(tagIds),
      steps: steps === undefined ? before.steps : dutyStepsText(steps), lead_days: leadDays ?? before.lead_days };
    assertions = [...assertions, ...assertTagsExist(tagIds ?? [], before, tags, ['commands', '0', 'values', 'tagIds'])];
    if (selected !== null && selected.id !== before.project_id) assertions = [...assertions, ...projectAssertions(project, selected, ['commands', '0', 'values', 'project'])];
  } else if (command.kind === 'duty.next.set' || command.kind === 'duty.occurrence.start') {
    if (before.status === 'ended' || before.next_occurrence_at === null) reject('An ended duty has no next occurrence; create a new duty to start the series again.');
    const series = dutyFromRow(before);
    if (!series.ok) throw new CommandError(invalidInput(series.error), 400);
    if (command.kind === 'duty.next.set') {
      const moved = positionFrom(series.value, command.notBefore);
      if (!moved.ok) throw new CommandError(invalidInput(moved.error.map(issue => ({ ...issue, path: ['commands', '0', 'notBefore'] }))), 400);
      const to = moved.value?.next_occurrence_at ?? null;
      if (moved.value === null || to === null) return reject('The series has no occurrence from then on. To stop it, set its status to ended.');
      if (to === before.next_occurrence_at) reject(`The next occurrence is already ${to}.`);
      // Going back is for undoing a skip. A date that has passed would be made at once, with every missed one after it under catch_up "all".
      if (to < before.next_occurrence_at! && Date.parse(to) <= Date.parse(now)) reject(`The occurrence at ${to} has already passed.`);
      if (instances.hasTaskFrom(to)) reject(`The occurrence at ${to}, or one after it, already has a task.`);
      candidate = { ...before, ...moved.value, updated_at: now };
    } else {
      if (before.status !== 'active') reject('A paused duty makes no tasks; resume it first.');
      if (command.occurrenceAt !== before.next_occurrence_at) reject(`The next occurrence is ${before.next_occurrence_at}, not ${command.occurrenceAt}.`);
      if (instances.hasTaskFrom(command.occurrenceAt)) reject(`The occurrence at ${command.occurrenceAt}, or one after it, already has a task.`);
      if (instances.taskIdUsed(command.taskId)) reject(`Task ID ${command.taskId} has been used before; choose a new one.`);
      const position = positionAfterNext(series.value);
      if (!position.ok) throw new CommandError(invalidInput(position.error), 400);
      let asked: TaskRow['id'] | null = command.taskId;
      const mintTaskId = () => { const id = asked ?? instances.mintTaskId(); asked = null; return id; };
      made = instanceFromTemplate(series.value, command.occurrenceAt, { stamp: now, priorSessionLog: instances.priorSessionLog, mintTaskId })
        .map(row => ({ id: row.id as ParsedTaskId, row }));
      candidate = { ...before, ...position.value, updated_at: now, ...(position.value.next_occurrence_at === null ? { status: 'ended' as const } : {}) };
    }
  } else {
    if (before.status === 'ended') reject('An ended duty cannot change status; create a new duty to start the series again.');
    if (before.status === command.status) reject(`The duty is already ${command.status}.`);
    candidate = command.status === 'ended'
      ? { ...before, status: 'ended', next_occurrence_at: null, updated_at: now }
      : { ...before, status: command.status, updated_at: now };
  }
  const row = validRow(candidate, ['commands', '0']);
  const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true,
    changes: [{ entity: 'duty', id: current.id, before: { revision: current.version.revision, row: before }, after: { revision: next.value, row } },
      ...made.map(({ id, row }) => ({ entity: 'task' as const, id, before: null, after: { revision: firstRevision(), row } }))], warnings: [], refs: {} };
  // The task goes in first: the insert only takes an occurrence the series has not passed yet.
  return { result, plan: { assertions, ops: [{ kind: 'receipt.insert', result }, ...made.map(({ row }, index) => ({ kind: index === 0 ? 'task.insert' as const : 'task.insert_step' as const, row })), { kind: 'duty.replace', row }, ...bookkeeping(result).slice(1)] } };
}
