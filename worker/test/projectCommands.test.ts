import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callReadTool } from '../src/reads';
import { computeNextAlarmMs, materializeDueDutiesSync } from '../src/workspace/dutyScheduler';
import { createTestWorkspace } from './helpers/testWorkspace';

type Json = Record<string, any>;
let ws: ReturnType<typeof createTestWorkspace>;
beforeEach(() => { ws = createTestWorkspace(); });
afterEach(() => ws.close());

/** Loose intent, previewed and applied, as an assistant sends it. */
async function run(...commands: Json[]): Promise<Json> {
  const { pinnedEnvelope } = await ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands }) as Json;
  return ws.engine.callCommandTool('apply_changes', pinnedEnvelope) as Promise<Json>;
}
const createProject = async (title: string, parent: string | null = null, position: number | null = null): Promise<string> =>
  (await run({ kind: 'project.create', values: { title, parent, position } })).changes[0].id;
const createTask = async (title: string, values: Json = {}): Promise<string> =>
  (await run({ kind: 'task.create', values: { title, ...values } })).changes[0].id;
const project = async (id: string) => (await ws.engine.getProject(id))!;
const read = (args: Json) => callReadTool('find', args, ws.engine) as Promise<Json>;
const found = async (entity: string, filter: Json, extra: Json = {}) => ((await read({ entity, filter, ...extra })).items as Json[]).map(item => item.title).sort();

describe('subprojects', () => {
  it('creates, moves and reorders a project without touching what is under it', async () => {
    const home = await createProject('Home');
    const garden = await createProject('Garden', home, 2);
    const beds = await createProject('Beds', garden);
    expect(await project(garden)).toMatchObject({ parent_id: home, position: 2 });
    const moved = await run({ kind: 'project.parent.set', id: garden, parent: null, position: 1 });
    expect(moved.changes).toHaveLength(1);
    expect(await project(garden)).toMatchObject({ parent_id: null, position: 1 });
    expect(await project(beds)).toMatchObject({ parent_id: garden });
  });

  it('refuses loops, missing parents and a sixth level', async () => {
    const chain = [await createProject('1')];
    for (const title of ['2', '3', '4', '5']) chain.push(await createProject(title, chain.at(-1)!));
    await expect(createProject('6', chain[4])).rejects.toThrow('Projects nest at most 5 levels deep.');
    await expect(run({ kind: 'project.parent.set', id: chain[0], parent: chain[0] })).rejects.toThrow('A project cannot be its own parent.');
    await expect(run({ kind: 'project.parent.set', id: chain[0], parent: chain[3] })).rejects.toThrow('its own ancestor');
    await expect(createProject('Lost', 'p_missing')).rejects.toThrow('does not exist');
    // A tree is as deep as its deepest branch.
    const top = await createProject('Top');
    await expect(run({ kind: 'project.parent.set', id: chain[0], parent: top })).rejects.toThrow('5 levels');
    await run({ kind: 'project.parent.set', id: chain[1], parent: top });
  });

  it('refuses a parent that changed since it was read', async () => {
    const parent = await createProject('Parent');
    const { structuralRevision } = await ws.engine.getEntitySnapshot({ entity: 'project', id: parent as never });
    await expect(ws.engine.callCommandTool('apply_changes', { contractVersion: 2, commandId: 'c_stale01', actor: 'user', commands: [{ kind: 'project.create', id: 'p_stale01',
      expectedRevision: null, expectedStructuralRevision: structuralRevision, values: { title: 'Child', parent: { id: parent, expectedRevision: 7 } } }] }))
      .rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'values', 'parent'] } });
  });

  it('builds a tree with steps in one batch', async () => {
    const { refs } = await run(
      { kind: 'project.create', clientRef: 'top', values: { title: 'Top' } },
      { kind: 'project.create', clientRef: 'sub', values: { title: 'Sub', parent: '@top' } },
      { kind: 'task.create', clientRef: 'task', values: { title: 'Task', project: '@sub' } },
      { kind: 'task.create', clientRef: 'step', values: { title: 'Step', parent: '@task', position: 1 } },
    );
    expect(await project(refs.sub)).toMatchObject({ parent_id: refs.top });
    expect(await ws.engine.getTask(refs.step)).toMatchObject({ parent_id: refs.task, project_id: refs.sub, position: 1 });
  });

  it('counts subprojects as the batch leaves them when it deletes a project', async () => {
    const top = await createProject('Top');
    const sub = await createProject('Sub', top);
    await expect(run({ kind: 'project.delete', id: top })).rejects.toThrow('This project has 1 subproject.');
    await expect(run({ kind: 'project.delete', id: sub }, { kind: 'project.create', values: { title: 'New', parent: top } }, { kind: 'project.delete', id: top })).rejects.toThrow('1 subproject');
    await run({ kind: 'project.parent.set', id: sub, parent: null }, { kind: 'project.delete', id: top });
    expect(await ws.engine.getProject(top)).toBeNull();
    expect(await project(sub)).toMatchObject({ parent_id: null });
  });

  it('fills in what a deletion detaches, leaving out tasks the batch moved away', async () => {
    const [from, to] = [await createProject('From'), await createProject('To')];
    const [stays, moves, goes] = [await createTask('Stays', { project: from }), await createTask('Moves', { project: from }), await createTask('Goes', { project: from })];
    await run({ kind: 'task.project.set', id: moves, project: to }, { kind: 'task.delete', id: goes }, { kind: 'project.delete', id: from });
    expect(await ws.engine.getTask(stays)).toMatchObject({ project_id: null });
    expect(await ws.engine.getTask(moves)).toMatchObject({ project_id: to });
    expect(await ws.engine.getTask(goes)).toBeNull();
  });
});

