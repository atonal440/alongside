import { describe, expect, it } from 'vitest';
import type { ChangesResult } from '@shared/wire/commands';
import { parseChangesResult } from '@shared/wire/commands';
import { affectedMismatch } from '@shared/wire/affected';
import { handleMcpRequest } from '../src/mcp';
import type { WorkspaceEngine } from '../src/workspace/WorkspaceEngine';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

const apply = (engine: WorkspaceEngine, args: unknown) => engine.callCommandTool('apply_changes', args) as Promise<any>;
let n = 0;
const cid = () => `c_tag${String(++n).padStart(5, '0')}`;
/** Send loose intent the way an MCP client does: preview it, then apply what came back. */
async function change(engine: WorkspaceEngine, ...commands: object[]): Promise<ChangesResult> {
  const preview = await engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commandId: cid(), commands }) as any;
  const result = await apply(engine, preview.pinnedEnvelope);
  expect(parseChangesResult(result).ok).toBe(true);
  return result;
}
const strict = (engine: WorkspaceEngine, ...commands: object[]) => apply(engine, { contractVersion: 2, commandId: cid(), actor: 'user', commands });
const verb = (engine: WorkspaceEngine, name: string, args: object) => engine.callMcpTool(name, args as Record<string, unknown>) as Promise<any>;
const find = (engine: WorkspaceEngine, args: object) => verb(engine, 'find', args);
const tagNamed = async (engine: WorkspaceEngine, title: string) => (await engine.listTags()).find(tag => tag.title === title)!;
const structural = async (engine: WorkspaceEngine) => (await engine.getEntitySnapshot({ entity: 'task', id: 't_probe' } as never)).structuralRevision;

async function using(run: (ws: TestWorkspace) => Promise<void>) {
  const ws = createTestWorkspace();
  try { await run(ws); } finally { ws.close(); }
}

describe('task priority, estimate and tags', () => {
  it('sets each one and leaves the rest of the task alone', () => using(async ({ engine }) => {
    const task = await verb(engine, 'add_task', { title: 'Order seeds', notes: 'Heirloom' });
    expect(task).toMatchObject({ priority: 'none', estimate_minutes: null, tag_ids: '[]' });
    const { refs } = await change(engine,
      { kind: 'tag.create', clientRef: 'garden', values: { title: 'garden' } },
      { kind: 'task.priority.set', id: task.id, priority: 'high' },
      { kind: 'task.estimate.set', id: task.id, estimateMinutes: 25 },
      { kind: 'task.tags.set', id: task.id, tagIds: ['@garden'] });
    expect(await engine.getTask(task.id)).toMatchObject({ title: 'Order seeds', notes: 'Heirloom', priority: 'high', estimate_minutes: 25, tag_ids: JSON.stringify([refs.garden]) });
    await change(engine, { kind: 'task.estimate.set', id: task.id, estimateMinutes: null });
    await change(engine, { kind: 'task.tags.set', id: task.id, tagIds: [] });
    expect(await engine.getTask(task.id)).toMatchObject({ priority: 'high', estimate_minutes: null, tag_ids: '[]' });
  }));

  it('stores tags sorted, whatever order they are sent in', () => using(async ({ engine }) => {
    const task = await verb(engine, 'add_task', { title: 'T' });
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'a', values: { title: 'a' } }, { kind: 'tag.create', clientRef: 'b', values: { title: 'b' } });
    const ids = [refs.a!, refs.b!].sort();
    const revision = (await engine.getEntitySnapshot({ entity: 'task', id: task.id } as never)).version!.revision;
    await strict(engine, { kind: 'task.tags.set', id: task.id, expectedRevision: revision, tagIds: [...ids].reverse() });
    expect((await engine.getTask(task.id))!.tag_ids).toBe(JSON.stringify(ids));
  }));

  it('refuses unknown tags, repeated tags, bad priorities and bad estimates', () => using(async ({ engine }) => {
    const task = await verb(engine, 'add_task', { title: 'T' });
    const at = { id: task.id, expectedRevision: 1 };
    await expect(strict(engine, { kind: 'task.tags.set', ...at, tagIds: ['g_nothere'] })).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'tagIds'] } });
    await expect(strict(engine, { kind: 'task.tags.set', ...at, tagIds: ['g_same01', 'g_same01'] })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(strict(engine, { kind: 'task.priority.set', ...at, priority: 'critical' })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    for (const estimateMinutes of [0, 1.5, 60_001]) await expect(strict(engine, { kind: 'task.estimate.set', ...at, estimateMinutes })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    expect((await engine.getEntitySnapshot({ entity: 'task', id: task.id } as never)).version!.revision).toBe(1);
  }));
});

