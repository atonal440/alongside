import { parseRevision, parseSchema, type EventInstant, type TagId } from '@shared/parse';
import { tagIdsOf, tagTitleKey } from '@shared/tags';
import type { Tag } from '@shared/types';
import { affectedMismatch } from '@shared/wire/affected';
import type { ChangesResult, CommandEnvelope } from '@shared/wire/commands';
import { TagRowSchema, tagIdsText } from '@shared/wire/rows';
import type { EntitySnapshot } from '@shared/wire/versions';
import { annotatedAt, CommandError, creationConflict, entityCommandConflict, planEntityUpdate } from './commands';
import type { Plan } from './Op';
import { invalidInput } from './temporalFoundation';

type Command = CommandEnvelope['commands'][number];
type TagCommand = Extract<Command, { kind: `tag.${string}` }>;
type Change = ChangesResult['changes'][number];
type Planned = { plan: Plan; result: ChangesResult };
export const isTagCommand = (command: Command): command is TagCommand => command.kind.startsWith('tag.');

/** A tag, and every live task and routine that carries it, read in the same transaction as the plan. */
export interface TagMembers { tasks: EntitySnapshot[]; duties: EntitySnapshot[] }

const exhausted = (path: string[]) => new CommandError({ code: 'revision_exhausted', path, message: 'Entity or workspace revision reached its supported limit.',
  retryable: false, recoveryHint: 'Contact the administrator; do not reset a revision.' });

const step = (revision: number, path: string[]) => {
  const next = parseRevision(revision + 1);
  if (!next.ok) throw exhausted(path);
  return next.value;
};

function wrap(input: CommandEnvelope, hash: string, now: EventInstant, changes: Change[], refs: ChangesResult['refs'], assertions: Plan['assertions'], ops: Plan['ops']): Planned {
  const result: ChangesResult = { contractVersion: 2, commandId: input.commandId, payloadHash: hash, serverNow: now, applied: true, changes, warnings: [], refs };
  return { result, plan: { assertions, ops: [{ kind: 'receipt.insert', result }, ...ops,
    { kind: 'command.audit', commandId: input.commandId, actor: input.actor, reason: input.reason ?? null, result }] } };
}

/** Every tag being added must exist. One the row already carries may be gone: readers ignore it, so it does not block other edits. */
export function assertTagsExist(tagIds: readonly TagId[], before: { tag_ids: string } | null, tags: ReadonlyMap<string, EntitySnapshot>, path: string[]): Plan['assertions'] {
  const carried = before === null ? [] : tagIdsOf(before);
  return tagIds.filter(id => !carried.includes(id)).map(id => {
    const tag = tags.get(id);
    if (tag?.entity !== 'tag') throw new Error('Tag snapshot identity mismatch.');
    if (tag.row === null) throw new CommandError({ code: 'revision_conflict', path, message: `Tag ${id} does not exist.`, retryable: false, currentEntity: tag,
      recoveryHint: 'List the tags with find (entity "tag"), then resubmit with tags that exist and a new command ID.' });
    return { kind: 'tag.exists' as const, id };
  });
}

export function planTaskTagsCommand(input: CommandEnvelope, current: EntitySnapshot, tags: ReadonlyMap<string, EntitySnapshot>, hash: string, now: EventInstant): Planned {
  const command = input.commands[0]!;
  if (command.kind !== 'task.tags.set' || current.entity !== 'task') throw new Error('Expected matching task tags command.');
  const conflict = entityCommandConflict(input, current);
  if (conflict) throw conflict;
  const assertions = assertTagsExist(command.tagIds, current.row, tags, ['commands', '0', 'tagIds']);
  const row = { ...current.row!, tag_ids: tagIdsText(command.tagIds), updated_at: annotatedAt(current.row!, now) };
  const planned = planEntityUpdate(input, current, { entity: 'task', row }, hash, now);
  return { result: planned.result, plan: { ...planned.plan, assertions: [...planned.plan.assertions, ...assertions] } };
}

/** Receipts and audit rows hold every changed row, and one stored value may not pass about 2 MB; a tool receipt holds them twice. */
const DELETE_MAX_BYTES = 800_000;

