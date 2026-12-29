import { unsafeBrand } from '@shared/brand';
import { nanoid } from 'nanoid';
import { parseCommandId, parseEventInstant, parseSchema, parseTagId, type CommandId, type EventInstant } from '@shared/parse';
import { MAX_PROJECT_DEPTH, MAX_TASK_DEPTH } from '@shared/hierarchy';
import { readStoredQuery } from '@shared/taskQuery';
import { parseTemporalPoint, temporalPointText } from '@shared/temporal';
import { TASK_TAGS_MAX } from '@shared/wire/rows';
import { CommandEnvelopeSchema, type ChangesPreview, type ChangesResult, type CommandEnvelope } from '@shared/wire/commands';
import type { ReceiptTool } from '@shared/wire/receipts';
import { parseEntityKey, parseEntityReadKey, parseLinkKey, type EntitySnapshot } from '@shared/wire/versions';
import { planBatchCommandSync, type SyncCommandReader } from '../domain/batchCommands';
import {
  CommandError,
  commandEntityKey,
  commandHash,
  payloadConflict,
  planCompleteCommand,
  planContentCommand,
  planCreateCommand,
  planParentCommand,
  planPreferenceCommand,
  planSettingsCommand,
  planStateCommand,
  planTaskProjectCommand,
  toolRequestHash,
} from '../domain/commands';
import { planDeleteCommand } from '../domain/deleteCommands';
import type { ParentPin, Placement, TreeSnapshot } from '../domain/placement';
import { isDutyCommand, planDutyCommand, type DutyInstances } from '../domain/dutyCommands';
import { isFilterCommand, planFilterCommand } from '../domain/filterCommands';
import { isReminderCommand, planReminderCommand } from '../domain/reminderCommands';
import { isTagCommand, planTagCommand, planTaskTagsCommand } from '../domain/tagCommands';
import { linkCommandKey, planLinkCommand } from '../domain/linkCommands';
import type { Op, Plan } from '../domain/Op';
import { invalidInput } from '../domain/temporalFoundation';
import { StructuralRevisionRowSchema, queryExists, queryOne } from './db';
import { readPriorSessionLogSync } from './dutyScheduler';
import { applyPlanSync, countPlanStatements, mapPlanFailure } from './planExecutor';
import {
  readChildrenSync,
  readDeleteContextSync,
  readEntitySnapshotSync,
  readEntityVersionSync,
  readLinkContextSync,
  readPlanningSettingsSync,
  readPreferenceStateSync,
  readReceiptSync,
  readProjectMembersSync,
  readReminderContextSync,
  readTagMembersSync,
  readTagsSync,
  readSubprojectsSync,
  validateBatchGraphSync,
} from './readers';
import type { SqlDriver } from './sqlDriver';
import { refuseVerb, SYNC_TASK_VERBS, type Json, type SyncVerbCtx } from './toolVerbs';

const COMMAND_ID = /^c_[0-9A-Za-z_-]{5,64}$/;
const REF = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

type PinEntity = 'task' | 'project' | 'duty' | 'reminder' | 'tag' | 'filter';