describe('tags', () => {
  it('creates, renames and reorders, and keeps names unique without regard to case', () => using(async ({ engine }) => {
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'phone', values: { title: 'Phone' } });
    await expect(change(engine, { kind: 'tag.create', values: { title: ' phone ' } })).rejects.toMatchObject({ detail: { code: 'title_taken', currentEntity: { entity: 'tag', id: refs.phone, row: { title: 'Phone' } } } });
    // Its own name in another case is not a clash.
    await change(engine, { kind: 'tag.content.set', id: refs.phone, values: { title: 'PHONE', position: 2 } });
    await change(engine, { kind: 'tag.create', values: { title: 'errands' } });
    await expect(change(engine, { kind: 'tag.content.set', id: refs.phone, values: { title: 'Errands' } })).rejects.toMatchObject({ detail: { code: 'title_taken' } });
    expect((await engine.listTags()).map(tag => [tag.title, tag.position])).toEqual([['PHONE', 2], ['errands', null]]);
  }));

  it('sees names taken earlier in the same batch, and names given up in it', () => using(async ({ engine }) => {
    await expect(change(engine, { kind: 'tag.create', values: { title: 'home' } }, { kind: 'tag.create', values: { title: 'Home' } })).rejects.toMatchObject({ detail: { code: 'title_taken', path: ['commands', '1', 'values', 'title'] } });
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'old', values: { title: 'home' } });
    await change(engine, { kind: 'tag.content.set', id: refs.old, values: { title: 'house' } }, { kind: 'tag.create', values: { title: 'home' } });
    expect((await engine.listTags()).map(tag => tag.title)).toEqual(['home', 'house']);
  }));

  it('refuses names that could not be typed after an @', () => using(async ({ engine }) => {
    for (const title of ['', '  ', '@home', '#home', 'two\nlines', 'x'.repeat(51)]) {
      await expect(change(engine, { kind: 'tag.create', values: { title } }), JSON.stringify(title)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    }
  }));

  it('deletes a tag and takes it off every task and routine without touching anything else', () => using(async ({ engine, sql }) => {
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'gone', values: { title: 'gone' } }, { kind: 'tag.create', clientRef: 'kept', values: { title: 'kept' } });
    const both = await verb(engine, 'add_task', { title: 'Both', tags: ['gone', 'kept'] });
    const done = await verb(engine, 'add_task', { title: 'Done', tags: ['gone'] });
    await verb(engine, 'complete_task', { task_id: done.id });
    const other = await verb(engine, 'add_task', { title: 'Other', tags: ['kept'] });
    const duty = await change(engine, { kind: 'duty.create', clientRef: 'd', values: { title: 'Weekly', schedule: { rrule: 'FREQ=WEEKLY', dtstart: '2099-01-01T09:00:00Z', timezone: 'UTC' }, tagIds: [refs.gone] } });
    sql.exec("UPDATE tasks SET updated_at='2026-01-01T00:00:00Z'");
    const result = await change(engine, { kind: 'tag.delete', id: refs.gone });
    expect(result.changes.map(entry => entry.entity).sort()).toEqual(['duty', 'tag', 'task', 'task']);
    expect(await engine.getTask(both.id)).toMatchObject({ tag_ids: JSON.stringify([refs.kept]), updated_at: '2026-01-01T00:00:00Z' });
    expect(await engine.getTask(done.id)).toMatchObject({ tag_ids: '[]', status: 'done', updated_at: '2026-01-01T00:00:00Z' });
    expect((await engine.getTask(other.id))!.tag_ids).toBe(JSON.stringify([refs.kept]));
    expect((await engine.listDuties()).find(row => row.id === duty.refs.d)!.tag_ids).toBe('[]');
    // The feed carries the tombstone, and every revision the result promised is the stored one.
    expect((await engine.getWorkspaceSnapshot()).entities.find(entity => entity.entity === 'tag' && entity.key === refs.gone)).toMatchObject({ row: null, revision: 2 });
    for (const entry of result.changes) expect((await engine.getEntitySnapshot({ entity: entry.entity, id: entry.id } as never)).version!.revision).toBe((entry.after as { revision: number }).revision);
  }));

  it('refuses to delete a tag unless the sender lists exactly what carries it', () => using(async ({ engine }) => {
    const task = await verb(engine, 'add_task', { title: 'T', tags: ['gone'] });
    const tag = await tagNamed(engine, 'gone');
    const revision = (await engine.getEntitySnapshot({ entity: 'task', id: task.id } as never)).version!.revision;
    const send = async (affected?: object[]) => strict(engine, { kind: 'tag.delete', id: tag.id, expectedRevision: 1, expectedStructuralRevision: await structural(engine), ...(affected ? { affected } : {}) });
    const listed = { entity: 'task', id: task.id, expectedRevision: revision };
    for (const affected of [undefined, [], [{ ...listed, expectedRevision: revision + 1 }], [listed, { entity: 'task', id: 't_other1', expectedRevision: 1 }]]) {
      await expect(send(affected)).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'affected'] } });
    }
    expect((await send([listed])).applied).toBe(true);
  }));

  it('leaves the finish time of a done task alone when it is annotated later', () => using(async ({ engine, sql }) => {
    const task = await verb(engine, 'add_task', { title: 'T' });
    await verb(engine, 'complete_task', { task_id: task.id });
    sql.exec("UPDATE tasks SET updated_at='2026-01-01T00:00:00Z'");
    await verb(engine, 'update_task', { task_id: task.id, priority: 'high', estimate_minutes: 5, tags: ['late'] });
    expect(await engine.getTask(task.id)).toMatchObject({ priority: 'high', estimate_minutes: 5, updated_at: '2026-01-01T00:00:00Z' });
  }));

  it('treats two encodings of an accent as one name', () => using(async ({ engine }) => {
    await verb(engine, 'add_task', { title: 'one', tags: ['cafe\u0301'] });
    await verb(engine, 'add_task', { title: 'two', tags: ['caf\u00e9'] });
    expect((await engine.listTags()).map(tag => tag.title)).toEqual(['caf\u00e9']);
  }));

  it('refuses a delete whose receipt would not fit, before writing anything', () => using(async ({ engine }) => {
    for (let i = 0; i < 45; i++) await verb(engine, 'add_task', { title: `T${i}`, notes: 'x'.repeat(10_000), tags: ['big'] });
    const { id } = await tagNamed(engine, 'big');
    await expect(change(engine, { kind: 'tag.delete', id })).rejects.toMatchObject({ detail: { code: 'capacity_exceeded' } });
    expect(await engine.listTags()).toHaveLength(1);
  }));

  it('is refused inside a batch', () => using(async ({ engine }) => {
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'x', values: { title: 'x' } });
    await expect(change(engine, { kind: 'tag.delete', id: refs.x }, { kind: 'tag.create', values: { title: 'y' } })).rejects.toMatchObject({ detail: { message: expect.stringContaining('standalone') } });
  }));
});

