import { parseRevision, parseSchema, type EventInstant } from '@shared/parse';
import { taskQueryText } from '@shared/taskQuery';
import type { ChangesResult, CommandEnvelope } from '@shared/wire/commands';
import { FilterRowSchema } from '@shared/wire/rows';
import type { EntitySnapshot } from '@shared/wire/versions';
import { CommandError, entityCommandConflict } from './commands';
import type { Plan } from './Op';
import { invalidInput } from './temporalFoundation';

type Command = CommandEnvelope['commands'][number];
type FilterCommand = Extract<Command, { kind: `filter.${string}` }>;
type Change = ChangesResult['changes'][number];
export const isFilterCommand = (command: Command): command is FilterCommand => command.kind.startsWith('filter.');

const nextRevision = (revision: number) => {
  const next = parseRevision(revision + 1);
  if (!next.ok) throw new CommandError({ code: 'revision_exhausted', path: ['commands', '0', 'expectedRevision'], message: 'Entity or workspace revision reached its supported limit.',
    retryable: false, recoveryHint: 'Contact the administrator; do not reset a revision.' });
  return next.value;
};

/** A filter is only a question: no command on one reads or changes a task. It may name what was deleted since; readers report that. */
export function planFilterCommand(input: CommandEnvelope, current: EntitySnapshot, hash: string, now: EventInstant): { plan: Plan; result: ChangesResult } {
  const command = input.commands[0]!;
  if (!isFilterCommand(command) || current.entity !== 'filter' || current.id !== command.id) throw new Error('Filter snapshot identity mismatch.');
  if (command.expectedRevision === null) {
    if (current.version !== null) throw new CommandError({ code: 'revision_conflict', path: ['commands', '0', 'id'],
      message: 'This identity already has live or deleted history.', retryable: false, currentEntity: current, expectedRevision: null,
      recoveryHint: 'Replay the original command if this is a retry. To change an existing filter send its revision; for another one, mint a new entity and command ID.' });
  } else {
    const conflict = entityCommandConflict(input, current);
    if (conflict) throw conflict;
  }
  nextRevision(current.structuralRevision);

  const revision = nextRevision(current.version?.revision ?? 0);
  const before = current.row === null ? null : { revision: current.version!.revision, row: current.row };
  let change: Change;
  let op: Plan['ops'][number];
  if (command.kind === 'filter.delete') {
    change = { entity: 'filter', id: command.id, before, after: { revision, deleted: true } };
    op = { kind: 'filter.delete', id: command.id };
  } else {
    const { title, position, query } = command.values;
    const row = parseSchema(FilterRowSchema, { id: command.id, title, position, query_json: taskQueryText(query), created_at: current.row?.created_at ?? now, updated_at: now });
    if (!row.ok) throw new CommandError(invalidInput(row.error.map(issue => ({ ...issue, path: ['commands', '0', 'values', ...issue.path] }))), 400);
    change = { entity: 'filter', id: command.id, before, after: { revision, row: row.value } };
    op = { kind: before === null ? 'filter.insert' : 'filter.replace', row: row.value };
  }
  const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true, changes: [change], warnings: [], refs: {} };
  return { result, plan: {
    assertions: [{ kind: 'entity.revision', key: { entity: 'filter', id: command.id }, expected: command.expectedRevision }],
    ops: [{ kind: 'receipt.insert', result }, op, { kind: 'command.audit', commandId: input.commandId, actor: input.actor, reason: input.reason ?? null, result }],
  } };
}