async function derivedId(prefix: string, commandId: string, index: number): Promise<string> {
  const bytes = new TextEncoder().encode(`alongside:id:v1:${prefix}:${commandId}:${index}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return `${prefix}_${Array.from(digest.slice(0, 6), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function serverClock(): EventInstant {
  const clock = parseEventInstant(new Date().toISOString());
  if (!clock.ok) throw new Error('Invalid server clock.');
  return clock.value;
}

function getCommandReceiptSync(driver: SqlDriver, id: CommandId): ChangesResult | null {
  const receipt = readReceiptSync(driver, id);
  if (!receipt) return null;
  if (receipt.stored.receiptVersion === 2 || receipt.stored.result === null) throw payloadConflict();
  return receipt.stored.result;
}

export function findToolReceiptSync(
  driver: SqlDriver,
  id: CommandId,
  tool: ReceiptTool,
  requestHash: string,
): { response: unknown; result: ChangesResult | null } | null {
  const receipt = readReceiptSync(driver, id);
  if (!receipt) return null;
  if (receipt.stored.receiptVersion !== 2 || receipt.stored.tool !== tool || receipt.payloadHash !== requestHash) {
    throw payloadConflict();
  }
  return { response: receipt.stored.response, result: receipt.stored.result };
}

function defaultSyncReader(driver: SqlDriver): SyncCommandReader {
  return {
    entity: key => readEntitySnapshotSync(driver, key),
    link: key => readLinkContextSync(driver, key),
    deletion: key => readDeleteContextSync(driver, key),
    children: ids => readChildrenSync(driver, ids),
    tags: () => readTagsSync(driver),
    tagMembers: id => readTagMembersSync(driver, id),
    subprojects: ids => readSubprojectsSync(driver, ids),
  };
}

/** Loose steps may leave out everything but the title. */
const dutySteps = (steps: unknown): unknown => (Array.isArray(steps)
  ? steps.map(step => (step !== null && typeof step === 'object' && !Array.isArray(step) ? { notes: null, estimateMinutes: null, dayOffset: null, ...step } : step))
  : steps);

/** Reads the parent, its ancestors and the depth of what moves; bounded even if stored data loops. */
function readPlacement(reader: SyncCommandReader, entity: TreeSnapshot['entity'], movedId: string, pin: ParentPin | null): Placement | null {
  if (pin === null) return null;
  const maxDepth = entity === 'task' ? MAX_TASK_DEPTH : MAX_PROJECT_DEPTH;
  const read = (id: string): TreeSnapshot => {
    const key = parseEntityReadKey({ entity, id });
    if (!key.ok) throw new Error('Invalid parent identity.');
    const snapshot = reader.entity(key.value);
    if (snapshot.entity !== 'task' && snapshot.entity !== 'project') throw new Error('Expected a task or project.');
    return snapshot;
  };
  const parent = read(pin.id);
  const ancestors: TreeSnapshot[] = [];
  for (let next = parent.row?.parent_id ?? null; next !== null && ancestors.length < maxDepth;) {
    const above = read(next);
    ancestors.push(above);
    if (above.id === movedId) break;
    next = above.row?.parent_id ?? null;
  }
  const childrenOf = (ids: string[]) => (entity === 'task' ? reader.children(ids) : reader.subprojects(ids)).map(child => child.id as string);
  let height = 0;
  for (let level = childrenOf([movedId]); level.length > 0 && height <= maxDepth; level = childrenOf(level)) height++;
  return { parent, ancestors, height };
}

/** Every task under this one, level by level. */
function readSteps(reader: SyncCommandReader, id: string) {
  const seen = new Set([id]);
  const steps: Extract<EntitySnapshot, { entity: 'task' }>[] = [];
  for (let level = [id]; level.length > 0;) {
    const children = reader.children(level).filter(child => !seen.has(child.id));
    for (const child of children) {
      seen.add(child.id);
      const step = reader.entity({ entity: 'task', id: child.id });
      if (step.entity !== 'task') throw new Error('Expected a task.');
      steps.push(step);
    }
    level = children.map(child => child.id);
  }
  return steps;
}

/** The nearest archived project that hides this one: itself or one above it. */
function archivedProject(reader: SyncCommandReader, id: string): Extract<EntitySnapshot, { entity: 'project' }> | null {
  const seen = new Set<string>();
  for (let next: string | null = id; next !== null && !seen.has(next);) {
    seen.add(next);
    const key = parseEntityReadKey({ entity: 'project', id: next });
    if (!key.ok) throw new Error('Invalid project identity.');
    const project = reader.entity(key.value);
    if (project.entity !== 'project') throw new Error('Expected a project.');
    if (project.row?.status === 'archived') return project;
    next = project.row?.parent_id ?? null;
  }
  return null;
}

/** Nothing new goes into a hidden project, where it would disappear at once. What is already in it can still change. */
function refuseHiddenTarget(reader: SyncCommandReader, input: CommandEnvelope): void {
  const command = input.commands[0]!;
  const projectOf = (entity: 'task' | 'duty', id: string) => {
    const key = parseEntityReadKey({ entity, id });
    if (!key.ok) throw new Error('Invalid identity.');
    const snapshot = reader.entity(key.value);
    return snapshot.entity === 'task' || snapshot.entity === 'duty' ? snapshot.row?.project_id ?? null : null;
  };
  let target: string | null = null;
  let path: string[] = [];
  switch (command.kind) {
    case 'task.create':
      target = command.values.parent ? projectOf('task', command.values.parent.id) : command.values.project?.id ?? null;
      path = ['values', command.values.parent ? 'parent' : 'project'];
      break;
    case 'project.create':
      target = command.values.parent?.id ?? null;
      path = ['values', 'parent'];
      break;
    case 'duty.create':
      target = command.values.project?.id ?? null;
      path = ['values', 'project'];
      break;
    case 'duty.content.set':
      target = command.values.project?.id ?? null;
      if (target === projectOf('duty', command.id)) return;
      path = ['values', 'project'];
      break;
    case 'duty.occurrence.start':
      target = projectOf('duty', command.id);
      path = ['id'];
      break;
    case 'task.project.set':
      target = command.project?.id ?? null;
      if (target === projectOf('task', command.id)) return;
      path = ['project'];
      break;
    case 'project.parent.set': {
      target = command.parent?.id ?? null;
      const current = reader.entity({ entity: 'project', id: command.id });
      if (current.entity === 'project' && current.row?.parent_id === target) return;
      path = ['parent'];
      break;
    }
    default: return;
  }
  const archived = target === null ? null : archivedProject(reader, target);
  if (archived === null) return;
  const title = archived.row?.title ?? archived.id;
  throw new CommandError({
    code: 'invalid_transition',
    path: ['commands', '0', ...path],
    message: archived.id === target ? `The project "${title}" is archived. Reopen it first.` : `That project is under "${title}", which is archived. Reopen "${title}" first.`,
    retryable: false,
    currentEntity: archived,
    recoveryHint: 'Reopen the archived project with project.reopen, or choose another project, then use a new command ID.',
  });
}

export function planCommandSync(
  driver: SqlDriver,
  input: CommandEnvelope,
  hash: string,
  clock: EventInstant,
  reader: SyncCommandReader = defaultSyncReader(driver),
): { plan: Plan; result: ChangesResult } {
  if (input.commands.length > 1) {
    return planBatchCommandSync(
      input,
      reader,
      (atom, virtual) => planCommandSync(driver, atom, hash, clock, virtual),
      (changes, expected) => validateBatchGraphSync(driver, changes, expected),
      hash,
      clock,
    );
  }
  const planned = planOneCommandSync(driver, input, hash, clock, reader);
  // After planning, so that a stale revision is reported as that and not as an archived project.
  refuseHiddenTarget(reader, input);
  return planned;
}

function planOneCommandSync(driver: SqlDriver, input: CommandEnvelope, hash: string, clock: EventInstant, reader: SyncCommandReader): { plan: Plan; result: ChangesResult } {
  const command = input.commands[0]!;
  if (isDutyCommand(command)) {
    const current = reader.entity({ entity: 'duty', id: command.id });
    const template = command.kind === 'duty.create' || command.kind === 'duty.content.set' ? command.values : null;
    const selected = template?.project ?? null;
    const project = selected === null ? null : reader.entity({ entity: 'project', id: selected.id });
    const tagIds = template?.tagIds ?? [];
    const tags = new Map(tagIds.map(id => [id as string, reader.entity({ entity: 'tag', id })]));
    const instances: DutyInstances = {
      hasTaskFrom: occurrenceAt => queryExists(driver, 'SELECT 1 FROM tasks WHERE duty_id = ? AND occurrence_at >= ?', command.id, occurrenceAt),
      priorSessionLog: command.kind === 'duty.occurrence.start' ? readPriorSessionLogSync(driver, command.id) : null,
      taskIdUsed: id => {
        const key = parseEntityReadKey({ entity: 'task', id });
        return !key.ok || reader.entity(key.value).version !== null;
      },
      mintTaskId: () => unsafeBrand<string, 'TaskId'>(`t_${nanoid(5)}`),
    };
    return planDutyCommand(input, current, project, tags, instances, hash, clock);
  }
  if (isTagCommand(command)) {
    const members = command.kind === 'tag.delete' ? reader.tagMembers(command.id) : null;
    return planTagCommand(input, reader.entity({ entity: 'tag', id: command.id }), reader.tags(), id => reader.entity({ entity: 'tag', id }), members, hash, clock);
  }
  if (command.kind === 'task.tags.set') {
    const tags = new Map(command.tagIds.map(id => [id as string, reader.entity({ entity: 'tag', id })]));
    return planTaskTagsCommand(input, reader.entity({ entity: 'task', id: command.id }), tags, hash, clock);
  }
  if (isReminderCommand(command)) {
    const current = reader.entity({ entity: 'reminder', id: command.id });
    const taskId = command.kind === 'reminder.create' ? command.values.taskId : current.entity === 'reminder' ? current.row?.task_id ?? null : null;
    const task = command.kind === 'reminder.create' ? reader.entity({ entity: 'task', id: command.values.taskId }) : null;
    return planReminderCommand(input, current, task, readReminderContextSync(driver, taskId), hash, clock);
  }
  if (isFilterCommand(command)) {
    return planFilterCommand(input, reader.entity(commandEntityKey(command)), hash, clock);
  }
  if (command.kind === 'task.delete' || command.kind === 'project.delete') {
    return planDeleteCommand(
      input,
      reader.deletion(commandEntityKey(command)),
      command.kind === 'task.delete' ? reader.children([command.id]) : reader.subprojects([command.id]),
      hash,
      clock,
      { maxStatements: null, hidden: command.kind === 'project.delete' && archivedProject(reader, command.id) !== null },
    );
  }
  if (command.kind === 'link.add' || command.kind === 'link.remove') {
    return planLinkCommand(input, reader.link(linkCommandKey(command)), hash, clock);
  }
  if (command.kind === 'planning.set') {
    return planSettingsCommand(input, readPlanningSettingsSync(driver), hash, clock);
  }
  if (command.kind === 'preference.set') {
    return planPreferenceCommand(input, readPreferenceStateSync(driver, command.key), hash, clock);
  }
  if (command.kind === 'task.project.set') {
    const current = reader.entity({ entity: 'task', id: command.id });
    const project = command.project === null ? null : reader.entity({ entity: 'project', id: command.project.id });
    return planTaskProjectCommand(input, current, project, readSteps(reader, command.id), hash, clock);
  }
  if (command.kind === 'task.parent.set' || command.kind === 'project.parent.set') {
    const current = reader.entity(commandEntityKey(command));
    return planParentCommand(input, current, readPlacement(reader, command.kind === 'task.parent.set' ? 'task' : 'project', command.id, command.parent), hash, clock);
  }
  if (command.kind === 'task.complete') {
    const current = reader.entity({ entity: 'task', id: command.id });
    return planCompleteCommand(input, current, reader.children([command.id]), hash, clock);
  }
  if (command.kind !== 'task.create' && command.kind !== 'project.create') {
    const snapshot = reader.entity(commandEntityKey(command));
    return command.kind === 'task.content.set' || command.kind === 'project.content.set'
      ? planContentCommand(input, snapshot, hash, clock)
      : planStateCommand(input, snapshot, hash, clock);
  }
  const current = reader.entity(
    command.kind === 'task.create' ? { entity: 'task', id: command.id } : { entity: 'project', id: command.id },
  );
  const project =
    command.kind === 'task.create' && command.values.project !== null
      ? reader.entity({ entity: 'project', id: command.values.project.id })
      : null;
  if (project !== null && project.structuralRevision !== current.structuralRevision) {
    throw new CommandError({
      code: 'structural_conflict',
      path: ['commands', '0', 'expectedStructuralRevision'],
      message: 'Workspace changed between entity reads.',
      retryable: false,
      currentEntity: project,
      expectedStructuralRevision: command.expectedStructuralRevision,
      recoveryHint: 'Retain the proposed creation and preview again with a fresh command ID after rebasing.',
    });
  }
  const placement = readPlacement(reader, command.kind === 'task.create' ? 'task' : 'project', command.id, command.values.parent ?? null);
  return planCreateCommand(input, current, project, placement, hash, clock);
}

export async function previewChangesExec(
  driver: SqlDriver,
  input: CommandEnvelope,
): Promise<ChangesPreview> {
  // Async crypto runs strictly outside transactionSync.
  const hash = await commandHash(input);
  return driver.transactionSync(() => {
    const receipt = getCommandReceiptSync(driver, input.commandId);
    if (receipt) {
      if (receipt.payloadHash !== hash) throw payloadConflict();
      throw new CommandError({
        code: 'already_applied',
        path: ['commandId'],
        message: 'This command has already committed.',
        retryable: false,
        recoveryHint: 'Call apply_changes with the identical envelope to retrieve its original receipt; use a new command ID for another change.',
      });
    }
    const clock = serverClock();
    const planned = planCommandSync(driver, input, hash, clock);
    const requiredStatements = countPlanStatements(planned.plan);
    const { applied: _applied, ...result } = planned.result;
    return { ...result, dryRun: true, requiredStatements };
  });
}

export async function applyChangesExec(
  driver: SqlDriver,
  input: CommandEnvelope,
): Promise<ChangesResult> {
  // Async crypto runs strictly outside transactionSync.
  const hash = await commandHash(input);
  return driver.transactionSync(() => {
    const replay = getCommandReceiptSync(driver, input.commandId);
    if (replay) {
      if (replay.payloadHash !== hash) throw payloadConflict();
      return replay;
    }
    const clock = serverClock();
    const planned = planCommandSync(driver, input, hash, clock);
    const applied = applyPlanSync(driver, planned.plan);
    if (!applied.ok) {
      throw mapPlanFailure(applied.error, {
        fallbackMessage: 'The command could not be committed.',
        recoveryHint: 'Keep this command ID and payload; retry after the service recovers. No partial command was committed.',
      });
    }
    return planned.result;
  });
}

/** Synchronous loose-intent pinning inside one transactionSync (zero retry loop). */
export function pinIntentSync(driver: SqlDriver, args: Json): Json {
  return driver.transactionSync(() => {
    const fail = (path: string[], message: string): CommandError =>
      new CommandError(invalidInput([{ code: 'invalid_input', path, message }]), 400);
    const allowed = ['intent', 'contractVersion', 'commandId', 'actor', 'reason', 'commands'];
    for (const key of Object.keys(args)) if (!allowed.includes(key)) throw fail([key], `Unknown key "${key}".`);
    if (args.contractVersion !== 2) throw fail(['contractVersion'], 'contractVersion must be 2.');
    if (!Array.isArray(args.commands) || args.commands.length < 1 || args.commands.length > 100) {
      throw fail(['commands'], 'commands must hold 1–100 loose commands.');
    }
    const commandId = args.commandId === undefined ? `c_${nanoid(12)}` : args.commandId;
    const actor = args.actor === undefined ? 'llm' : args.actor;

    const probe = parseEntityKey({ entity: 'task', id: 't_pinprobe' });
    if (!probe.ok) throw new Error('Invalid probe key.');
    const structural = readEntityVersionSync(driver, probe.value).structuralRevision;

    const snapshots = new Map<string, EntitySnapshot>();
    const refs = new Map<string, { id: string; entity: PinEntity }>();
    const predicted = new Map<string, { revision: number }>();
    const written = (entity: string, id: string, revision: number) => predicted.set(`${entity}:${id}`, { revision });

    const read = (entity: PinEntity, id: string, path: string[]) => {
      const key = `${entity}:${id}`;
      let snapshot = snapshots.get(key);
      if (!snapshot) {
        const parsed = parseEntityReadKey({ entity, id });
        if (!parsed.ok) throw fail(path, `"${id}" is not a valid ${entity} ID.`);
        snapshot = readEntitySnapshotSync(driver, parsed.value);
        snapshots.set(key, snapshot);
      }
      return snapshot;
    };
    const resolve = (value: unknown, entity: PinEntity, path: string[]): { id: string; created: boolean } => {
      if (typeof value !== 'string') throw fail(path, `Expected a ${entity} ID or @clientRef.`);
      if (!value.startsWith('@')) return { id: value, created: false };
      const ref = refs.get(value.slice(1));
      if (!ref) throw fail(path, `No earlier command created "${value}"; creation commands set clientRef.`);
      if (ref.entity !== entity) throw fail(path, `"${value}" refers to a ${ref.entity}, not a ${entity}.`);
      return { id: ref.id, created: true };
    };
    const revisionOf = (entity: PinEntity, id: string, path: string[]): number => {
      const local = predicted.get(`${entity}:${id}`);
      if (local) return local.revision;
      const snapshot = read(entity, id, path);
      if (snapshot.row === null || snapshot.version === null) throw fail(path, `${entity} ${id} does not exist.`);
      return snapshot.version.revision;
    };
    const overlay = new Map<string, Json>();
    const liveRow = (entity: PinEntity, id: string, path: string[]) => {
      const key = `${entity}:${id}`;
      const pending = overlay.get(key);
      if (predicted.get(key)?.revision === 1 && pending && !snapshots.has(key)) return pending;
      const snapshot = read(entity, id, path);
      if (snapshot.row === null) throw fail(path, `${entity} ${id} does not exist.`);
      return { ...(snapshot.row as Json), ...(pending ?? {}) };
    };
    const remember = (entity: PinEntity, id: string, fields: Json) =>
      overlay.set(`${entity}:${id}`, { ...(overlay.get(`${entity}:${id}`) ?? {}), ...fields });
    const tagRefs = (value: unknown, path: string[]): string[] => {
      if (!Array.isArray(value)) throw fail(path, 'Expected a list of tag IDs or @clientRefs.');
      return value.map((item, i) => resolve(item, 'tag', [...path, String(i)]).id);
    };
    const pin = (entity: 'task' | 'project', value: unknown, path: string[]) => {
      if (value === null) return null;
      const { id } = resolve(value, entity, path);
      return { id, expectedRevision: revisionOf(entity, id, path) };
    };
    const project = (value: unknown, path: string[]) => pin('project', value, path);
    /** Tasks this batch deletes or moves to another project, so deleting their old one leaves them alone. */
    const movedTasks = new Set<string>();
    /** Parents this batch has set, by task; null for a task it made top level or deleted. */
    const parents = new Map<string, string | null>();
    /** The task's steps at every level, as the batch so far leaves them. */
    const stepsOf = (id: string): string[] => {
      const found = new Set([id]);
      for (let level = [id]; level.length > 0;) {
        const wanted = new Set(level);
        level = [
          ...readChildrenSync(driver, level).filter(child => !parents.has(child.id)).map(child => child.id as string),
          ...[...parents].filter(([, parent]) => parent !== null && wanted.has(parent)).map(([child]) => child),
        ].filter(child => !found.has(child));
        for (const child of level) found.add(child);
      }
      found.delete(id);
      return [...found];
    };

    const commands: Json[] = [];
    for (const [index, raw] of (args.commands as unknown[]).entries()) {
      const at = ['commands', String(index)];
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw fail(at, 'Each command must be an object.');
      const command = raw as Json;
      const keys = (...allowedKeys: string[]) => {
        for (const key of Object.keys(command)) {
          if (key !== 'kind' && !allowedKeys.includes(key)) throw fail([...at, key], `Unknown key "${key}" for ${String(command.kind)}.`);
        }
      };
      const idOf = (entity: PinEntity) => resolve(command.id, entity, [...at, 'id']).id;
      const clientRef = () => {
        if (command.clientRef === undefined) return {};
        if (typeof command.clientRef !== 'string' || !REF.test(command.clientRef)) {
          throw fail([...at, 'clientRef'], 'clientRef must start with a letter and use letters, digits, _ or -.');
        }
        return { clientRef: command.clientRef };
      };
      const values = (): Json => {
        if (command.values === null || typeof command.values !== 'object' || Array.isArray(command.values)) {
          throw fail([...at, 'values'], 'values must be an object.');
        }
        return command.values as Json;
      };
      const register = (entity: PinEntity, id: string) => {
        if (typeof command.clientRef === 'string') {
          if (refs.has(command.clientRef)) throw fail([...at, 'clientRef'], `clientRef "${command.clientRef}" is used twice.`);
          refs.set(command.clientRef, { id, entity });
        }
        written(entity, id, 1);
      };
      const edit = (entity: PinEntity, id: string) => {
        const revision = revisionOf(entity, id, [...at, 'id']);
        if (!predicted.has(`${entity}:${id}`)) written(entity, id, revision + 1);
        return revision;
      };
      const standalone = () => {
        if ((args.commands as unknown[]).length > 1) throw fail(at, `${command.kind === 'tag.delete' ? 'Deleting a tag is' : `${{ reminder: 'Reminder', filter: 'Filter' }[String(command.kind).split('.')[0]!] ?? 'Duty'} commands are`} standalone; send one command per call.`);
      };
      const only = (input: Json, allowedKeys: string[], path: string[]) => {
        for (const key of Object.keys(input)) if (!allowedKeys.includes(key)) throw fail([...path, key], `Unknown key "${key}".`);
      };

      switch (command.kind) {
        case 'task.create': {
          keys('clientRef', 'values');
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote', 'taskType', 'project', 'parent', 'position'], [...at, 'values']);
          const id = `t_${nanoid(5)}`;
          commands.push({
            kind: 'task.create',
            id,
            ...clientRef(),
            expectedRevision: null,
            expectedStructuralRevision: structural,
            values: {
              title: input.title,
              notes: input.notes ?? null,
              kickoffNote: input.kickoffNote ?? null,
              taskType: input.taskType ?? 'action',
              project: project(input.project ?? null, [...at, 'values', 'project']),
              parent: pin('task', input.parent ?? null, [...at, 'values', 'parent']),
              position: input.position ?? null,
            },
          });
          register('task', id);
          if (typeof input.parent === 'string') parents.set(id, resolve(input.parent, 'task', [...at, 'values', 'parent']).id);
          remember('task', id, {
            title: input.title,
            notes: input.notes ?? null,
            kickoff_note: input.kickoffNote ?? null,
            session_log: null,
            due_date: null,
            due_all_day: null,
            recurrence: null,
          });
          break;
        }
        case 'project.create': {
          keys('clientRef', 'values');
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote', 'parent', 'position'], [...at, 'values']);
          const id = `p_${nanoid(5)}`;
          commands.push({
            kind: 'project.create',
            id,
            ...clientRef(),
            expectedRevision: null,
            expectedStructuralRevision: structural,
            values: { ...input, parent: pin('project', input.parent ?? null, [...at, 'values', 'parent']), position: input.position ?? null },
          });
          register('project', id);
          remember('project', id, { title: input.title });
          break;
        }
        case 'task.content.set': {
          keys('id', 'values');
          const id = idOf('task');
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote', 'sessionLog'], [...at, 'values']);
          const row = liveRow('task', id, [...at, 'id']);
          const merged: Json = { title: row.title, notes: row.notes, kickoffNote: row.kickoff_note, sessionLog: row.session_log, ...input };
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), values: merged });
          remember('task', id, { title: merged.title, notes: merged.notes, kickoff_note: merged.kickoffNote, session_log: merged.sessionLog });
          break;
        }
        case 'project.content.set': {
          keys('id', 'values');
          const id = idOf('project');
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote'], [...at, 'values']);
          const merged: Json = { title: liveRow('project', id, [...at, 'id']).title, ...input };
          commands.push({ kind: command.kind, id, expectedRevision: edit('project', id), values: merged });
          remember('project', id, { title: merged.title });
          break;
        }
        case 'duty.create': {
          keys('clientRef', 'values');
          standalone();
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote', 'taskType', 'project', 'catchUp', 'schedule', 'priority', 'estimateMinutes', 'tagIds', 'steps', 'leadDays'], [...at, 'values']);
          if (input.schedule === null || typeof input.schedule !== 'object' || Array.isArray(input.schedule)) {
            throw fail([...at, 'values', 'schedule'], 'schedule must be an object with rrule and dtstart.');
          }
          const schedule = input.schedule as Json;
          only(schedule, ['rrule', 'dtstart', 'timezone'], [...at, 'values', 'schedule']);
          const timezone = schedule.timezone === undefined ? readPlanningSettingsSync(driver)?.timezone ?? null : schedule.timezone;
          const id = `d_${nanoid(5)}`;
          commands.push({
            kind: 'duty.create',
            id,
            ...clientRef(),
            expectedRevision: null,
            expectedStructuralRevision: structural,
            values: {
              title: input.title,
              notes: input.notes ?? null,
              kickoffNote: input.kickoffNote ?? null,
              taskType: input.taskType ?? 'action',
              project: project(input.project ?? null, [...at, 'values', 'project']),
              catchUp: input.catchUp ?? 'next',
              schedule: { rrule: schedule.rrule, dtstart: schedule.dtstart, timezone },
              priority: input.priority ?? 'none',
              estimateMinutes: input.estimateMinutes ?? null,
              tagIds: tagRefs(input.tagIds ?? [], [...at, 'values', 'tagIds']),
              steps: dutySteps(input.steps ?? []),
              leadDays: input.leadDays ?? 0,
            },
          });
          register('duty', id);
          break;
        }
        case 'duty.content.set': {
          keys('id', 'values');
          standalone();
          const id = idOf('duty');
          const input = values();
          only(input, ['title', 'notes', 'kickoffNote', 'taskType', 'project', 'catchUp', 'priority', 'estimateMinutes', 'tagIds', 'steps', 'leadDays'], [...at, 'values']);
          const row = liveRow('duty', id, [...at, 'id']);
          const current: Json = {
            title: row.title,
            notes: row.notes,
            kickoffNote: row.kickoff_note,
            taskType: row.task_type,
            catchUp: row.catch_up,
            priority: row.priority,
            estimateMinutes: row.estimate_minutes,
          };
          const merged = { ...current, ...input, ...(input.tagIds === undefined ? {} : { tagIds: tagRefs(input.tagIds, [...at, 'values', 'tagIds']) }), ...(input.steps === undefined ? {} : { steps: dutySteps(input.steps) }) };
          const selected = input.project !== undefined ? input.project : (row.project_id ?? null);
          commands.push({
            kind: command.kind,
            id,
            expectedRevision: edit('duty', id),
            values: { ...merged, project: project(selected, [...at, 'values', 'project']) },
          });
          break;
        }
        case 'duty.status.set': {
          keys('id', 'status');
          standalone();
          const id = idOf('duty');
          commands.push({ kind: command.kind, id, expectedRevision: edit('duty', id), status: command.status });
          break;
        }
        case 'duty.next.set': {
          keys('id', 'notBefore');
          standalone();
          const id = idOf('duty');
          commands.push({ kind: command.kind, id, expectedRevision: edit('duty', id), notBefore: command.notBefore });
          break;
        }
        case 'duty.occurrence.start': {
          keys('id', 'occurrenceAt');
          standalone();
          const id = idOf('duty');
          const row = liveRow('duty', id, [...at, 'id']);
          const occurrenceAt = command.occurrenceAt ?? row.next_occurrence_at;
          if (occurrenceAt === null) throw fail([...at, 'id'], 'An ended duty has no next occurrence.');
          commands.push({ kind: command.kind, id, expectedRevision: edit('duty', id), occurrenceAt, taskId: `t_${nanoid(5)}` });
          break;
        }
        case 'task.focus.set': {
          keys('id', 'focusedUntil');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), focusedUntil: command.focusedUntil });
          break;
        }
        case 'task.defer.set': {
          keys('id', 'defer');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), defer: command.defer });
          break;
        }
        case 'task.type.set': {
          keys('id', 'taskType');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), taskType: command.taskType });
          break;
        }
        case 'task.priority.set': {
          keys('id', 'priority');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), priority: command.priority });
          break;
        }
        case 'task.estimate.set': {
          keys('id', 'estimateMinutes');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), estimateMinutes: command.estimateMinutes });
          break;
        }
        case 'task.tags.set': {
          keys('id', 'tagIds');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), tagIds: tagRefs(command.tagIds, [...at, 'tagIds']) });
          break;
        }
        case 'tag.create': {
          keys('clientRef', 'values');
          const input = values();
          only(input, ['title', 'position'], [...at, 'values']);
          const id = `g_${nanoid(5)}`;
          const created = { title: input.title, position: input.position ?? null };
          commands.push({ kind: command.kind, id, ...clientRef(), expectedRevision: null, expectedStructuralRevision: structural, values: created });
          register('tag', id);
          remember('tag', id, created);
          break;
        }
        case 'tag.content.set': {
          keys('id', 'values');
          const id = idOf('tag');
          const input = values();
          only(input, ['title', 'position'], [...at, 'values']);
          const row = liveRow('tag', id, [...at, 'id']);
          const merged = { title: row.title, position: row.position, ...input };
          commands.push({ kind: command.kind, id, expectedRevision: edit('tag', id), values: merged });
          remember('tag', id, merged);
          break;
        }
        case 'tag.delete': {
          keys('id');
          standalone();
          const id = idOf('tag');
          const expectedRevision = edit('tag', id);
          const tagId = parseTagId(id);
          if (!tagId.ok) throw fail([...at, 'id'], `"${id}" is not a valid tag ID.`);
          const members = readTagMembersSync(driver, tagId.value);
          commands.push({ kind: command.kind, id, expectedRevision, expectedStructuralRevision: structural,
            affected: [...members.tasks, ...members.duties].map(member => ({ entity: member.entity, id: member.id, expectedRevision: member.version!.revision })) });
          break;
        }
        case 'task.reopen': {
          keys('id');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id) });
          break;
        }
        case 'project.archive':
        case 'project.reopen': {
          keys('id');
          const id = idOf('project');
          commands.push({ kind: command.kind, id, expectedRevision: edit('project', id) });
          break;
        }
        case 'task.due.set': {
          keys('id', 'values');
          const id = idOf('task');
          const input = values();
          only(input, ['dueDate', 'dueAllDay'], [...at, 'values']);
          const row = liveRow('task', id, [...at, 'id']);
          const merged = { dueDate: row.due_date, dueAllDay: row.due_all_day, ...input };
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), values: merged });
          remember('task', id, { due_date: merged.dueDate, due_all_day: merged.dueAllDay });
          break;
        }
        case 'task.dates.set': {
          keys('id', 'values');
          const id = idOf('task');
          const input = values();
          only(input, ['availableFrom', 'deadline'], [...at, 'values']);
          const asPoint = (text: unknown): unknown => {
            try {
              return typeof text === 'string' ? JSON.parse(text) : null;
            } catch {
              return null;
            }
          };
          const asText = (point: unknown): string | null => {
            const parsed = parseTemporalPoint(point);
            return parsed.ok ? temporalPointText(parsed.value) : null;
          };
          const row = liveRow('task', id, [...at, 'id']);
          const merged = { availableFrom: asPoint(row.available_from), deadline: asPoint(row.deadline), ...input };
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), values: merged });
          remember('task', id, { available_from: asText(merged.availableFrom), deadline: asText(merged.deadline) });
          break;
        }
        case 'task.complete': {
          keys('id');
          const id = idOf('task');
          commands.push({
            kind: command.kind,
            id,
            expectedRevision: edit('task', id),
            expectedStructuralRevision: structural,
            successor: null,
          });
          break;
        }
        case 'task.project.set': {
          keys('id', 'project');
          const id = idOf('task');
          const steps = stepsOf(id);
          commands.push({
            kind: command.kind,
            id,
            expectedRevision: edit('task', id),
            expectedStructuralRevision: structural,
            project: project(command.project, [...at, 'project']),
            ...(steps.length === 0 ? {} : { affected: steps.map(step => ({ entity: 'task', id: step, expectedRevision: edit('task', step) })) }),
          });
          for (const moved of [id, ...steps]) movedTasks.add(moved);
          break;
        }
        case 'task.parent.set': {
          keys('id', 'parent', 'position');
          const id = idOf('task');
          let parent: { id: string; expectedRevision: number } | null = null;
          if (command.parent !== null) {
            const { id: parentId } = resolve(command.parent, 'task', [...at, 'parent']);
            parent = { id: parentId, expectedRevision: revisionOf('task', parentId, [...at, 'parent']) };
          }
          const position = command.position === undefined ? null : command.position;
          commands.push({
            kind: command.kind,
            id,
            expectedRevision: edit('task', id),
            expectedStructuralRevision: structural,
            parent,
            position,
          });
          remember('task', id, { parent_id: parent?.id ?? null, position });
          parents.set(id, parent?.id ?? null);
          break;
        }
        case 'project.parent.set': {
          keys('id', 'parent', 'position');
          const id = idOf('project');
          const parent = pin('project', command.parent, [...at, 'parent']);
          commands.push({ kind: command.kind, id, expectedRevision: edit('project', id), expectedStructuralRevision: structural, parent, position: command.position ?? null });
          break;
        }
        case 'task.delete': {
          keys('id');
          const id = idOf('task');
          commands.push({ kind: command.kind, id, expectedRevision: edit('task', id), expectedStructuralRevision: structural });
          movedTasks.add(id);
          parents.set(id, null);
          break;
        }
        case 'project.delete': {
          keys('id');
          const id = idOf('project');
          const affected = readProjectMembersSync(driver, id, structural)
            .filter(member => !movedTasks.has(member.id))
            .map(member => ({ entity: member.entity, id: member.id, expectedRevision: predicted.get(`${member.entity}:${member.id}`)?.revision ?? member.version?.revision ?? 0 }));
          commands.push({ kind: command.kind, id, expectedRevision: edit('project', id), expectedStructuralRevision: structural, affected });
          break;
        }
        case 'link.add':
        case 'link.remove': {
          keys('from', 'to', 'linkType');
          const from = resolve(command.from, 'task', [...at, 'from']);
          const to = resolve(command.to, 'task', [...at, 'to']);
          const linkType = command.linkType ?? 'blocks';
          let expectedRevision: number | null = null;
          if (!from.created && !to.created) {
            const parsedKey = parseLinkKey({ entity: 'link', from: from.id, to: to.id, linkType });
            if (!parsedKey.ok) throw fail(at, parsedKey.error[0]?.message ?? 'Invalid link key.');
            const link = readLinkContextSync(driver, parsedKey.value).current;
            expectedRevision = link.version?.revision ?? null;
          }
          if (command.kind === 'link.remove' && expectedRevision === null) throw fail(at, 'That link does not exist.');
          commands.push({
            kind: command.kind,
            from: from.id,
            to: to.id,
            linkType,
            expectedRevision,
            expectedStructuralRevision: structural,
          });
          break;
        }
        case 'preference.set': {
          keys('key', 'value');
          if (typeof command.key !== 'string') throw fail([...at, 'key'], 'key must be a string.');
          commands.push({
            kind: command.kind,
            key: command.key,
            value: command.value,
            expectedRevision: readPreferenceStateSync(driver, command.key).revision,
          });
          break;
        }
        case 'planning.set': {
          keys('values');
          commands.push({
            kind: command.kind,
            expectedRevision: readPlanningSettingsSync(driver)?.revision ?? null,
            values: command.values,
          });
          break;
        }
        case 'reminder.create': {
          keys('clientRef', 'values');
          standalone();
          const input = values();
          only(input, ['title', 'notes', 'taskId', 'trigger', 'pastDue', 'expiresAfterMinutes'], [...at, 'values']);
          if (input.taskId === undefined || input.taskId === null) throw fail([...at, 'values', 'taskId'], 'A reminder needs a task: set taskId to the task it is about.');
          const taskId = resolve(input.taskId, 'task', [...at, 'values', 'taskId']).id;
          const id = `r_${nanoid(8)}`;
          commands.push({
            kind: 'reminder.create', id, ...clientRef(), expectedRevision: null, expectedStructuralRevision: structural,
            values: { title: input.title ?? null, notes: input.notes ?? null, taskId, trigger: input.trigger, pastDue: input.pastDue,
              ...(input.expiresAfterMinutes === undefined ? {} : { expiresAfterMinutes: input.expiresAfterMinutes }) },
          });
          register('reminder', id);
          break;
        }
        case 'reminder.content.set':
        case 'reminder.trigger.set': {
          keys('id', 'values');
          standalone();
          const id = idOf('reminder');
          const input = values();
          const row = liveRow('reminder', id, [...at, 'id']);
          const current: Json = command.kind === 'reminder.content.set'
            ? { title: row.title, notes: row.notes }
            : { trigger: JSON.parse(String(row.trigger_json)) as Json, pastDue: row.past_due, expiresAfterMinutes: row.expires_after_minutes };
          only(input, Object.keys(current), [...at, 'values']);
          commands.push({ kind: command.kind, id, expectedRevision: edit('reminder', id), values: { ...current, ...input } });
          break;
        }
        case 'reminder.status.set': {
          keys('id', 'status');
          standalone();
          const id = idOf('reminder');
          commands.push({ kind: command.kind, id, expectedRevision: edit('reminder', id), status: command.status });
          break;
        }
        case 'reminder.snooze': {
          keys('id', 'until');
          standalone();
          const id = idOf('reminder');
          commands.push({ kind: command.kind, id, expectedRevision: edit('reminder', id), until: command.until });
          break;
        }
        case 'reminder.acknowledge': {
          keys('id');
          standalone();
          const id = idOf('reminder');
          commands.push({ kind: command.kind, id, expectedRevision: edit('reminder', id) });
          break;
        }
        case 'filter.set': {
          keys('id', 'values');
          standalone();
          const input = values();
          only(input, ['title', 'position', 'query'], [...at, 'values']);
          if (command.id === undefined) {
            commands.push({ kind: command.kind, id: `f_${nanoid(8)}`, expectedRevision: null, values: { position: null, ...input } });
            break;
          }
          const id = idOf('filter');
          const row = liveRow('filter', id, [...at, 'id']);
          // A stored question this version can't read is not sent back as it is: say what it should be instead.
          const stored = readStoredQuery(String(row.query_json));
          commands.push({ kind: command.kind, id, expectedRevision: edit('filter', id),
            values: { title: row.title, position: row.position, ...(stored.ok ? { query: stored.value } : {}), ...input } });
          break;
        }
        case 'filter.delete': {
          keys('id');
          standalone();
          const id = idOf('filter');
          commands.push({ kind: command.kind, id, expectedRevision: edit('filter', id) });
          break;
        }
        default:
          throw fail([...at, 'kind'], `Unknown command kind "${String(command.kind)}"; see describe_commands.`);
      }
    }

    return {
      contractVersion: 2,
      commandId,
      actor,
      ...(args.reason === undefined ? {} : { reason: args.reason }),
      ...(commands.length > 1 ? { expectedStructuralRevision: structural } : {}),
      commands,
    };
  });
}

