import { describe, expect, it } from 'vitest';
import { callReadTool } from '../src/reads';
import type { WorkspaceEngine } from '../src/workspace/WorkspaceEngine';
import { createTestWorkspace } from './helpers/testWorkspace';

const apply = (engine: WorkspaceEngine, args: unknown) => engine.callCommandTool('apply_changes', args) as Promise<any>;
const preview = (engine: WorkspaceEngine, args: unknown) => engine.callCommandTool('preview_changes', args) as Promise<any>;
let n = 0;
const cid = () => `c_duty${String(++n).padStart(4, '0')}`;
const structural = async (engine: WorkspaceEngine) => (await engine.getEntitySnapshot({ entity: 'task', id: 't_probe' } as never)).structuralRevision;
const schedule = { rrule: 'FREQ=DAILY', dtstart: '2026-01-01T09:00:00Z', timezone: 'America/Chicago' };
const values = (over: object = {}) => ({ title: 'Water plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next', schedule, ...over });
async function create(engine: WorkspaceEngine, id: string, over: object = {}) {
  return apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'duty.create', id, expectedRevision: null, expectedStructuralRevision: await structural(engine), values: values(over) }] });
}
async function createProject(engine: WorkspaceEngine, id: string, title: string) {
  await apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'project.create', id, expectedRevision: null, expectedStructuralRevision: await structural(engine), values: { title, notes: null, kickoffNote: null } }] });
  return { id };
}
const revision = async (engine: WorkspaceEngine, id: string) => (await engine.getEntitySnapshot({ entity: 'duty', id } as never)).version!.revision;
const status = (engine: WorkspaceEngine, id: string, to: string, expected?: number) => revision(engine, id).then(current => apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user',
  commands: [{ kind: 'duty.status.set', id, expectedRevision: expected ?? current, status: to }] }));

