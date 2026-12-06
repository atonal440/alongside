import { describe, expect, it } from 'vitest';
import { parseChangesResult } from '@shared/wire/commands';
import { parseWorkspaceSnapshot } from '@shared/wire/sync';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';
import { sqliteD1 } from '../helpers/sqliteD1';
import { DB } from '../../src/db';
import { callReadTool } from '../../src/reads';
import { parseCommandEnvelope } from '@shared/wire/commands';

type Json = Record<string, any>;

function setup() {
  const driver = new NodeSqlDriver();
  applyWorkspaceMigrations(driver);
  const engine = new WorkspaceEngine(driver);
  let n = 0;
  const structural = async () => ((await engine.callCommandTool('get_workspace_snapshot', {})) as Json).structuralRevision as number;
  const apply = async (command: Json) => engine.callMcpTool('apply_changes', { contractVersion: 2, commandId: `c_rem${String(++n).padStart(4, '0')}`, actor: 'llm', commands: [command] }) as Promise<Json>;
  const revision = async (id: string) => ((await engine.callMcpTool('get_context', { entity: 'reminder', id, depth: 0 })) as Json).version.revision as number;
  const addTask = async (id: string, title = 'Taxes') => apply({ kind: 'task.create', id, expectedRevision: null, expectedStructuralRevision: await structural(),
    values: { title, notes: null, kickoffNote: null, taskType: 'action', project: null } });
  return { driver, engine, apply, structural, revision, addTask };
}

const at = (iso: string) => ({ kind: 'at', at: iso });
const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16) + ':00Z';

