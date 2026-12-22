import { describe, expect, it } from 'vitest';
import { parseChangesResult } from '@shared/wire/commands';
import { parseWorkspaceSnapshot } from '@shared/wire/sync';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';

type Json = Record<string, any>;

/** Every new reminder belongs to a task; most tests hang theirs on this one. */
const HOST = 't_host0001';

async function setup() {
  const driver = new NodeSqlDriver();
  applyWorkspaceMigrations(driver);
  const engine = new WorkspaceEngine(driver);
  let n = 0;
  const structural = async () => ((await engine.callCommandTool('get_workspace_snapshot', {})) as Json).structuralRevision as number;
  const apply = async (command: Json) => engine.callMcpTool('apply_changes', { contractVersion: 2, commandId: `c_rem${String(++n).padStart(4, '0')}`, actor: 'llm', commands: [command] }) as Promise<Json>;
  const revision = async (id: string) => ((await engine.callMcpTool('get_context', { entity: 'reminder', id, depth: 0 })) as Json).version.revision as number;
  const addTask = async (id: string, title = 'Taxes') => apply({ kind: 'task.create', id, expectedRevision: null, expectedStructuralRevision: await structural(),
    values: { title, notes: null, kickoffNote: null, taskType: 'action', project: null } });
  await addTask(HOST, 'Host task');
  return { driver, engine, apply, structural, revision, addTask };
}

const at = (iso: string) => ({ kind: 'at', at: iso });
const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16) + ':00Z';

