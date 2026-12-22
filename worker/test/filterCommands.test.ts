import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import cases from '@shared/task-query-cases.json';
import { callReadTool } from '../src/reads';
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
const save = async (title: string, query: Json = {}, extra: Json = {}): Promise<string> =>
  (await run({ kind: 'filter.set', values: { title, query: { version: 1, ...query }, ...extra } })).changes[0].id;
const createTask = async (title: string, values: Json = {}): Promise<string> =>
  (await run({ kind: 'task.create', values: { title, ...values } })).changes[0].id;
const read = (args: Json) => callReadTool('find', args, ws.engine) as Promise<Json>;
const titles = async (args: Json) => ((await read({ entity: 'task', ...args })).items as Json[]).map(item => item.title);
const setZone = () => run({ kind: 'planning.set', values: { timezone: 'America/Chicago', workingHours: [], bufferMinutes: 0 } });

describe('filter commands', () => {
  it('creates, changes in part, and deletes a filter, and says so in history', async () => {
    const id = await save('Calls', { text: 'call' });
    expect(id).toMatch(/^f_/);
    await run({ kind: 'filter.set', id, values: { title: 'Phone calls', position: 2 } });
    expect((await read({ entity: 'filter' })).items).toMatchObject([{ id, title: 'Phone calls', position: 2, query: { version: 1, text: 'call' } }]);
    await run({ kind: 'filter.set', id, values: { query: { version: 1, show: ['ready'] } } });
    expect(await callReadTool('get_context', { entity: 'filter', id }, ws.engine)).toMatchObject({ version: { revision: 3 }, context: { query: { version: 1, show: ['ready'] }, problem: null } });
    const gone = await run({ kind: 'filter.delete', id });
    expect(gone.changes).toMatchObject([{ entity: 'filter', id, after: { deleted: true, revision: 4 } }]);
    expect((await read({ entity: 'filter' })).items).toEqual([]);
    const history = await callReadTool('get_history', {}, ws.engine) as Json;
    expect(history.entries[0].changes[0]).toMatchObject({ entity: 'filter', id });
  });

  it('replays the same command, and refuses a stale revision, a used identity and a missing filter', async () => {
    const send = (commandId: string, id: string, expectedRevision: number | null, title = 'Mine') => ws.engine.callCommandTool('apply_changes', { contractVersion: 2, commandId, actor: 'user',
      commands: [{ kind: 'filter.set', id, expectedRevision, values: { title, position: null, query: { version: 1 } } }] }) as Promise<Json>;
    const first = await send('c_filter01', 'f_mine001', null);
    expect(await send('c_filter01', 'f_mine001', null)).toEqual(first);
    await expect(send('c_filter02', 'f_mine001', null)).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'id'] } });
    await expect(send('c_filter03', 'f_mine001', 4)).rejects.toMatchObject({ detail: { code: 'revision_conflict', currentEntity: { row: { title: 'Mine' } } } });
    await expect(send('c_filter04', 'f_nobody1', 1)).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    await run({ kind: 'filter.delete', id: 'f_mine001' });
    await expect(send('c_filter05', 'f_mine001', null)).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
  });

  it('refuses a question it does not understand, and a batch', async () => {
    await expect(save('Odd', { colour: 'red' })).rejects.toMatchObject({ detail: { code: 'invalid_input', path: ['commands', '0', 'values', 'query', 'colour'] } });
    await expect(save('Odd', { version: 2 })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(save('  ')).rejects.toMatchObject({ detail: { path: ['commands', '0', 'values', 'title'] } });
    await expect(run({ kind: 'filter.set', values: { title: 'A', query: { version: 1 } } }, { kind: 'task.create', values: { title: 'B' } })).rejects.toThrow('standalone');
  });

  it('syncs to the apps and survives an export and restore', async () => {
    const id = await save('Calls', { text: 'call' });
    const snapshot = await ws.engine.callCommandTool('get_workspace_snapshot', {}) as Json;
    expect(snapshot.entities.find((entity: Json) => entity.entity === 'filter')).toMatchObject({ key: id, revision: 1, row: { title: 'Calls', query_json: '{"version":1,"text":"call"}' } });
    const document = await ws.engine.callCommandTool('export_workspace', {}) as Json;
    await run({ kind: 'filter.delete', id });
    const { cursor } = await ws.engine.callCommandTool('get_workspace_snapshot', {}) as Json;
    await ws.engine.callCommandTool('restore_workspace', { contractVersion: 2, mode: 'apply', expectedCursor: cursor, document });
    expect((await read({ entity: 'filter' })).items).toMatchObject([{ id, title: 'Calls' }]);
  });
});