describe('archiving a project', () => {
  const NEXT = '2036-01-01T09:00:00Z';
  async function seed() {
    const home = await createProject('Home');
    const garden = await createProject('Garden', home);
    const work = await createProject('Work');
    const weeds = await createTask('Weeds', { project: garden });
    await createTask('Gloves', { parent: weeds });
    await createTask('Mail', { project: work });
    const water = (await run({ kind: 'duty.create', values: { title: 'Water', project: garden, schedule: { rrule: 'FREQ=DAILY', dtstart: NEXT, timezone: 'UTC' } } })).changes[0].id as string;
    return { home, garden, work, weeds, water };
  }
  const context = async (entity: string, id: string) => (await callReadTool('get_context', { entity, id }, ws.engine) as Json).context as Json;

  it('hides the whole tree until it is reopened, unless asked for', async () => {
    const { home, garden, weeds } = await seed();
    const done = await createTask('Dug', { project: garden });
    await run({ kind: 'task.complete', id: done });
    await run({ kind: 'project.archive', id: home });
    expect(await project(garden)).toMatchObject({ status: 'active' });

    expect(await found('task', {})).toEqual(['Mail']);
    expect(await found('task', {}, { preset: 'ready' })).toEqual(['Mail']);
    expect(await found('task', { text: 'weeds' })).toEqual([]);
    expect(await found('task', { statuses: ['done'] })).toEqual(['Dug']);
    for (const id of [home, garden]) expect(await found('task', { project_id: id })).toEqual(['Gloves', 'Weeds']);
    expect(await found('task', { project_id: garden }, { preset: 'ready' })).toEqual([]);
    expect(await found('task', { parent_id: weeds })).toEqual(['Gloves']);
    expect((await context('task', weeds)).readiness).toMatchObject({ ready: false, reasons: [{ code: 'project_archived', projectId: home }] });

    expect(await found('project', {})).toEqual(['Work']);
    expect(await found('project', { parent_id: home })).toEqual(['Garden']);
    expect(await found('project', { status: 'archived' })).toEqual(['Home']);
    expect(await context('project', garden)).toMatchObject({ archived_by: { id: home, title: 'Home' }, ready_tasks: [], task_counts: { pending: 2, done: 1 } });

    await run({ kind: 'project.reopen', id: home });
    expect(await found('task', {}, { preset: 'ready' })).toEqual(['Gloves', 'Mail', 'Weeds']);
    expect(await found('project', {})).toEqual(['Garden', 'Home', 'Work']);
  });

  it('leaves an archived subproject out of its open parent', async () => {
    const { home, garden } = await seed();
    await createTask('Roof', { project: home });
    await run({ kind: 'project.archive', id: garden });
    expect(await found('task', { project_id: home })).toEqual(['Roof']);
    expect(await context('project', home)).toMatchObject({ archived_by: null, task_counts: { pending: 1, done: 0 }, facts: { undated: 1 } });
  });

  it('stops its routines without changing them', async () => {
    const { home, garden, water } = await seed();
    const before = await ws.engine.getEntitySnapshot({ entity: 'duty', id: water as never });
    await run({ kind: 'project.archive', id: home });
    expect(materializeDueDutiesSync(ws.driver, '2036-01-03T10:00:00Z' as never)).toEqual({ duties: 0, instances: 0, failed: 0 });
    expect(computeNextAlarmMs(ws.driver)).toBeNull();
    const stopped = { status: 'active', next_occurrence_at: null, stopped_by_project: { id: home, title: 'Home' } };
    expect((await read({ entity: 'duty' })).items).toMatchObject([stopped]);
    expect((await context('project', garden)).duties).toMatchObject([stopped]);
    expect(await context('duty', water)).toMatchObject({ stopped_by_project: { id: home } });
    expect((await ws.engine.getEntitySnapshot({ entity: 'duty', id: water as never })).row).toEqual(before.row);

    await run({ kind: 'project.reopen', id: home });
    expect((await read({ entity: 'duty' })).items).toMatchObject([{ next_occurrence_at: NEXT, stopped_by_project: null }]);
    expect(computeNextAlarmMs(ws.driver)).toBe(Date.parse(NEXT));
    expect(materializeDueDutiesSync(ws.driver, '2036-01-03T10:00:00Z' as never)).toMatchObject({ instances: 1 });
  });

  it('refuses to put anything new in it, and lets what is there change', async () => {
    const { home, garden, work, weeds, water } = await seed();
    const mail = await createTask('More mail', { project: work });
    const post = (await run({ kind: 'duty.create', values: { title: 'Post', schedule: { rrule: 'FREQ=DAILY', dtstart: NEXT, timezone: 'UTC' } } })).changes[0].id;
    await run({ kind: 'project.archive', id: home });
    const under = 'under "Home", which is archived';
    await expect(createTask('New', { project: home })).rejects.toThrow('"Home" is archived. Reopen it first.');
    await expect(createTask('New', { project: garden })).rejects.toThrow(under);
    await expect(createTask('New step', { parent: weeds })).rejects.toThrow(under);
    await expect(run({ kind: 'task.project.set', id: mail, project: garden })).rejects.toThrow(under);
    await expect(createProject('New', garden)).rejects.toThrow(under);
    await expect(run({ kind: 'project.parent.set', id: work, parent: home })).rejects.toThrow('archived');
    await expect(run({ kind: 'duty.content.set', id: post, values: { project: garden } })).rejects.toThrow(under);
    await expect(run({ kind: 'duty.create', values: { title: 'New', project: garden, schedule: { rrule: 'FREQ=DAILY', dtstart: NEXT, timezone: 'UTC' } } })).rejects.toThrow(under);
    // The batch before this command decides, not only what is stored.
    await expect(run({ kind: 'project.archive', id: work }, { kind: 'task.create', values: { title: 'New', project: work } })).rejects.toThrow('"Work" is archived');
    await run({ kind: 'project.reopen', id: home }, { kind: 'task.create', values: { title: 'New', project: garden } }, { kind: 'project.archive', id: home });

    await run({ kind: 'duty.content.set', id: water, values: { title: 'Water well' } });
    await run({ kind: 'project.parent.set', id: garden, parent: home, position: 1 });
    await run({ kind: 'task.project.set', id: weeds, project: work });
    await run({ kind: 'project.parent.set', id: garden, parent: null });
    expect(await found('project', {})).toEqual(['Garden', 'Work']);
  });

  it('pauses the active routines of a hidden project it deletes', async () => {
    const { home, garden, water } = await seed();
    await run({ kind: 'project.archive', id: home });
    await run({ kind: 'project.delete', id: garden });
    expect((await ws.engine.getEntitySnapshot({ entity: 'duty', id: water as never })).row).toMatchObject({ project_id: null, status: 'paused', next_occurrence_at: NEXT });
    expect(await found('task', {})).toEqual(['Gloves', 'Mail', 'Weeds']);
  });
});