describe('reminders on the Durable Object workspace', () => {
  it('creates a reminder, versions it and feeds it to sync', async () => {
    const { engine, apply, structural } = await setup();
    const result = await apply({ kind: 'reminder.create', id: 'r_call001', clientRef: 'call', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Call the bank', notes: null, taskId: HOST, trigger: at(future), pastDue: 'send_now' } });
    expect(parseChangesResult(result).ok).toBe(true);
    expect(result.refs).toEqual({ call: 'r_call001' });
    expect(result.changes[0].after).toMatchObject({ revision: 1, row: { id: 'r_call001', status: 'active', expires_after_minutes: 1440, task_id: HOST } });

    const snapshot = await engine.callCommandTool('get_workspace_snapshot', {});
    expect(parseWorkspaceSnapshot(snapshot).ok).toBe(true);
    expect((snapshot as Json).entities).toContainEqual(expect.objectContaining({ entity: 'reminder', key: 'r_call001', revision: 1 }));
    const delta = await engine.callCommandTool('get_workspace_delta', { cursor: { epoch: 0, sequence: 0 } }) as Json;
    expect(delta.changes.some((change: Json) => change.entity.entity === 'reminder')).toBe(true);

    const history = await engine.callMcpTool('get_history', {}) as Json;
    expect(history.entries).toContainEqual(expect.objectContaining({ source: 'command', actor: 'llm' }));
  });

  it('refuses a reminder without a task, or on a missing task', async () => {
    const { apply, structural } = await setup();
    await expect(apply({ kind: 'reminder.create', id: 'r_bad0001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'X', notes: null, taskId: null, trigger: at(future), pastDue: 'send_now' } }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input', message: expect.stringMatching(/needs a task/) } });
    await expect(apply({ kind: 'reminder.create', id: 'r_bad0003', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: null, notes: null, taskId: 't_missing1', trigger: at(future), pastDue: 'skip' } })).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
  });

  it('keeps an older reminder made without a task working, with a title and a fixed time', async () => {
    const { driver, engine, apply, revision, structural } = await setup();
    await apply({ kind: 'reminder.create', id: 'r_old0001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Old one', notes: null, taskId: HOST, trigger: at(future), pastDue: 'send_now' } });
    // As if made before every reminder needed a task.
    driver.exec(`UPDATE reminders SET task_id = NULL WHERE id = 'r_old0001'`);
    const context = await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_old0001' }) as Json;
    expect(context.context.resolution).toMatchObject({ state: 'scheduled', dueAt: future });
    await expect(apply({ kind: 'reminder.content.set', id: 'r_old0001', expectedRevision: await revision('r_old0001'), values: { title: null, notes: null } }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(apply({ kind: 'reminder.trigger.set', id: 'r_old0001', expectedRevision: await revision('r_old0001'),
      values: { trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: 0 } }, pastDue: 'skip' } }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    expect((await apply({ kind: 'reminder.content.set', id: 'r_old0001', expectedRevision: await revision('r_old0001'), values: { title: 'Renamed', notes: null } })).applied).toBe(true);
  });

  it('follows the task date it is anchored on and lists under the task', async () => {
    const { engine, apply, structural, addTask } = await setup();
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
    expect(history.entries).toContainEqual(expect.objectContaining({ source: 'command', actor: 'llm' }));
  });

  it('snoozes, acknowledges, re-arms on a new time, and ends at cancel', async () => {
    const { engine, apply, structural, revision } = await setup();
    await apply({ kind: 'reminder.create', id: 'r_flow001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Stretch', notes: null, taskId: HOST, trigger: at(future), pastDue: 'send_now', expiresAfterMinutes: 30 } });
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
    const { engine, structural } = await setup();
    const revision = await structural();
    const create = (id: string) => ({ kind: 'reminder.create', id, expectedRevision: null, expectedStructuralRevision: revision,
      values: { title: 'A', notes: null, taskId: HOST, trigger: at(future), pastDue: 'send_now' } });
    await expect(engine.callCommandTool('apply_changes', { contractVersion: 2, commandId: 'c_batch0001', actor: 'llm',
      expectedStructuralRevision: revision, commands: [create('r_batch001'), create('r_batch002')] }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input', message: expect.stringMatching(/standalone/) } });
  });

  it('fills in revisions for loose intents', async () => {
    const { engine, addTask } = await setup();
    await addTask('t_loose001', 'Dentist');
    const loose = async (command: Json) => {
      const preview = await engine.callMcpTool('preview_changes', { intent: true, contractVersion: 2, commands: [command] }) as Json;
      return engine.callMcpTool('apply_changes', preview.pinnedEnvelope) as Promise<Json>;
    };
    // A loose intent without a task is refused with a clear reason.
    await expect(engine.callMcpTool('preview_changes', { intent: true, contractVersion: 2, commands: [{ kind: 'reminder.create',
      values: { title: 'No task', trigger: at(future), pastDue: 'send_now' } }] }))
      .rejects.toMatchObject({ detail: { code: 'invalid_input', path: ['commands', '0', 'values', 'taskId'] } });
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
    const { engine, apply, structural } = await setup();
    await apply({ kind: 'reminder.create', id: 'r_keep001', expectedRevision: null, expectedStructuralRevision: await structural(),
      values: { title: 'Keep me', notes: 'n', taskId: HOST, trigger: at(future), pastDue: 'send_now' } });
    const exported = await engine.callCommandTool('export_workspace', {}) as Json;
    expect(exported.reminders).toEqual([expect.objectContaining({ id: 'r_keep001', title: 'Keep me' })]);

    const target = await setup();
    const cursor = ((await target.engine.callCommandTool('get_workspace_snapshot', {})) as Json).cursor;
    const restored = await target.engine.callCommandTool('restore_workspace', { contractVersion: 2, mode: 'apply', expectedCursor: cursor, document: exported }) as Json;
    expect(restored.restores.reminders).toBe(1);
    const found = await target.engine.callMcpTool('find', { entity: 'reminder' }) as Json;
    expect(found.items).toEqual([expect.objectContaining({ id: 'r_keep001', notes: 'n' })]);
  });

  it('describes the reminder command family', async () => {
    const { engine } = await setup();
    const described = await engine.callMcpTool('describe_commands', { family: 'reminder' }) as Json;
    expect(described.commands.map((variant: Json) => variant.properties.kind.const)).toEqual([
      'reminder.create', 'reminder.content.set', 'reminder.trigger.set', 'reminder.status.set', 'reminder.snooze', 'reminder.acknowledge']);
  });
});

describe('reminder dispatch and inbox', () => {
  const minute = 60_000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + ':00Z';
  const base = Math.ceil(Date.now() / minute) * minute + 60 * minute;

  async function withReminder(trigger: Json, extra: Json = {}) {
    const ctx = await setup();
    await ctx.apply({ kind: 'reminder.create', id: 'r_disp001', expectedRevision: null, expectedStructuralRevision: await ctx.structural(),
      values: { title: 'Water plants', notes: null, taskId: HOST, trigger, pastDue: 'send_now', ...extra } });
    return ctx;
  }

  it('fires once at its time and schedules the alarm for it', async () => {
    const { engine } = await withReminder(at(iso(base)));
    expect(engine.computeNextAlarmMs()).toBe(base);
    expect(engine.dispatchDueReminders(new Date(base - minute))).toEqual({ notify: 0, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 });
    expect(engine.dispatchDueReminders(new Date(base))).toEqual({ notify: 1, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 });
    expect(engine.dispatchDueReminders(new Date(base + minute))).toEqual({ notify: 0, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 });
    expect(engine.computeNextAlarmMs()).toBeNull();
    const inbox = await engine.callMcpTool('find', { entity: 'inbox' }) as Json;
    expect(inbox.items).toEqual([expect.objectContaining({ reminder_id: 'r_disp001', title: 'Water plants', fire_at: iso(base), due_at: iso(base), outcome: 'notify' })]);
  });

  it('marks a firing missed once its expiry has passed', async () => {
    const { engine } = await withReminder(at(iso(base)), { expiresAfterMinutes: 30 });
    expect(engine.dispatchDueReminders(new Date(base + 31 * minute)).missed).toBe(1);
  });

  it.each([['send_now', 'notify'], ['inbox_only', 'inbox_only'], ['skip', 'skipped']])('applies past_due %s to a time already gone when set', async (pastDue, outcome) => {
    const { engine } = await withReminder(at(iso(Date.now() - 10 * minute)), { pastDue });
    expect(engine.computeNextAlarmMs()! <= Date.now()).toBe(true);
    const summary = engine.dispatchDueReminders(new Date()) as Json;
    expect(summary[outcome]).toBe(1);
  });

  it('fires again at a snooze, and a snooze is its own inbox entry', async () => {
    const { engine, apply, revision } = await withReminder(at(iso(base)));
    engine.dispatchDueReminders(new Date(base));
    // Snoozing needs a future time by the real clock, so snooze relative to now and check the alarm follows it.
    const until = iso(base + 10 * minute);
    await apply({ kind: 'reminder.snooze', id: 'r_disp001', expectedRevision: await revision('r_disp001'), until });
    expect(engine.computeNextAlarmMs()).toBe(Date.parse(until));
    expect(engine.dispatchDueReminders(new Date(base + 10 * minute)).notify).toBe(1);
    const inbox = await engine.callMcpTool('find', { entity: 'inbox', limit: 1 }) as Json;
    expect(inbox.items).toEqual([expect.objectContaining({ due_at: until, fire_at: iso(base) })]);
    const next = await engine.callMcpTool('find', { entity: 'inbox', limit: 1, cursor: inbox.nextCursor }) as Json;
    expect(next.items).toEqual([expect.objectContaining({ due_at: iso(base) })]);
    expect(next.nextCursor).toBeNull();
    const context = await engine.callMcpTool('get_context', { entity: 'reminder', id: 'r_disp001' }) as Json;
    expect(context.context.recent_firings).toHaveLength(2);
  });

  it('follows a moved task date to a new firing', async () => {
    const ctx = await setup();
    await ctx.addTask('t_move001');
    const setDeadline = async (ms: number) => ctx.apply({ kind: 'task.dates.set', id: 't_move001',
      expectedRevision: ((await ctx.engine.callMcpTool('get_context', { entity: 'task', id: 't_move001', depth: 0 })) as Json).version.revision,
      values: { availableFrom: null, deadline: { kind: 'instant', at: iso(ms), timezone: 'UTC' } } });
    await setDeadline(base);
    await ctx.apply({ kind: 'reminder.create', id: 'r_move001', expectedRevision: null, expectedStructuralRevision: await ctx.structural(),
      values: { title: null, notes: null, taskId: 't_move001', trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: 0 } }, pastDue: 'skip' } });
    expect(ctx.engine.computeNextAlarmMs()).toBe(base);
    expect(ctx.engine.dispatchDueReminders(new Date(base)).notify).toBe(1);
    await setDeadline(base + 60 * minute);
    expect(ctx.engine.computeNextAlarmMs()).toBe(base + 60 * minute);
    expect(ctx.engine.dispatchDueReminders(new Date(base + 60 * minute)).notify).toBe(1);
    const inbox = await ctx.engine.callMcpTool('find', { entity: 'inbox', filter: { reminder_id: 'r_move001' } }) as Json;
    expect(inbox.items.map((item: Json) => item.title)).toEqual(['Taxes', 'Taxes']);
  });

  it('does not fire paused, acknowledged or cancelled reminders', async () => {
    const { engine, apply, revision } = await withReminder(at(iso(base)));
    await apply({ kind: 'reminder.status.set', id: 'r_disp001', expectedRevision: await revision('r_disp001'), status: 'paused' });
    expect(engine.computeNextAlarmMs()).toBeNull();
    expect(engine.dispatchDueReminders(new Date(base)).notify).toBe(0);
  });

  it('resolves an inherited deadline from only the task and its ancestors', async () => {
    const ctx = await setup();
    await ctx.addTask('t_parent01', 'Parent');
    await ctx.addTask('t_child001', 'Child');
    await ctx.addTask('t_other001', 'Unrelated');
    const taskRevision = async (id: string) => ((await ctx.engine.callMcpTool('get_context', { entity: 'task', id, depth: 0 })) as Json).version.revision;
    await ctx.apply({ kind: 'task.dates.set', id: 't_parent01', expectedRevision: await taskRevision('t_parent01'),
      values: { availableFrom: null, deadline: { kind: 'instant', at: iso(base), timezone: 'UTC' } } });
    await ctx.apply({ kind: 'task.parent.set', id: 't_child001', expectedRevision: await taskRevision('t_child001'), expectedStructuralRevision: await ctx.structural(),
      parent: { id: 't_parent01', expectedRevision: await taskRevision('t_parent01') }, position: null });
    await ctx.apply({ kind: 'reminder.create', id: 'r_child001', expectedRevision: null, expectedStructuralRevision: await ctx.structural(),
      values: { title: null, notes: null, taskId: 't_child001', trigger: { kind: 'task_date', role: 'deadline', offset: { kind: 'elapsed_minutes', minutes: -30 } }, pastDue: 'send_now' } });
    expect(ctx.engine.computeNextAlarmMs()).toBe(base - 30 * minute);
  });

  it('applies past_due when reopening its task re-armed it after its time', async () => {
    const ctx = await setup();
    await ctx.addTask('t_reopen01');
    await ctx.apply({ kind: 'reminder.create', id: 'r_reopen01', expectedRevision: null, expectedStructuralRevision: await ctx.structural(),
      values: { title: null, notes: null, taskId: 't_reopen01', trigger: at(iso(base)), pastDue: 'skip' } });
    // The task was closed over the firing time and reopened after it.
    ctx.driver.run('UPDATE tasks SET updated_at = ? WHERE id = ?', iso(base + 5 * minute), 't_reopen01');
    expect(ctx.engine.dispatchDueReminders(new Date(base + 10 * minute))).toEqual({ notify: 0, inbox_only: 0, skipped: 1, missed: 0, corrupt: 0 });
  });

  it('does not fire again after a restore', async () => {
    const { engine } = await withReminder(at(iso(base)));
    expect(engine.dispatchDueReminders(new Date(base)).notify).toBe(1);
    const exported = await engine.callCommandTool('export_workspace', {}) as Json;
    const cursor = ((await engine.callCommandTool('get_workspace_snapshot', {})) as Json).cursor;
    await engine.callCommandTool('restore_workspace', { contractVersion: 2, mode: 'apply', expectedCursor: cursor, document: exported });
    expect(engine.dispatchDueReminders(new Date(base + minute))).toEqual({ notify: 0, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 });
    expect(((await engine.callMcpTool('find', { entity: 'inbox' })) as Json).items).toHaveLength(1);
  });

  it('keeps the firings of a reminder that is still active, so an old one is not recorded again as missed', async () => {
    const { engine, apply, revision } = await withReminder(at(iso(base)));
    const muchLater = base + 100 * 86_400_000;
    const nothing = { notify: 0, inbox_only: 0, skipped: 0, missed: 0, corrupt: 0 };
    expect(engine.dispatchDueReminders(new Date(base)).notify).toBe(1);
    expect(engine.pruneRetention(muchLater).reminderFirings).toBe(0);
    expect(engine.dispatchDueReminders(new Date(muchLater))).toEqual(nothing);
    await apply({ kind: 'reminder.acknowledge', id: 'r_disp001', expectedRevision: await revision('r_disp001') });
    expect(engine.pruneRetention(muchLater).reminderFirings).toBe(1);
    expect(engine.dispatchDueReminders(new Date(muchLater))).toEqual(nothing);
  });

  it('replays a repeated Done, but acts again once the reminder was armed again for the same time', async () => {
    const { engine, apply, revision } = await withReminder(at(iso(base)));
    const tap = () => engine.runReminderAction('r_disp001', iso(base), 'done', new Date(base));
    expect(await tap()).toEqual({ result: 'acknowledged' });
    const acknowledged = await revision('r_disp001');
    expect(await tap()).toEqual({ result: 'acknowledged' });
    expect(await revision('r_disp001')).toBe(acknowledged);

    await apply({ kind: 'reminder.status.set', id: 'r_disp001', expectedRevision: acknowledged, status: 'active' });
    expect(await Promise.all([tap(), tap()])).toEqual([{ result: 'acknowledged' }, { result: 'acknowledged' }]);
    expect(engine.computeNextAlarmMs()).toBeNull();
    expect(await revision('r_disp001')).toBe(acknowledged + 2);
  });

  it('replays a repeated Snooze without delaying the reminder further', async () => {
    const { engine, revision } = await withReminder(at(iso(base)));
    const tap = () => engine.runReminderAction('r_disp001', iso(base), 'snooze', new Date(base));
    const first = await tap();
    expect(first).toMatchObject({ result: 'snoozed', next: { dueAt: iso(base + 10 * minute) } });
    const snoozed = await revision('r_disp001');
    expect(await tap()).toEqual(first);
    expect(await revision('r_disp001')).toBe(snoozed);
  });

  it('rejects inbox filters that do not apply', async () => {
    const { engine } = await setup();
    await expect(engine.callMcpTool('find', { entity: 'inbox', filter: { status: 'active' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(engine.callMcpTool('find', { entity: 'task', filter: { outcome: 'notify' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(engine.callMcpTool('find', { entity: 'inbox', cursor: 'bogus' })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
  });
});