describe('finding tasks by a filter', () => {
  it('names the tags on what it finds and in the question itself', async () => {
    const { refs } = await run({ kind: 'tag.create', clientRef: 'home', values: { title: 'home', position: null } }) as Json;
    const tag = refs.home as string;
    await run({ kind: 'task.tags.set', id: await createTask('Sweep'), tagIds: [tag] });
    const id = await save('Home', { tags: { any: [tag] } });
    const names = { tags: { [tag]: 'home' } };
    expect(await read({ entity: 'task', filter_id: id })).toMatchObject({ items: [{ title: 'Sweep' }], ...names });
    expect(await read({ entity: 'task', query: { version: 1, text: 'sweep' } })).toMatchObject(names);
    expect(await read({ entity: 'filter' })).toMatchObject(names);
    expect(await callReadTool('get_context', { entity: 'filter', id }, ws.engine)).toMatchObject(names);
  });

  it('answers a saved filter and the same question unsaved alike, in pages', async () => {
    for (const title of ['call Ana', 'Call Bo', 'call Cy', 'write to Di']) await createTask(title);
    const id = await save('Calls', { text: 'CALL', sort: 'title' });
    expect(await titles({ filter_id: id })).toEqual(['call Ana', 'Call Bo', 'call Cy']);
    expect(await titles({ query: { version: 1, text: 'CALL', sort: 'title' } })).toEqual(['call Ana', 'Call Bo', 'call Cy']);
    const first = await read({ entity: 'task', filter_id: id, limit: 2 });
    const rest = await read({ entity: 'task', filter_id: id, limit: 2, cursor: first.nextCursor });
    expect([...first.items, ...rest.items].map((item: Json) => item.title)).toEqual(['call Ana', 'Call Bo', 'call Cy']);
    expect(rest.nextCursor).toBeNull();
    await expect(titles({ query: { version: 1 }, cursor: first.nextCursor })).rejects.toThrow('cursor');
  });

  it('pages past a title no byte string can hold', async () => {
    for (const title of ['a', 'b – “draft” 🌱', 'c']) await createTask(title);
    const query = { version: 1, sort: 'title' };
    const first = await read({ entity: 'task', query, limit: 2 });
    expect(await titles({ query, limit: 2, cursor: first.nextCursor })).toEqual(['c']);
  });

  it('asks for a time zone only when the question depends on the day', async () => {
    await createTask('Undated');
    expect(await titles({ query: { version: 1, when: ['none'] } })).toEqual(['Undated']);
    const id = await save('This week', { when: ['week'] });
    await expect(titles({ filter_id: id })).rejects.toThrow('time zone');
    await setZone();
    expect(await titles({ filter_id: id })).toEqual([]);
  });

  it('says what a filter names that was deleted', async () => {
    const project = (await run({ kind: 'project.create', values: { title: 'Trip' } })).changes[0].id;
    await createTask('Pack', { project });
    const id = await save('Trip things', { projects: { ids: [project], includeSubprojects: true } });
    const others = await save('The rest', { projects: { ids: [project], includeSubprojects: true, exclude: true } });
    expect(await titles({ filter_id: id })).toEqual(['Pack']);
    await run({ kind: 'project.delete', id: project });
    expect(await read({ entity: 'task', filter_id: id })).toMatchObject({ items: [], missing: { projects: [project], tags: [] } });
    expect(await read({ entity: 'task', filter_id: others })).toMatchObject({ items: [], problem: expect.stringContaining('deleted') });
  });

  it('refuses other search arguments beside a question, and an unknown filter', async () => {
    await expect(titles({ query: { version: 1 }, sort: 'due' })).rejects.toThrow('sort does not go with');
    await expect(titles({ query: { version: 1 }, filter_id: 'f_any0001' })).rejects.toThrow('not both');
    await expect(titles({ filter_id: 'f_any0001' })).rejects.toThrow('no saved filter');
    await expect(read({ entity: 'project', query: { version: 1 } })).rejects.toThrow('entity to "task"');
  });

  it('lists a filter from a newer app without guessing what it asks', async () => {
    ws.driver.run("INSERT INTO saved_filters(id,title,position,query_json,created_at,updated_at) VALUES('f_newer01','Later',NULL,'{\"version\":2}','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')");
    expect((await read({ entity: 'filter' })).items).toMatchObject([{ title: 'Later', query: null, problem: expect.stringContaining('newer version') }]);
    await expect(titles({ filter_id: 'f_newer01' })).rejects.toThrow('newer version');
  });
});

it('stores every query in the shared cases', async () => {
  for (const [index, { query }] of cases.cases.entries()) await save(`Case ${index}`, query as Json);
  expect((await read({ entity: 'filter', limit: 200 })).items).toHaveLength(cases.cases.length);
});