describe('project text', () => {
  it('renames without touching stored notes, and still accepts them from older callers', async () => {
    const id = await createProject('Old');
    expect(await project(id)).toMatchObject({ notes: null, kickoff_note: null });
    await run({ kind: 'project.content.set', id, values: { notes: 'Kept', kickoffNote: 'Also kept' } });
    await run({ kind: 'project.content.set', id, values: { title: 'New' } });
    expect(await project(id)).toMatchObject({ title: 'New', notes: 'Kept', kickoff_note: 'Also kept' });
  });
});

describe('steps in task.create', () => {
  it('puts a step in its parent\'s project and refuses a project of its own', async () => {
    const home = await createProject('Home');
    const task = await createTask('Task', { project: home });
    const step = await createTask('Step', { parent: task, position: 3 });
    expect(await ws.engine.getTask(step)).toMatchObject({ parent_id: task, project_id: home, position: 3 });
    await expect(createTask('Step', { parent: task, project: home })).rejects.toThrow('takes its project from its parent');
    await expect(createTask('Loose', { position: 3 })).rejects.toThrow('position orders the steps');
  });
});

describe('reading a project tree', () => {
  async function seed() {
    const home = await createProject('Home');
    const garden = await createProject('Garden', home);
    await createTask('Roof', { project: home });
    await createTask('Weeds', { project: garden });
    await createTask('Elsewhere');
    await run({ kind: 'duty.create', values: { title: 'Water', project: garden, schedule: { rrule: 'FREQ=DAILY', dtstart: '2036-01-01T09:00:00Z', timezone: 'UTC' } } });
    return { home, garden };
  }

  it('finds tasks and routines in subprojects unless asked not to', async () => {
    const { home, garden } = await seed();
    expect(await found('task', { project_id: home })).toEqual(['Roof', 'Weeds']);
    expect(await found('task', { project_id: home }, { preset: 'ready' })).toEqual(['Roof', 'Weeds']);
    expect(await found('task', { project_id: home, include_subprojects: false })).toEqual(['Roof']);
    expect(await found('task', { project_id: garden })).toEqual(['Weeds']);
    expect(await found('duty', { project_id: home })).toEqual(['Water']);
    expect(await found('duty', { project_id: home, include_subprojects: false })).toEqual([]);
    await expect(read({ entity: 'task', filter: { include_subprojects: true } })).rejects.toThrow('goes with project_id');
  });

  it('filters projects by parent', async () => {
    const { home } = await seed();
    expect(await found('project', { parent_id: home })).toEqual(['Garden']);
    expect(await found('project', { parent_id: null })).toEqual(['Home']);
    expect(await found('project', {})).toEqual(['Garden', 'Home']);
    await expect(read({ entity: 'project', filter: { parent_id: 3 } })).rejects.toThrow('parent_id must be a project id');
  });

  it('gives a project its path, subprojects, facts and routines', async () => {
    const { home, garden } = await seed();
    const { context } = await callReadTool('get_context', { entity: 'project', id: home }, ws.engine) as Json;
    expect(context).toMatchObject({
      path: [{ id: home, title: 'Home' }],
      subprojects: [{ id: garden }],
      task_counts: { pending: 2, done: 0 },
      facts: { overdue: 0, undated: 2, next_date: null, last_activity: expect.any(String) },
      duties: [{ title: 'Water' }],
    });
    expect(context.ready_tasks).toHaveLength(2);
    const nested = await callReadTool('get_context', { entity: 'project', id: garden }, ws.engine) as Json;
    expect(nested.context.path).toEqual([{ id: home, title: 'Home' }, { id: garden, title: 'Garden' }]);
  });
});