export type SyncVerbName = keyof typeof SYNC_TASK_VERBS;

/**
 * Single-transaction MCP verb execution inside `WorkspaceDO`:
 * computes SHA-256 requestHash & derivedId BEFORE entering `transactionSync`,
 * then reads, compiles, validates, and commits atomically with zero retry loop.
 */
export async function executeToolVerbSync(
  driver: SqlDriver,
  tool: SyncVerbName,
  rawArgs: unknown,
): Promise<unknown> {
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw refuseVerb('Expected an input object.');
  }
  const { commandId: suppliedId, expectedRevision, ...args } = rawArgs as Json;
  if (suppliedId !== undefined && (typeof suppliedId !== 'string' || !COMMAND_ID.test(suppliedId))) {
    throw refuseVerb('commandId must look like c_ followed by 5–64 letters, digits, _ or -.', ['commandId']);
  }
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0)) {
    throw refuseVerb('expectedRevision must be a non-negative integer.', ['expectedRevision']);
  }

  const requestHash = await toolRequestHash(tool, { ...args, ...(expectedRevision === undefined ? {} : { expectedRevision }) });
  const rawCommandId = (suppliedId as string | undefined) ?? `c_${nanoid(16)}`;
  const parsedCommandId = parseCommandId(rawCommandId);
  if (!parsedCommandId.ok) throw refuseVerb('commandId must look like c_ followed by 5–64 letters, digits, _ or -.', ['commandId']);
  const commandId = parsedCommandId.value;
  const derivedTaskId = await derivedId('t', commandId, 0);
  // One ID per tag name the call might create, in the order given. A retry after a lost reply mints the same ones.
  const derivedTagIds = await Promise.all(Array.from({ length: Array.isArray(args.tags) ? Math.min(args.tags.length, TASK_TAGS_MAX) : 0 },
    (_, index) => derivedId('g', commandId, index)));
  const compile = SYNC_TASK_VERBS[tool];

  return driver.transactionSync(() => {
    if (suppliedId !== undefined) {
      const replay = findToolReceiptSync(driver, commandId, tool, requestHash);
      if (replay) return replay.response;
    }

    const structural = queryOne(
      driver,
      StructuralRevisionRowSchema,
      'workspace_versions',
      'SELECT structural_revision FROM workspace_versions WHERE id=1',
    ).structural_revision;

    const ctx: SyncVerbCtx = {
      tool,
      commandId,
      structural,
      expectedRevision: expectedRevision as number | null | undefined,
      derivedTaskId,
      derivedTagIds,
      tags: () => readTagsSync(driver),
      read(entity, id) {
        const key = parseEntityReadKey({ entity, id });
        if (!key.ok) throw refuseVerb(key.error[0]?.message ?? `Invalid ${entity} id.`);
        return readEntitySnapshotSync(driver, key.value);
      },
      readLink(from, to, linkType) {
        const key = parseLinkKey({ entity: 'link', from, to, linkType });
        if (!key.ok) throw refuseVerb(key.error[0]?.message ?? 'Invalid link key.');
        return readLinkContextSync(driver, key.value).current;
      },
      steps(id) {
        return readSteps(defaultSyncReader(driver), id).map(step => ({ entity: 'task', id: step.id, expectedRevision: step.version?.revision ?? 0 }));
      },
      getPlanningSettings() {
        return readPlanningSettingsSync(driver);
      },
    };

    const draft = compile(ctx, args);
    const clock = serverClock();
    if (draft.kind === 'noop') {
      const ops: Op[] = [
        {
          kind: 'receipt.insert_noop',
          commandId,
          payloadHash: requestHash,
          serverNow: clock,
          tool,
          response: draft.response,
        },
      ];
      const applied = applyPlanSync(driver, { assertions: draft.guards, ops });
      if (!applied.ok) {
        throw mapPlanFailure(applied.error, {
          fallbackMessage: 'The command receipt could not be committed.',
          recoveryHint: 'Keep this command ID and arguments; retry after the service recovers.',
        });
      }
      return draft.response;
    }

    const parsed = parseSchema(CommandEnvelopeSchema, {
      contractVersion: 2,
      commandId,
      actor: 'llm',
      ...(draft.commands.length > 1 ? { expectedStructuralRevision: structural } : {}),
      commands: draft.commands,
    });
    if (!parsed.ok) throw new CommandError(invalidInput(parsed.error), 400);

    const planned = planCommandSync(driver, parsed.value, requestHash, clock);
    const response = draft.respond(planned.result);
    const ops: Op[] = planned.plan.ops.map(op =>
      op.kind === 'receipt.insert' ? { ...op, stored: { tool, response } } : op,
    );
    const applied = applyPlanSync(driver, { ...planned.plan, ops });
    if (!applied.ok) {
      throw mapPlanFailure(applied.error, {
        fallbackMessage: 'The command could not be committed.',
        recoveryHint: 'Keep this command ID and arguments; retry after the service recovers. No partial command was committed.',
      });
    }
    return response;
  });
}
