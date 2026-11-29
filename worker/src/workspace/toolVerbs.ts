import { parseDueDateParts } from '@shared/parse';
import { parseTemporalPoint, parseTemporalPointText } from '@shared/temporal';
import type { ChangesResult } from '@shared/wire/commands';
import type { PlanningSettings } from '@shared/wire/planning';
import type { ReceiptTool } from '@shared/wire/receipts';
import { parseEntityKey, type EntitySnapshot, type LinkSnapshot } from '@shared/wire/versions';
import type { ToolLogDraft } from '../db';
import { CommandError } from '../domain/commands';
import type { PreCheck } from '../domain/Op';
import { parsePositiveFinite } from '../parse';

export type Json = Record<string, unknown>;

export type SyncDraft =
  | { kind: 'commands'; commands: Json[]; respond: (result: ChangesResult) => { response: unknown; log: ToolLogDraft | null } }
  | { kind: 'noop'; guards: PreCheck[]; response: unknown; log: ToolLogDraft | null };

export interface SyncVerbCtx {
  tool: ReceiptTool;
  commandId: string;
  structural: number;
  expectedRevision: number | null | undefined;
  derivedTaskId: string;
  read(entity: 'task' | 'project', id: string): EntitySnapshot;
  readLink(from: string, to: string, linkType: 'blocks' | 'related'): LinkSnapshot;
  getPlanningSettings(): PlanningSettings | null;
}

export type SyncCompiler = (ctx: SyncVerbCtx, args: Json) => SyncDraft;

const DEFAULT_FOCUS_HOURS = 3;
const MAX_FOCUS_HOURS = 24;

export const refuseVerb = (message: string, path: string[] = []): CommandError =>
  new CommandError(
    {
      code: 'invalid_input',
      path,
      message,
      retryable: false,
      recoveryHint: 'Correct the reported input fields.',
      details: [{ code: 'invalid_input', path, message }],
    },
    400,
  );

export const notFoundVerb = (message: string): CommandError =>
  new CommandError(
    { code: 'not_found', path: [], message, retryable: false, recoveryHint: 'Check the ID with find or get_context.' },
    404,
  );

const str = (args: Json, key: string): string => {
  if (typeof args[key] !== 'string') throw refuseVerb(`${key} must be a string.`, [key]);
  return args[key] as string;
};

const entry = (log: ToolLogDraft) => ({ tool_name: log.tool_name, title: log.title, detail: log.detail });

function liveTask(ctx: SyncVerbCtx, id: string) {
  if (!parseEntityKey({ entity: 'task', id }).ok) throw notFoundVerb('Task not found');
  const snapshot = ctx.read('task', id);
  if (snapshot.entity !== 'task' || snapshot.row === null || snapshot.version === null) throw notFoundVerb('Task not found');
  return { row: snapshot.row, revision: snapshot.version.revision as number };
}

function projectRef(ctx: SyncVerbCtx, id: unknown, path: string[]) {
  if (id === null) return null;
  if (typeof id !== 'string') throw refuseVerb('project_id must be a string or null.', path);
  if (!parseEntityKey({ entity: 'project', id }).ok) throw notFoundVerb('Project not found');
  const snapshot = ctx.read('project', id);
  if (snapshot.row === null || snapshot.version === null) throw notFoundVerb('Project not found');
  return { id, expectedRevision: snapshot.version.revision as number };
}

function dueParts(input: unknown, explicitAllDay?: boolean | null) {
  const parsed = parseDueDateParts(input);
  if (!parsed.ok) throw refuseVerb(parsed.error[0]?.message ?? 'Invalid due date.', ['due_date']);
  return { dueDate: parsed.value.due_date as string, dueAllDay: explicitAllDay ?? parsed.value.due_all_day };
}