describe('routines carry priority, estimate and tags', () => {
  const schedule = { rrule: 'FREQ=DAILY', dtstart: '2026-01-01T09:00:00Z', timezone: 'UTC' };
  it('copies them to each task, and an edit that leaves them out keeps them', () => using(async ({ engine, sql }) => {
    const { refs } = await change(engine, { kind: 'tag.create', clientRef: 'home', values: { title: 'home' } });
    const made = await change(engine, { kind: 'duty.create', clientRef: 'd', values: { title: 'Water plants', schedule, priority: 'low', estimateMinutes: 10, tagIds: [refs.home] } });
    const id = made.refs.d!;
    // What an app that predates these fields sends.
    await strict(engine, { kind: 'duty.content.set', id, expectedRevision: 1, values: { title: 'Water the plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next' } });
    const carried = { priority: 'low', estimate_minutes: 10, tag_ids: JSON.stringify([refs.home]) };
    expect((await engine.listDuties())[0]).toMatchObject({ title: 'Water the plants', ...carried });
    await engine.materializeDueDuties();
    expect(sql.prepare('SELECT title,priority,estimate_minutes,tag_ids FROM tasks').get()).toEqual({ title: 'Water the plants', ...carried });
    const { version } = await engine.getEntitySnapshot({ entity: 'duty', id } as never);
    await strict(engine, { kind: 'duty.content.set', id, expectedRevision: version!.revision, values: { title: 'Water the plants', notes: null, kickoffNote: null, taskType: 'action', project: null, catchUp: 'next', priority: 'none', estimateMinutes: null, tagIds: [] } });
    expect((await engine.listDuties())[0]).toMatchObject({ priority: 'none', estimate_minutes: null, tag_ids: '[]' });
  }));

  it('refuses a tag that does not exist', () => using(async ({ engine }) => {
    await expect(change(engine, { kind: 'duty.create', values: { title: 'X', schedule, tagIds: ['g_nothere'] } })).rejects.toMatchObject({ detail: { path: ['commands', '0', 'values', 'tagIds'] } });
  }));
});