describe('reminders on the Durable Object workspace', () => {
  it('creates a standalone reminder, versions it and feeds it to sync', async () => {
    const { engine, apply, structural } = setup();
    const result = await apply({ kind: 'reminder.create', id: 'r_call001', clientRef: 'call', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Call the bank', notes: null, taskId: null, trigger: at(future), pastDue: 'send_now' } });
    expect(parseChangesResult(result).ok).toBe(true);
    expect(result.refs).toEqual({ call: 'r_call001' });
    expect(result.changes[0].after).toMatchObject({ revision: 1, row: { id: 'r_call001', status: 'active', expires_after_minutes: 1440, task_id: null } });

    const snapshot = await engine.callCommandTool('get_workspace_snapshot', {});
    expect(parseWorkspaceSnapshot(snapshot).ok).toBe(true);
    expect((snapshot as Json).entities).toContainEqual(expect.objectContaining({ entity: 'reminder', key: 'r_call001', revision: 1 }));
    const delta = await engine.callCommandTool('get_workspace_delta', { cursor: { epoch: 0, sequence: 0 } }) as Json;
    expect(delta.changes.some((change: Json) => change.entity.entity === 'reminder')).toBe(true);

    const history = await engine.callMcpTool('get_history', {}) as Json;
    expect(history.entries).toContainEqual(expect.objectContaining({ source: 'action_log', tool_name: 'reminder.create', title: 'Call the bank' }));
  });

  it('refuses a standalone reminder without a title or with a task-relative time', async () => {
    const { apply, structural } = setup();
    await expect(apply({ kind: 'reminder.create', id: 'r_bad0001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: null, notes: null, taskId: null, trigger: at(future), pastDue: 'send_now' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(apply({ kind: 'reminder.create', id: 'r_bad0002', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'X', notes: null, taskId: null, trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: 0 } }, pastDue: 'skip' } }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(apply({ kind: 'reminder.create', id: 'r_bad0003', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: null, notes: null, taskId: 't_missing1', trigger: at(future), pastDue: 'skip' } })).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
  });

  it('follows the task date it is anchored on and lists under the task', async () => {
    const { engine, apply, structural, addTask } = setup();
    await addTask('t_taxes01');
    await apply({ kind: 'reminder.create', id: 'r_taxes01', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: null, notes: null, taskId: 't_taxes01', trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: -60 } }, pastDue: 'inbox_only' } });

    let context = await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_taxes01' }) as Json;
    expect(context.context.resolution).toEqual({ state: 'waiting', reason: 'missing_anchor' });
    expect(context.context.task).toMatchObject({ id: 't_taxes01' });

    const taskRevision = ((await engine.callMcpTool('get_context', { entity: 'task', id: 't_taxes01', depth: 0 })) as Json).version.revision;
    await apply({ kind: 'task.dates.set', id: 't_taxes01', expectedRevision: taskRevision,
      values: { availableFrom: null, deadline: { kind: 'instant', at: '2027-04-15T21:00:00Z', timezone: 'America/Chicago' } } });
    context = await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_taxes01' }) as Json;
    expect(context.context.resolution).toMatchObject({ state: 'scheduled', fireAt: '2027-04-15T20:00:00Z', sourceTaskId: 't_taxes01' });

    const taskContext = await engine.callMcpTool('get_context', { entity: 'task', id: 't_taxes01' }) as Json;
    expect(taskContext.context.reminders).toEqual([expect.objectContaining({ id: 'r_taxes01', resolution: expect.objectContaining({ state: 'scheduled' }) })]);
    const found = await engine.callMcpTool('find', { entity: 'reminder', filter: { task_id: 't_taxes01' } }) as Json;
    expect(found.items.map((item: Json) => item.id)).toEqual(['r_taxes01']);
    expect((await engine.callMcpTool('find', { entity: 'reminder', filter: { task_id: null } }) as Json).items).toEqual([]);

    const history = await engine.callMcpTool('get_history', {}) as Json;
    expect(history.entries).toContainEqual(expect.objectContaining({ tool_name: 'reminder.create', task_id: 't_taxes01', title: 'Taxes' }));
  });

  it('snoozes, acknowledges, re-arms on a new time, and ends at cancel', async () => {
    const { engine, apply, structural, revision } = setup();
    await apply({ kind: 'reminder.create', id: 'r_flow001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Stretch', notes: null, taskId: null, trigger: at(future), pastDue: 'send_now', expiresAfterMinutes: 30 } });
    const later = new Date(Date.parse(future) + 10 * 60_000).toISOString();
    // A snooze only delays: a time before the reminder is due would make it fire sooner.
    const sooner = new Date(Date.parse(future) - 10 * 60_000).toISOString();
    await expect(apply({ kind: 'reminder.snooze', id: 'r_flow001', expectedRevision: await revision('r_flow001'), until: sooner }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    const snoozed = await apply({ kind: 'reminder.snooze', id: 'r_flow001', expectedRevision: await revision('r_flow001'), until: later });
    expect(snoozed.changes[0].after.row).toMatchObject({ snoozed_until: later.slice(0, 16) + ':00Z', snoozed_fire_at: future });
    await expect(apply({ kind: 'reminder.snooze', id: 'r_flow001', expectedRevision: await revision('r_flow001'), until: '2020-01-01T00:00:00Z' }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input' } });

    const acknowledged = await apply({ kind: 'reminder.acknowledge', id: 'r_flow001', expectedRevision: await revision('r_flow001') });
    expect(acknowledged.changes[0].after.row).toMatchObject({ status: 'acknowledged', snoozed_until: null, snoozed_fire_at: null });
    await expect(apply({ kind: 'reminder.acknowledge', id: 'r_flow001', expectedRevision: await revision('r_flow001') }))
      .rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
    expect((await engine.callMcpTool('find', { entity: 'reminder' }) as Json).items).toEqual([]);
    expect((await engine.callMcpTool('find', { entity: 'reminder', filter: { status: 'acknowledged' } }) as Json).items).toHaveLength(1);

    const rearmed = await apply({ kind: 'reminder.trigger.set', id: 'r_flow001', expectedRevision: await revision('r_flow001'),
      values: { trigger: at(later), pastDue: 'skip' } });
    expect(rearmed.changes[0].after.row).toMatchObject({ status: 'active', past_due: 'skip', expires_after_minutes: 1440 });

    await apply({ kind: 'reminder.status.set', id: 'r_flow001', expectedRevision: await revision('r_flow001'), status: 'cancelled' });
    await expect(apply({ kind: 'reminder.status.set', id: 'r_flow001', expectedRevision: await revision('r_flow001'), status: 'active' }))
      .rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
  });

  it('keeps reminder commands standalone', async () => {
    const { engine, structural } = setup();
    const create = (id: string) => ({ kind: 'reminder.create', id, expectedRevision: null, expectedStructuralRevision: 0,
      values: { title: 'A', notes: null, taskId: null, trigger: at(future), pastDue: 'send_now' } });
    await expect(engine.callCommandTool('apply_changes', { contractVersion: 2, commandId: 'c_batch0001', actor: 'llm',
      expectedStructuralRevision: await structural(), commands: [create('r_batch001'), create('r_batch002')] })).rejects.toBeDefined();
  });

  it('fills in revisions for loose intents', async () => {
    const { engine, addTask } = setup();
    await addTask('t_loose001', 'Dentist');
    const loose = async (command: Json) => {
      const preview = await engine.callMcpTool('preview_changes', { intent: true, contractVersion: 2, commands: [command] }) as Json;
      return engine.callMcpTool('apply_changes', preview.pinnedEnvelope) as Promise<Json>;
    };
    const created = await loose({ kind: 'reminder.create',
      values: { taskId: 't_loose001', trigger: { kind: 'task_date', role: 'target', offset: { kind: 'elapsed_minutes', minutes: -30 } }, pastDue: 'send_now' } });
    const id = created.changes[0].id as string;
    expect(id).toMatch(/^r_/);
    const edited = await loose({ kind: 'reminder.content.set', id, values: { notes: 'Bring the card' } });
    expect(edited.changes[0].after.row).toMatchObject({ title: null, notes: 'Bring the card' });
    const retimed = await loose({ kind: 'reminder.trigger.set', id, values: { pastDue: 'skip' } });
    expect(retimed.changes[0].after.row).toMatchObject({ past_due: 'skip', trigger_json: created.changes[0].after.row.trigger_json });
    const paused = await loose({ kind: 'reminder.status.set', id, status: 'paused' });
    expect(paused.changes[0].after).toMatchObject({ revision: 4, row: { status: 'paused' } });
  });

  it('exports and restores reminders', async () => {
    const { engine, apply, structural } = setup();
    await apply({ kind: 'reminder.create', id: 'r_keep001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Keep me', notes: 'n', taskId: null, trigger: at(future), pastDue: 'send_now' } });
    const exported = await engine.callCommandTool('export_workspace', {}) as Json;
    expect(exported.reminders).toEqual([expect.objectContaining({ id: 'r_keep001', title: 'Keep me' })]);

    const target = setup();
    const cursor = ((await target.engine.callCommandTool('get_workspace_snapshot', {})) as Json).cursor;
    const restored = await target.engine.callCommandTool('restore_workspace', { contractVersion: 2, mode: 'apply', expectedCursor: cursor, document: exported }) as Json;
    expect(restored.restores.reminders).toBe(1);
    const found = await target.engine.callMcpTool('find', { entity: 'reminder' }) as Json;
    expect(found.items).toEqual([expect.objectContaining({ id: 'r_keep001', notes: 'n' })]);
  });

  it('describes the reminder command family', async () => {
    const { engine } = setup();
    const described = await engine.callMcpTool('describe_commands', { family: 'reminder' }) as Json;
    expect(described.commands.map((variant: Json) => variant.properties.kind.const)).toEqual([
      'reminder.create', 'reminder.content.set', 'reminder.trigger.set', 'reminder.status.set', 'reminder.snooze', 'reminder.acknowledge']);
  });

  it('is refused on the D1 backend, which has no reminders', async () => {
    const { sql, d1 } = sqliteD1();
    try {
      const db = new DB(d1);
      const envelope = parseCommandEnvelope({ contractVersion: 2, commandId: 'c_d1remind', actor: 'llm', commands: [{ kind: 'reminder.create', id: 'r_d1remind',
        expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'A', notes: null, taskId: null, trigger: at(future), pastDue: 'send_now' } }] });
      if (!envelope.ok) throw new Error('bad envelope');
      await expect(db.applyChanges(envelope.value)).rejects.toMatchObject({ status: 400, detail: { code: 'unsupported' } });
      await expect(db.previewChanges(envelope.value)).rejects.toMatchObject({ detail: { code: 'unsupported' } });
      expect((await callReadTool('find', { entity: 'reminder' }, db) as Json).items).toEqual([]);
    } finally { sql.close(); }
  });
});