export function planTagCommand(input: CommandEnvelope, current: EntitySnapshot, others: readonly Tag[], tagSnapshot: (id: TagId) => EntitySnapshot, members: TagMembers | null, hash: string, now: EventInstant): Planned {
  const command = input.commands[0]!;
  if (!isTagCommand(command) || current.entity !== 'tag' || current.id !== command.id) throw new Error('Tag snapshot identity mismatch.');
  const key = { entity: 'tag' as const, id: current.id };
  const conflict = command.kind === 'tag.create' ? creationConflict(input, current) : entityCommandConflict(input, current);
  if (conflict) throw conflict;

  if (command.kind !== 'tag.delete') {
    const taken = others.find(tag => tag.id !== command.id && tagTitleKey(tag.title) === tagTitleKey(command.values.title));
    if (taken) throw new CommandError({ code: 'title_taken', path: ['commands', '0', 'values', 'title'], message: `There is already a tag called "${taken.title}" (${taken.id}).`,
      retryable: false, currentEntity: tagSnapshot(taken.id), recoveryHint: 'Use the existing tag (currentEntity), or choose another name with a new command ID.' });
    step(current.structuralRevision, ['commands', '0', 'expectedStructuralRevision']);
    const row = parseSchema(TagRowSchema, { id: command.id, title: command.values.title.normalize('NFC'), position: command.values.position,
      created_at: current.row?.created_at ?? now, updated_at: now });
    if (!row.ok) throw new CommandError(invalidInput(row.error.map(issue => ({ ...issue, path: ['commands', '0', 'values', ...issue.path] }))), 400);
    if (command.kind === 'tag.create') {
      return wrap(input, hash, now, [{ entity: 'tag', id: command.id, before: null, after: { revision: step(0, []), row: row.value } }],
        command.clientRef === undefined ? {} : { [command.clientRef]: command.id },
        [{ kind: 'entity.revision', key, expected: null }, { kind: 'workspace.structural_revision', expected: command.expectedStructuralRevision }],
        [{ kind: 'tag.insert', row: row.value }]);
    }
    const revision = current.version!.revision;
    return wrap(input, hash, now, [{ entity: 'tag', id: command.id, before: { revision, row: current.row! }, after: { revision: step(revision, ['commands', '0', 'expectedRevision']), row: row.value } }],
      {}, [{ kind: 'entity.revision', key, expected: command.expectedRevision }], [{ kind: 'tag.replace', row: row.value }]);
  }

  if (current.structuralRevision !== command.expectedStructuralRevision) throw new CommandError({ code: 'structural_conflict', path: ['commands', '0', 'expectedStructuralRevision'],
    message: 'Workspace changed since deletion planning.', retryable: false, currentEntity: current, expectedStructuralRevision: command.expectedStructuralRevision,
    recoveryHint: 'Retain deletion intent, inspect current state and submit a new command ID after rebasing.' });
  if (members === null) throw new Error('Tag deletion needs the rows that carry it.');
  const rows = [...members.tasks, ...members.duties];
  const actual = rows.map(member => {
    if ((member.entity !== 'task' && member.entity !== 'duty') || member.row === null || member.version === null) throw new Error('Invalid tag member.');
    return { entity: member.entity, id: member.id, revision: member.version.revision };
  });
  const mismatch = affectedMismatch(command.affected, actual);
  if (mismatch) throw new CommandError({ code: 'revision_conflict', path: ['commands', '0', 'affected'],
    message: `Deleting this tag changes ${rows.length} task${rows.length === 1 ? '' : 's'} or routines, and the list sent with it disagrees at ${mismatch.entity} ${mismatch.id}.`,
    retryable: false, currentEntity: current, recoveryHint: 'List every task and routine that carries the tag with its current revision, or send loose intent to have the list filled in.' });
  step(current.structuralRevision + rows.length, ['commands', '0', 'expectedStructuralRevision']);

  const revision = current.version!.revision;
  const changes: Change[] = [{ entity: 'tag', id: command.id, before: { revision, row: current.row! }, after: { revision: step(revision, ['commands', '0', 'expectedRevision']), deleted: true } }];
  const ops: Plan['ops'] = [];
  for (const member of rows) {
    // updated_at stays: both apps read it as when a task was finished.
    const without = (row: { tag_ids: string }) => tagIdsText(tagIdsOf(row).filter(id => id !== command.id));
    const before = member.version!.revision;
    if (member.entity === 'task') {
      const row = { ...member.row!, tag_ids: without(member.row!) };
      changes.push({ entity: 'task', id: member.id, before: { revision: before, row: member.row! }, after: { revision: step(before, ['commands', '0', 'affected']), row } });
      ops.push({ kind: 'task.replace', row });
    } else if (member.entity === 'duty') {
      const row = { ...member.row!, tag_ids: without(member.row!) };
      changes.push({ entity: 'duty', id: member.id, before: { revision: before, row: member.row! }, after: { revision: step(before, ['commands', '0', 'affected']), row } });
      ops.push({ kind: 'duty.replace', row });
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(changes)).length;
  if (bytes > DELETE_MAX_BYTES) throw new CommandError({ code: 'capacity_exceeded', path: ['commands', '0', 'affected'],
    message: `Too many tasks and routines carry this tag to take it off in one step (${rows.length}, ${bytes} bytes of changes).`, retryable: false,
    requiredStatements: bytes, limit: DELETE_MAX_BYTES, recoveryHint: 'Take the tag off some tasks with batches of task.tags.set first, then delete it.' }, 413);
  return wrap(input, hash, now, changes, {}, [{ kind: 'entity.revision', key, expected: command.expectedRevision },
    { kind: 'workspace.structural_revision', expected: command.expectedStructuralRevision }], [...ops, { kind: 'tag.delete', id: command.id }]);
}