describe('a tag id whose tag is gone', () => {
  it('does not block other edits of the routine or task that holds it', () => using(async ({ engine, sql }) => {
    const { refs } = await change(engine, { kind: 'duty.create', clientRef: 'd', values: { title: 'Weekly', schedule: { rrule: 'FREQ=WEEKLY', dtstart: '2099-01-01T09:00:00Z', timezone: 'UTC' } } });
    const task = await verb(engine, 'add_task', { title: 'T' });
    sql.exec(`UPDATE duties SET tag_ids='["g_gone01"]'; UPDATE tasks SET tag_ids='["g_gone01"]'`);
    await change(engine, { kind: 'duty.content.set', id: refs.d, values: { title: 'New' } });
    expect((await engine.listDuties())[0]).toMatchObject({ title: 'New', tag_ids: '["g_gone01"]' });
    const { refs: made } = await change(engine, { kind: 'tag.create', clientRef: 'n', values: { title: 'n' } });
    await change(engine, { kind: 'task.tags.set', id: task.id, tagIds: ['g_gone01', made.n] });
    expect(JSON.parse((await engine.getTask(task.id))!.tag_ids)).toHaveLength(2);
  }));
});

describe('MCP verbs and reads', () => {
  it('takes tag names, creates the new ones once, and replays a retry', () => using(async ({ engine }) => {
    const args = { commandId: cid(), title: 'Call the bank', priority: 'urgent', estimate_minutes: 15, tags: ['Phone', '@errands', 'phone'] };
    const task = await verb(engine, 'add_task', args);
    expect(await verb(engine, 'add_task', args)).toEqual(task);
    const tags = await engine.listTags();
    expect(tags.map(tag => tag.title)).toEqual(['errands', 'Phone']);
    expect(task).toMatchObject({ priority: 'urgent', estimate_minutes: 15, tag_ids: JSON.stringify(tags.map(tag => tag.id).sort()) });
    const again = await verb(engine, 'add_task', { title: 'Another', tags: ['PHONE', tags[0]!.id] });
    expect(again.tag_ids).toBe(task.tag_ids);
    expect(await engine.listTags()).toHaveLength(2);
    await expect(verb(engine, 'add_task', { title: 'X', tags: ['g_nothere'] })).rejects.toMatchObject({ detail: { path: ['tags', '0'] } });
    await expect(verb(engine, 'add_task', { title: 'X', tags: 'phone' })).rejects.toMatchObject({ detail: { path: ['tags'] } });
  }));

  it('updates only what is named, creating a tag on the way', () => using(async ({ engine }) => {
    const task = await verb(engine, 'add_task', { title: 'T', priority: 'low', estimate_minutes: 5, tags: ['a'] });
    const updated = await verb(engine, 'update_task', { task_id: task.id, tags: ['a', 'new'], title: 'T2' });
    expect(updated).toMatchObject({ title: 'T2', priority: 'low', estimate_minutes: 5 });
    expect(JSON.parse(updated.tag_ids)).toHaveLength(2);
    // Tags first: the revision guard must not count the tag it creates as a write to the task.
    expect(JSON.parse((await verb(engine, 'update_task', { task_id: task.id, tags: ['other'] })).tag_ids)).toHaveLength(1);
    expect(await verb(engine, 'update_task', { task_id: task.id, tags: [], priority: 'none', estimate_minutes: null })).toMatchObject({ tag_ids: '[]', priority: 'none', estimate_minutes: null });
  }));

  it('filters and sorts tasks, and names the tags it returns', () => using(async ({ engine }) => {
    await verb(engine, 'add_task', { title: 'one', priority: 'low', estimate_minutes: 10, tags: ['home'] });
    await verb(engine, 'add_task', { title: 'two', priority: 'urgent', estimate_minutes: 60, tags: ['home', 'phone'] });
    await verb(engine, 'add_task', { title: 'three' });
    const titles = async (args: object) => (await find(engine, { entity: 'task', ...args })).items.map((task: { title: string }) => task.title);
    expect(await titles({ sort: 'priority' })).toEqual(['two', 'one', 'three']);
    expect(await titles({ sort: 'priority', order: 'asc', limit: 1 })).toEqual(['three']);
    expect(await titles({ filter: { tags: ['@Phone'] } })).toEqual(['two']);
    expect((await titles({ filter: { tags: ['phone', 'home'] } })).sort()).toEqual(['one', 'two']);
    expect(await titles({ filter: { priority: ['none'] } })).toEqual(['three']);
    expect(await titles({ filter: { max_estimate_minutes: 30 } })).toEqual(['one']);
    await expect(find(engine, { entity: 'task', filter: { tags: ['nope'] } })).rejects.toMatchObject({ detail: { path: ['filter', 'tags'] } });
    await expect(find(engine, { entity: 'project', filter: { tags: ['home'] } })).rejects.toMatchObject({ detail: { path: ['filter', 'tags'] } });
    const phone = await tagNamed(engine, 'phone');
    const page = await find(engine, { entity: 'task', filter: { tags: ['phone'] } });
    expect(page.tags[phone.id]).toBe('phone');
    expect((await find(engine, { entity: 'task', filter: { priority: ['none'] } })).tags).toBeUndefined();
    expect((await find(engine, { entity: 'tag' })).items.map((tag: { title: string; open_tasks: number }) => [tag.title, tag.open_tasks])).toEqual([['home', 2], ['phone', 1]]);
    const first = await find(engine, { entity: 'tag', limit: 1 });
    expect((await find(engine, { entity: 'tag', limit: 1, cursor: first.nextCursor })).items[0].title).toBe('phone');
    // The cursor names the last tag, not its place in the list.
    await change(engine, { kind: 'tag.delete', id: (await tagNamed(engine, 'home')).id });
    expect((await find(engine, { entity: 'tag', limit: 1, cursor: first.nextCursor })).items[0].title).toBe('phone');
    const context = await verb(engine, 'get_context', { entity: 'tag', id: phone.id });
    expect(context.context.open_tasks.map((task: { title: string }) => task.title)).toEqual(['two']);
  }));

  it('pages through names in any script', () => using(async ({ engine }) => {
    await verb(engine, 'add_task', { title: 'one', tags: ['買い物', '電話'] });
    const first = await find(engine, { entity: 'tag', limit: 1 });
    const second = await find(engine, { entity: 'tag', limit: 1, cursor: first.nextCursor });
    expect([first.items[0].title, second.items[0].title].sort()).toEqual(['買い物', '電話'].sort());
    expect(second.nextCursor).toBeNull();
  }));

  it('shows tags as a list over MCP', () => using(async ({ engine }) => {
    await verb(engine, 'add_task', { title: 'one', tags: ['home'] });
    const request = new Request('https://test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find', arguments: { entity: 'task' } } }) });
    const { result } = await (await handleMcpRequest(request, engine)).json() as any;
    expect(result.structuredContent.items[0].tag_ids).toEqual([(await tagNamed(engine, 'home')).id]);
  }));
});

describe('affectedMismatch', () => {
  const row = { entity: 'task' as const, id: 't_one01', revision: 3 };
  const listed = { entity: 'task', id: 't_one01', expectedRevision: 3 } as never;
  it('agrees only on the same rows at the same revisions', () => {
    expect(affectedMismatch(undefined, [])).toBeNull();
    expect(affectedMismatch([listed], [row])).toBeNull();
    expect(affectedMismatch(undefined, [row])).toEqual({ entity: 'task', id: 't_one01' });
    expect(affectedMismatch([listed], [{ ...row, revision: 4 }])).toEqual({ entity: 'task', id: 't_one01' });
    expect(affectedMismatch([listed], [])).toEqual({ entity: 'task', id: 't_one01' });
  });
});