describe('duty commands', () => {
  it('creates a duty whose next occurrence is the first at or after its start, and replays idempotently', async () => {
    const ws = createTestWorkspace();
    const { sql, engine } = ws;
    try {
      const commandId = cid();
      const envelope = { contractVersion: 2, commandId, actor: 'user', commands: [{ kind: 'duty.create', id: 'd_water', clientRef: 'water', expectedRevision: null, expectedStructuralRevision: await structural(engine), values: values({ schedule: { ...schedule, rrule: 'FREQ=WEEKLY;BYDAY=MO' } }) }] };
      const result = await apply(engine, envelope);
      expect(result.changes[0]).toMatchObject({ entity: 'duty', id: 'd_water', before: null, after: { revision: 1, row: { status: 'active', last_spawned_at: null, next_occurrence_at: '2026-01-05T09:00:00Z', catch_up: 'next', timezone: 'America/Chicago' } } });
      expect(result.refs).toEqual({ water: 'd_water' });
      expect(sql.prepare("SELECT status,rrule FROM duties WHERE id='d_water'").get()).toEqual({ status: 'active', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
      expect(await apply(engine, envelope)).toEqual(result);
      expect(sql.prepare('SELECT COUNT(*) AS n FROM duties').get()).toEqual({ n: 1 });
      await expect(create(engine, 'd_water')).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    } finally { ws.close(); }
  });

  it('rejects schedules that cannot produce an occurrence or are not supported', async () => {
    const ws = createTestWorkspace();
    const { sql, engine } = ws;
    try {
      await expect(create(engine, 'd_none', { schedule: { ...schedule, rrule: 'FREQ=DAILY;UNTIL=20251231T000000Z' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      await expect(create(engine, 'd_bad01', { schedule: { ...schedule, rrule: 'FREQ=SECONDLY' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      await expect(create(engine, 'd_bad02', { schedule: { ...schedule, timezone: 'Mars/Olympus' } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      expect(sql.prepare('SELECT COUNT(*) AS n FROM duties').get()).toEqual({ n: 0 });
    } finally { ws.close(); }
  });

  it('links a duty to a project at the revision the caller saw', async () => {
    const ws = createTestWorkspace();
    const { sql, engine } = ws;
    try {
      const project = await createProject(engine, 'p_home1', 'Home');
      await create(engine, 'd_home1', { project: { id: project.id, expectedRevision: 1 } });
      expect(sql.prepare("SELECT project_id FROM duties WHERE id='d_home1'").get()).toEqual({ project_id: project.id });
      await expect(create(engine, 'd_home2', { project: { id: project.id, expectedRevision: 9 } })).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    } finally { ws.close(); }
  });

  it('pauses, resumes and ends, and refuses to leave the ended state', async () => {
    const ws = createTestWorkspace();
    const { engine } = ws;
    try {
      await create(engine, 'd_cycle');
      expect((await status(engine, 'd_cycle', 'paused')).changes[0].after.row.status).toBe('paused');
      await expect(status(engine, 'd_cycle', 'paused')).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
      expect((await status(engine, 'd_cycle', 'active')).changes[0].after.row.status).toBe('active');
      const ended = await status(engine, 'd_cycle', 'ended');
      expect(ended.changes[0].after.row).toMatchObject({ status: 'ended', next_occurrence_at: null });
      await expect(status(engine, 'd_cycle', 'active')).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
      await expect(status(engine, 'd_cycle', 'paused', 1)).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    } finally { ws.close(); }
  });

  it('edits the template for future occurrences without touching the schedule or generated tasks', async () => {
    const ws = createTestWorkspace();
    const { sql, engine } = ws;
    try {
      await create(engine, 'd_tmpl1');
      await engine.materializeDueDuties('2026-01-01T20:00:00Z' as never);
      const generated = sql.prepare("SELECT id,title FROM tasks WHERE duty_id='d_tmpl1'").get() as { id: string; title: string };
      expect(generated.title).toBe('Water plants');
      const content = { title: 'Water the ferns', notes: 'Mist them', kickoffNote: null, taskType: 'plan', project: null, catchUp: 'all' };
      const result = await apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'duty.content.set', id: 'd_tmpl1', expectedRevision: await revision(engine, 'd_tmpl1'), values: content }] });
      expect(result.changes[0].after.row).toMatchObject({ title: 'Water the ferns', task_type: 'plan', catch_up: 'all', rrule: 'FREQ=DAILY', dtstart: '2026-01-01T09:00:00Z' });
      expect(sql.prepare('SELECT title FROM tasks WHERE id=?').get(generated.id)).toEqual({ title: 'Water plants' });
      await engine.materializeDueDuties('2026-01-02T20:00:00Z' as never);
      expect(sql.prepare("SELECT title,task_type FROM tasks WHERE duty_id='d_tmpl1' ORDER BY occurrence_at DESC").get()).toEqual({ title: 'Water the ferns', task_type: 'plan' });
    } finally { ws.close(); }
  });

  it('pins loose intent, defaults the zone to the workspace, and keeps duties out of batches', async () => {
    const ws = createTestWorkspace();
    const { engine } = ws;
    try {
      await apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'planning.set', expectedRevision: null, values: { timezone: 'America/Chicago', workingHours: [], bufferMinutes: 0 } }] });
      const planned = await preview(engine, { intent: true, contractVersion: 2, commands: [{ kind: 'duty.create', clientRef: 'q', values: { title: 'Check the queue', schedule: { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', dtstart: '2026-10-06T14:00:00Z' } } }] });
      const row = planned.diff?.changes?.[0]?.after?.row ?? planned.changes?.[0]?.after?.row;
      expect(row).toMatchObject({ title: 'Check the queue', timezone: 'America/Chicago', catch_up: 'next', task_type: 'action', status: 'active' });
      const applied = await apply(engine, planned.pinnedEnvelope);
      const id = applied.refs.q as string;
      const loose = await preview(engine, { intent: true, contractVersion: 2, commands: [{ kind: 'duty.status.set', id, status: 'paused' }] });
      expect((await apply(engine, loose.pinnedEnvelope)).changes[0].after.row.status).toBe('paused');
      await expect(preview(engine, { intent: true, contractVersion: 2, commands: [{ kind: 'duty.create', values: { title: 'a', schedule: schedule } }, { kind: 'task.create', clientRef: 't', values: { title: 'b' } }] }))
        .rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    } finally { ws.close(); }
  });

  it('records duty commands in command_audit and the sync feed without writing action_log', async () => {
    const ws = createTestWorkspace();
    const { sql, engine } = ws;
    try {
      const commandId = cid();
      await apply(engine, { contractVersion: 2, commandId, actor: 'llm', commands: [{ kind: 'duty.create', id: 'd_logged', expectedRevision: null, expectedStructuralRevision: await structural(engine), values: values() }] });
      expect(sql.prepare('SELECT command_id,actor FROM command_audit WHERE command_id=?').get(commandId)).toEqual({ command_id: commandId, actor: 'llm' });
      expect(sql.prepare('SELECT COUNT(*) AS n FROM action_log').get()).toEqual({ n: 0 });
      expect(sql.prepare("SELECT COUNT(*) AS n FROM sync_feed WHERE entity='duty' AND entity_key='d_logged'").get()).toEqual({ n: 1 });
    } finally { ws.close(); }
  });

  it('finds duties and reads one with its project and recent instances', async () => {
    const ws = createTestWorkspace();
    const { engine } = ws;
    try {
      const project = await createProject(engine, 'p_read1', 'Home');
      await create(engine, 'd_read01', { project: { id: project.id, expectedRevision: 1 } });
      await create(engine, 'd_read02', { title: 'Old habit' });
      await status(engine, 'd_read02', 'ended');
      const found = await callReadTool('find', { entity: 'duty' }, engine) as any;
      expect(found.items.map((duty: any) => duty.id)).toEqual(['d_read01']);
      const all = await callReadTool('find', { entity: 'duty', filter: { status: 'ended' } }, engine) as any;
      expect(all.items.map((duty: any) => duty.id)).toEqual(['d_read02']);
      const byProject = await callReadTool('find', { entity: 'duty', filter: { project_id: project.id } }, engine) as any;
      expect(byProject.items.map((duty: any) => duty.id)).toEqual(['d_read01']);
      await expect(callReadTool('find', { entity: 'duty', filter: { text: 'x' } }, engine)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      const context = await callReadTool('get_context', { entity: 'duty', id: 'd_read01' }, engine) as any;
      expect(context.row.id).toBe('d_read01');
      expect(context.context.project.id).toBe(project.id);
      // The find above lazily materialized the due occurrence, so the instance exists by now.
      expect(context.context.recent_instances.length).toBeGreaterThan(0);
      expect(context.context.recent_instances.every((task: any) => task.duty_id === 'd_read01')).toBe(true);
      expect(((await callReadTool('describe_commands', { family: 'duty' }, engine)) as any).commands.map((variant: any) => variant.properties.kind.const)).toEqual(['duty.create', 'duty.content.set', 'duty.status.set']);
    } finally { ws.close(); }
  });
});