function rolePoint(ctx: SyncVerbCtx, input: unknown, timezone: string | undefined, field: string): Json | null {
  if (input === null) return null;
  if (typeof input === 'object' && !Array.isArray(input)) return input as Json;
  if (typeof input !== 'string') {
    throw refuseVerb(`${field} must be a YYYY-MM-DD date, an ISO instant with an offset, a TemporalPoint object, or null.`, [field]);
  }
  const zone = timezone ?? ctx.getPlanningSettings()?.timezone;
  if (zone === undefined) {
    throw refuseVerb(`${field} needs a time zone: pass timezone (an IANA name), or set the workspace timezone with a planning.set command.`, ['timezone']);
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(input) ? { kind: 'date', date: input, timezone: zone } : { kind: 'instant', at: input, timezone: zone };
}

function dateRoleCommand(
  ctx: SyncVerbCtx,
  args: Json,
  id: string,
  current: { available_from: string | null; deadline: string | null },
  expectedRevision: number,
): Json | null {
  if (args.available_from === undefined && args.deadline === undefined) return null;
  if (args.timezone !== undefined && typeof args.timezone !== 'string') throw refuseVerb('timezone must be a string.', ['timezone']);
  const stored = (text: string | null) => {
    const parsed = text === null ? null : parseTemporalPointText(text);
    return parsed?.ok ? parsed.value : null;
  };
  const values = {
    availableFrom: args.available_from === undefined ? stored(current.available_from) : rolePoint(ctx, args.available_from, args.timezone as string | undefined, 'available_from'),
    deadline: args.deadline === undefined ? stored(current.deadline) : rolePoint(ctx, args.deadline, args.timezone as string | undefined, 'deadline'),
  };
  for (const [field, point] of [['available_from', values.availableFrom], ['deadline', values.deadline]] as const) {
    if (point !== null && !parseTemporalPoint(point).ok) {
      throw refuseVerb(`${field} is not a valid date or instant with an IANA time zone.`, [field]);
    }
  }
  return { kind: 'task.dates.set', id, expectedRevision, values };
}

function parentRef(ctx: SyncVerbCtx, id: unknown, path: string[]) {
  if (id === null) return null;
  if (typeof id !== 'string') throw refuseVerb('parent_id must be a task id or null.', path);
  return { id, expectedRevision: liveTask(ctx, id).revision };
}

function positionArg(args: Json): number | null {
  if (args.position === undefined || args.position === null) return null;
  if (typeof args.position !== 'number' || !Number.isFinite(args.position)) throw refuseVerb('position must be a finite number or null.', ['position']);
  return args.position;
}

function taskRowOf(result: ChangesResult, id: string) {
  const change = result.changes.find(candidate => candidate.entity === 'task' && candidate.id === id);
  if (!change || change.entity !== 'task' || !('row' in change.after)) throw new Error(`Result holds no row for task ${id}.`);
  return change.after.row;
}

export const addTaskSync: SyncCompiler = (ctx, args) => {
  const id = ctx.derivedTaskId;
  const project = args.project_id === undefined ? null : projectRef(ctx, args.project_id, ['project_id']);
  const commands: Json[] = [{
    kind: 'task.create',
    id,
    expectedRevision: null,
    expectedStructuralRevision: ctx.structural,
    values: { title: args.title, notes: args.notes ?? null, kickoffNote: args.kickoff_note ?? null, taskType: args.task_type ?? 'action', project },
  }];
  const recurrence = args.recurrence ?? null;
  if ((args.due_date ?? null) !== null || recurrence !== null) {
    const due = args.due_date === undefined || args.due_date === null ? { dueDate: null, dueAllDay: null } : dueParts(args.due_date);
    commands.push({ kind: 'task.legacy-schedule.set', id, expectedRevision: 1, values: { ...due, recurrence } });
  }
  const dates = dateRoleCommand(ctx, args, id, { available_from: null, deadline: null }, 1);
  const parent = args.parent_id === undefined ? null : parentRef(ctx, args.parent_id, ['parent_id']);
  if (dates) commands.push(dates);
  if (parent) commands.push({ kind: 'task.parent.set', id, expectedRevision: 1, expectedStructuralRevision: ctx.structural, parent, position: positionArg(args) });
  return {
    kind: 'commands',
    commands,
    respond: result => {
      const row = taskRowOf(result, id);
      const log: ToolLogDraft = { tool_name: 'add_task', task_id: id, title: row.title, detail: row.due_date ?? null };
      return { response: { ...row, action_log_entry: entry(log) }, log };
    },
  };
};

export const completeTaskSync: SyncCompiler = (ctx, args) => {
  const id = str(args, 'task_id');
  const { row, revision } = liveTask(ctx, id);
  const successor = row.recurrence !== null ? { id: ctx.derivedTaskId } : null;
  return {
    kind: 'commands',
    commands: [{ kind: 'task.complete', id, expectedRevision: ctx.expectedRevision ?? revision, expectedStructuralRevision: ctx.structural, successor }],
    respond: result => {
      const completed = taskRowOf(result, id);
      const next = successor ? taskRowOf(result, successor.id) : undefined;
      const log: ToolLogDraft = { tool_name: 'complete_task', task_id: id, title: completed.title, detail: next ? `→ recurs ${next.due_date}` : null };
      return { response: { completed, ...(next ? { next } : {}), action_log_entry: entry(log) }, log };
    },
  };
};

export const deferTaskSync: SyncCompiler = (ctx, args) => {
  const id = str(args, 'task_id');
  const kind = args.kind;
  if (kind !== 'until' && kind !== 'someday') throw refuseVerb('kind must be "until" or "someday"', ['kind']);
  const until = args.until as string | undefined;
  if (kind === 'until' && !until) throw refuseVerb('until is required when kind="until"', ['until']);
  if (kind === 'someday' && until !== undefined && until !== null) throw refuseVerb('until must be omitted when kind is someday.', ['until']);
  const { revision } = liveTask(ctx, id);
  const defer = kind === 'someday' ? { kind: 'someday' } : { kind: 'until', until };
  return {
    kind: 'commands',
    commands: [{ kind: 'task.defer.set', id, expectedRevision: ctx.expectedRevision ?? revision, defer }],
    respond: result => {
      const row = taskRowOf(result, id);
      const log: ToolLogDraft = { tool_name: 'defer_task', task_id: id, title: row.title, detail: kind === 'someday' ? 'someday' : (until ?? '') };
      return { response: { ...row, action_log_entry: entry(log) }, log };
    },
  };
};

export const focusTaskSync: SyncCompiler = (ctx, args) => {
  const id = str(args, 'task_id');
  let hours = DEFAULT_FOCUS_HOURS;
  if (args.hours !== undefined) {
    const parsed = parsePositiveFinite(MAX_FOCUS_HOURS, args.hours);
    if (!parsed.ok) {
      throw refuseVerb(`hours must be a finite positive number no greater than ${MAX_FOCUS_HOURS}: ${parsed.error.map(e => e.message).join('; ')}`, ['hours']);
    }
    hours = parsed.value;
  }
  const { revision } = liveTask(ctx, id);
  const focusedUntil = new Date(Date.now() + hours * 3600000).toISOString();
  return {
    kind: 'commands',
    commands: [{ kind: 'task.focus.set', id, expectedRevision: ctx.expectedRevision ?? revision, focusedUntil }],
    respond: result => {
      const row = taskRowOf(result, id);
      const log: ToolLogDraft = { tool_name: 'focus_task', task_id: id, title: row.title, detail: `${hours}h` };
      return { response: { ...row, action_log_entry: entry(log) }, log };
    },
  };
};

export const updateTaskSync: SyncCompiler = (ctx, args) => {
  const { task_id: _taskId, ...patch } = args;
  const id = str(args, 'task_id');
  if (patch.status === 'done') throw refuseVerb('Use complete_task to mark a task done.', ['status']);
  if (patch.status !== undefined && patch.status !== 'pending') throw refuseVerb('status must be "pending".', ['status']);
  const { row, revision } = liveTask(ctx, id);
  const base = ctx.expectedRevision ?? revision;
  const commands: Json[] = [];
  const guard = () => (commands.length === 0 ? base : base + 1);

  if (patch.status === 'pending' && row.status === 'done') commands.push({ kind: 'task.reopen', id, expectedRevision: guard() });

  if (['title', 'notes', 'kickoff_note', 'session_log'].some(key => patch[key] !== undefined)) {
    const pick = (key: 'title' | 'notes' | 'kickoff_note' | 'session_log') => (patch[key] !== undefined ? patch[key] : row[key]);
    commands.push({
      kind: 'task.content.set',
      id,
      expectedRevision: guard(),
      values: { title: pick('title'), notes: pick('notes'), kickoffNote: pick('kickoff_note'), sessionLog: pick('session_log') },
    });
  }

  if (patch.due_date !== undefined || patch.due_all_day !== undefined || patch.recurrence !== undefined) {
    let dueDate: string | null;
    let dueAllDay: boolean | null;
    if (patch.due_date !== undefined) {
      ({ dueDate, dueAllDay } =
        patch.due_date === null ? { dueDate: null, dueAllDay: null } : dueParts(patch.due_date, patch.due_all_day as boolean | null | undefined));
    } else {
      dueDate = row.due_date;
      dueAllDay = patch.due_all_day !== undefined ? (patch.due_all_day as boolean | null) : row.due_all_day;
    }
    commands.push({
      kind: 'task.legacy-schedule.set',
      id,
      expectedRevision: guard(),
      values: { dueDate, dueAllDay, recurrence: patch.recurrence !== undefined ? patch.recurrence : row.recurrence },
    });
  }

  const dates = dateRoleCommand(ctx, patch, id, row, guard());
  if (dates) commands.push(dates);

  if (patch.task_type !== undefined) commands.push({ kind: 'task.type.set', id, expectedRevision: guard(), taskType: patch.task_type });

  const parentChange = patch.parent_id !== undefined || patch.position !== undefined;
  const parentCommand = (parent: unknown, position: number | null) =>
    commands.push({ kind: 'task.parent.set', id, expectedRevision: guard(), expectedStructuralRevision: ctx.structural, parent, position });
  if (patch.project_id !== undefined && parentChange && row.parent_id) parentCommand(null, null);
  if (patch.project_id !== undefined) {
    commands.push({
      kind: 'task.project.set',
      id,
      expectedRevision: guard(),
      expectedStructuralRevision: ctx.structural,
      project: projectRef(ctx, patch.project_id, ['project_id']),
    });
  }
  if (parentChange) {
    const parent =
      patch.parent_id === undefined
        ? (row.parent_id ?? null) === null
          ? null
          : parentRef(ctx, row.parent_id, ['parent_id'])
        : parentRef(ctx, patch.parent_id, ['parent_id']);
    if (parent !== null || (row.parent_id && patch.project_id === undefined)) {
      parentCommand(parent, patch.position === undefined ? (row.position ?? null) : positionArg(patch));
    }
  }

  if (patch.defer_kind !== undefined) {
    const kind = patch.defer_kind;
    if (kind !== 'none' && kind !== 'someday' && kind !== 'until') throw refuseVerb('defer_kind must be "none", "someday" or "until".', ['defer_kind']);
    commands.push({ kind: 'task.defer.set', id, expectedRevision: guard(), defer: kind === 'until' ? { kind, until: patch.defer_until } : { kind } });
  } else if (patch.defer_until !== undefined) {
    throw refuseVerb('defer_until needs defer_kind; use defer_task to defer a task.', ['defer_until']);
  }

  if (patch.focused_until !== undefined) {
    if (patch.focused_until !== null || row.status === 'pending') {
      if (patch.focused_until !== null && row.status !== 'pending') throw refuseVerb('Only pending tasks can change focus.', ['focused_until']);
      commands.push({ kind: 'task.focus.set', id, expectedRevision: guard(), focusedUntil: patch.focused_until });
    }
  }

  const titleOf = (title: string): ToolLogDraft => ({ tool_name: 'update_task', task_id: id, title, detail: null });
  if (commands.length === 0) {
    if (typeof ctx.expectedRevision === 'number' && ctx.expectedRevision !== revision) {
      throw new CommandError({
        code: 'revision_conflict',
        path: ['expectedRevision'],
        message: `Task ${id} is at revision ${revision}, not ${ctx.expectedRevision}.`,
        retryable: false,
        expectedRevision: ctx.expectedRevision as never,
        recoveryHint: 'Read the task with get_context and repeat the call against its current revision.',
      });
    }
    const log = titleOf(row.title);
    return {
      kind: 'noop',
      guards: [{ kind: 'entity.revision', key: { entity: 'task', id } as never, expected: revision as never }],
      response: { ...row, action_log_entry: entry(log) },
      log,
    };
  }
  return {
    kind: 'commands',
    commands,
    respond: result => {
      const updated = taskRowOf(result, id);
      const log = titleOf(updated.title);
      return { response: { ...updated, action_log_entry: entry(log) }, log };
    },
  };
};

export const SYNC_TASK_VERBS = {
  add_task: addTaskSync,
  complete_task: completeTaskSync,
  defer_task: deferTaskSync,
  focus_task: focusTaskSync,
  update_task: updateTaskSync,
} as const;