describe('moving a task with its steps', () => {
  async function seed() {
    const [from, to] = [await createProject('From'), await createProject('To')];
    const task = await createTask('Task', { project: from });
    const step = await createTask('Step', { parent: task });
    const deep = await createTask('Deep', { parent: step });
    await run({ kind: 'task.complete', id: deep });
    return { from, to, task, step, deep };
  }
  const row = async (id: string) => (await ws.engine.getTask(id))!;

  it('carries every level along and leaves the steps\' updated_at alone', async () => {
    const { from, to, task, step, deep } = await seed();
    ws.sql.prepare("UPDATE tasks SET updated_at='2026-01-01T00:00:00Z' WHERE id IN (?,?)").run(step, deep);
    const moved = await run({ kind: 'task.project.set', id: task, project: to });
    expect(moved.changes.map((change: Json) => change.id)).toEqual([task, step, deep]);
    for (const id of [task, step, deep]) expect(await row(id)).toMatchObject({ project_id: to });
    for (const id of [step, deep]) expect(await row(id)).toMatchObject({ updated_at: '2026-01-01T00:00:00Z' });
    expect((await row(deep)).status).toBe('done');
    await ws.engine.callMcpTool('update_task', { task_id: task, project_id: from });
    for (const id of [task, step, deep]) expect(await row(id)).toMatchObject({ project_id: from });
    await expect(run({ kind: 'task.project.set', id: step, project: to })).rejects.toThrow("A subtask stays in its parent's project.");
  });

  it('refuses a list that does not match the steps, and a sender that has no list', async () => {
    const { to, task, step, deep } = await seed();
    const { pinnedEnvelope } = await ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands: [{ kind: 'task.project.set', id: task, project: to }] }) as Json;
    const [command] = pinnedEnvelope.commands;
    const send = (affected: unknown, commandId: string) => ws.engine.callCommandTool('apply_changes', { ...pinnedEnvelope, commandId, commands: [{ ...command, affected }] });
    const { affected: _affected, ...withoutList } = command;
    await expect(ws.engine.callCommandTool('apply_changes', { ...pinnedEnvelope, commands: [withoutList] })).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
    for (const [i, bad] of [[], [command.affected[0]], [command.affected[0], { ...command.affected[1], expectedRevision: 9 }], [...command.affected, { entity: 'task', id: 't_other1', expectedRevision: 1 }]].entries()) {
      await expect(send(bad, `c_wrong0${i}`)).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'affected'] } });
    }
    expect(command.affected.map((item: Json) => item.id)).toEqual([step, deep]);
    await send(command.affected, 'c_right01');
    expect(await row(deep)).toMatchObject({ project_id: to });
    // The same command again answers from its receipt.
    await send(command.affected, 'c_right01');
  });

  it('follows the steps as a batch leaves them', async () => {
    const { from, to, task, step, deep } = await seed();
    const loose = await createTask('Loose', { project: from });
    const { refs } = await run(
      { kind: 'task.parent.set', id: step, parent: null },
      { kind: 'task.parent.set', id: loose, parent: task },
      { kind: 'task.create', clientRef: 'made', values: { title: 'Made', parent: task } },
      { kind: 'task.project.set', id: task, project: to },
      { kind: 'task.content.set', id: loose, values: { title: 'Renamed' } },
    );
    expect(await row(loose)).toMatchObject({ project_id: to, parent_id: task, title: 'Renamed' });
    expect(await row(refs.made)).toMatchObject({ project_id: to, parent_id: task });
    for (const id of [step, deep]) expect(await row(id)).toMatchObject({ project_id: from });
    // Deleting the project a task and its steps just left does not list them.
    await run({ kind: 'task.project.set', id: step, project: to }, { kind: 'project.delete', id: from });
    for (const id of [step, deep]) expect(await row(id)).toMatchObject({ project_id: to });
  });
});
