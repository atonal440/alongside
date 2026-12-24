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
  await apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'project.create', id, expectedRevision: null, expectedStructuralRevision: await structural(engine), values: { title } }] });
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
      expect(((await callReadTool('describe_commands', { family: 'duty' }, engine)) as any).commands.map((variant: any) => variant.properties.kind.const)).toEqual(['duty.create', 'duty.content.set', 'duty.status.set', 'duty.next.set', 'duty.occurrence.start']);
    } finally { ws.close(); }
  });

  describe('skipping and starting early', () => {
    const future = { rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', dtstart: '2090-01-02T15:00:00Z', timezone: 'America/Chicago' };
    const next = async (engine: WorkspaceEngine, id: string, notBefore: string) => apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'duty.next.set', id, expectedRevision: await revision(engine, id), notBefore }] });
    const start = async (engine: WorkspaceEngine, id: string, occurrenceAt: string, taskId: string) => apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'duty.occurrence.start', id, expectedRevision: await revision(engine, id), occurrenceAt, taskId }] });
    const refused = { detail: { code: 'invalid_transition' } };
    const position = (sql: any, id: string) => sql.prepare('SELECT status,last_spawned_at AS cursor,next_occurrence_at AS next FROM duties WHERE id=?').get(id);

    it('skips one, skips until a date, and takes a skip back', async () => {
      const ws = createTestWorkspace();
      const { sql, engine } = ws;
      try {
        await create(engine, 'd_skip1', { schedule: future });
        expect(position(sql, 'd_skip1')).toEqual({ status: 'active', cursor: null, next: '2090-01-02T15:00:00Z' });
        await next(engine, 'd_skip1', '2090-01-02T15:01:00Z');
        expect(position(sql, 'd_skip1')).toEqual({ status: 'active', cursor: '2090-01-02T15:00:00Z', next: '2090-01-05T15:00:00Z' });
        await next(engine, 'd_skip1', '2090-03-20T00:00:00Z');
        // The clocks have changed by then, and 9 in the morning is an hour earlier in UTC.
        expect(position(sql, 'd_skip1')).toEqual({ status: 'active', cursor: '2090-03-16T14:00:00Z', next: '2090-03-20T14:00:00Z' });
        await next(engine, 'd_skip1', '2090-01-02T15:00:00Z');
        expect(position(sql, 'd_skip1')).toEqual({ status: 'active', cursor: null, next: '2090-01-02T15:00:00Z' });
        await expect(next(engine, 'd_skip1', '2090-01-01T00:00:00Z')).rejects.toMatchObject(refused);
        expect(sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
        // What was skipped is not made later: the run starts from the new next occurrence.
        await next(engine, 'd_skip1', '2090-01-09T00:00:00Z');
        await engine.materializeDueDuties('2090-01-08T00:00:00Z' as never);
        expect(sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
        await engine.materializeDueDuties('2090-01-09T16:00:00Z' as never);
        expect(sql.prepare('SELECT occurrence_at FROM tasks').all()).toEqual([{ occurrence_at: '2090-01-09T15:00:00Z' }]);
      } finally { ws.close(); }
    });

    it('skips on a paused duty, but not on an ended one, past the last occurrence, or back to a passed or finished one', async () => {
      const ws = createTestWorkspace();
      const { sql, engine } = ws;
      try {
        await create(engine, 'd_skip2', { catchUp: 'all', schedule: { rrule: 'FREQ=DAILY;COUNT=3', dtstart: '2090-01-02T09:00:00Z', timezone: null } });
        await status(engine, 'd_skip2', 'paused');
        await next(engine, 'd_skip2', '2090-01-03T00:00:00Z');
        expect(position(sql, 'd_skip2')).toEqual({ status: 'paused', cursor: '2090-01-02T09:00:00Z', next: '2090-01-03T09:00:00Z' });
        await expect(next(engine, 'd_skip2', '2090-01-04T09:01:00Z')).rejects.toMatchObject(refused);
        await expect(start(engine, 'd_skip2', '2090-01-03T09:00:00Z', 't_early1')).rejects.toMatchObject(refused);
        await status(engine, 'd_skip2', 'active');
        await start(engine, 'd_skip2', '2090-01-03T09:00:00Z', 't_early1');
        await expect(next(engine, 'd_skip2', '2090-01-03T09:00:00Z')).rejects.toMatchObject(refused);
        await status(engine, 'd_skip2', 'ended');
        await expect(next(engine, 'd_skip2', '2090-01-02T09:00:00Z')).rejects.toMatchObject(refused);
        await create(engine, 'd_skip3');
        await engine.materializeDueDuties('2026-01-05T20:00:00Z' as never);
        await expect(next(engine, 'd_skip3', '2026-01-02T09:00:00Z')).rejects.toMatchObject(refused);
      } finally { ws.close(); }
    });

    it('does not go back to before a task that was started early', async () => {
      const ws = createTestWorkspace();
      const { sql, engine } = ws;
      try {
        await create(engine, 'd_goback', { schedule: { rrule: 'FREQ=DAILY', dtstart: '2090-01-02T12:00:00Z', timezone: null } });
        await next(engine, 'd_goback', '2090-01-03T12:00:00Z');
        await start(engine, 'd_goback', '2090-01-03T12:00:00Z', 't_early1');
        await expect(next(engine, 'd_goback', '2090-01-02T12:00:00Z')).rejects.toMatchObject(refused);
        await next(engine, 'd_goback', '2090-01-06T12:00:00Z');
        await next(engine, 'd_goback', '2090-01-04T12:00:00Z');
        expect(position(sql, 'd_goback')).toEqual({ status: 'active', cursor: '2090-01-03T12:00:00Z', next: '2090-01-04T12:00:00Z' });
      } finally { ws.close(); }
    });

    it('makes the next task early with its own date, carries the last note, and ends after the last one', async () => {
      const ws = createTestWorkspace();
      const { sql, engine } = ws;
      try {
        await create(engine, 'd_early', { kickoffNote: 'Bring the list', schedule: { rrule: 'FREQ=DAILY;COUNT=2', dtstart: '2090-01-02T12:00:00Z', timezone: null } });
        const first = await start(engine, 'd_early', '2090-01-02T12:00:00Z', 't_early1');
        expect(first.changes.map((change: any) => [change.entity, change.id, change.after.revision])).toEqual([['duty', 'd_early', 2], ['task', 't_early1', 1]]);
        expect(sql.prepare("SELECT title,kickoff_note,due_date,due_all_day,duty_id,occurrence_at FROM tasks WHERE id='t_early1'").get())
          .toEqual({ title: 'Water plants', kickoff_note: 'Bring the list', due_date: '2090-01-02T12:00:00Z', due_all_day: 1, duty_id: 'd_early', occurrence_at: '2090-01-02T12:00:00Z' });
        expect(position(sql, 'd_early')).toEqual({ status: 'active', cursor: '2090-01-02T12:00:00Z', next: '2090-01-03T12:00:00Z' });
        // Its day comes, and it is not made twice.
        await engine.materializeDueDuties('2090-01-02T13:00:00Z' as never);
        expect(sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
        await expect(start(engine, 'd_early', '2090-01-02T12:00:00Z', 't_early2')).rejects.toMatchObject(refused);
        await expect(start(engine, 'd_early', '2090-01-03T12:00:00Z', 't_early1')).rejects.toMatchObject(refused);
        sql.prepare("UPDATE tasks SET status='done', session_log='Left off at the fern' WHERE id='t_early1'").run();
        await start(engine, 'd_early', '2090-01-03T12:00:00Z', 't_early2');
        expect(sql.prepare("SELECT kickoff_note FROM tasks WHERE id='t_early2'").get()).toEqual({ kickoff_note: 'Left off at the fern' });
        expect(position(sql, 'd_early')).toEqual({ status: 'ended', cursor: '2090-01-03T12:00:00Z', next: null });
      } finally { ws.close(); }
    });

    it('does not start one for an archived project, and fills in loose intent', async () => {
      const ws = createTestWorkspace();
      const { sql, engine } = ws;
      try {
        await createProject(engine, 'p_shed1', 'Shed');
        await create(engine, 'd_loose', { project: { id: 'p_shed1', expectedRevision: 1 }, schedule: future });
        const loose = await preview(engine, { intent: true, contractVersion: 2, commands: [{ kind: 'duty.occurrence.start', id: 'd_loose' }] });
        const applied = await apply(engine, loose.pinnedEnvelope);
        expect(applied.changes[1].after.row).toMatchObject({ project_id: 'p_shed1', due_date: '2090-01-02T15:00:00Z', due_all_day: false });
        const skip = await preview(engine, { intent: true, contractVersion: 2, commands: [{ kind: 'duty.next.set', id: 'd_loose', notBefore: '2090-01-06T00:00:00Z' }] });
        await apply(engine, skip.pinnedEnvelope);
        expect(position(sql, 'd_loose').next).toBe('2090-01-09T15:00:00Z');
        await apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands: [{ kind: 'project.archive', id: 'p_shed1', expectedRevision: 1 }] });
        await expect(start(engine, 'd_loose', '2090-01-09T15:00:00Z', 't_early3')).rejects.toMatchObject(refused);
        expect(sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
      } finally { ws.close(); }
    });
  });
});
