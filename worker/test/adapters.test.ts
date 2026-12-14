import { describe, expect, it } from 'vitest';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

async function call(w: TestWorkspace, name: string, args: Record<string, unknown>) {
  const request = new Request('https://t/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await (await handleMcpRequest(request, w.engine)).json()) as any;
  if (body.error) throw Object.assign(new Error(body.error.message), { rpc: true });
  if (body.result.isError) throw Object.assign(new Error(body.result.content[0].text), { detail: body.result.structuredContent.error });
  return body.result.structuredContent as any;
}

const rows = (w: TestWorkspace, table: string) => w.sql.prepare(`SELECT * FROM ${table}`).all() as any[];
const withWorld = async (fn: (w: TestWorkspace) => Promise<void>) => {
  const w = createTestWorkspace();
  try {
    await fn(w);
  } finally {
    w.close();
  }
};

describe('receipt-first replay', () => {
  it('replays add_task verbatim: one task, one receipt, same response and ID', async () => withWorld(async w => {
    const first = await call(w, 'add_task', { title: 'Once', due_date: '2026-11-01', commandId: 'c_replay01' });
    const again = await call(w, 'add_task', { title: 'Once', due_date: '2026-11-01', commandId: 'c_replay01' });
    expect(again).toEqual(first);
    expect(rows(w, 'tasks')).toHaveLength(1);
    expect(rows(w, 'command_receipts')).toHaveLength(1);
    expect(rows(w, 'command_audit')).toHaveLength(1);
    expect(rows(w, 'action_log')).toHaveLength(0);
  }));

  it('mints a fresh command per call without a commandId', async () => withWorld(async w => {
    const a = await call(w, 'add_task', { title: 'Same' });
    const b = await call(w, 'add_task', { title: 'Same' });
    expect(a.id).not.toBe(b.id);
    expect(rows(w, 'tasks')).toHaveLength(2);
    expect(rows(w, 'command_audit')).toHaveLength(2);
  }));

  it('refuses a different request on a used command ID and writes nothing', async () => withWorld(async w => {
    await call(w, 'add_task', { title: 'First', commandId: 'c_conflict' });
    await expect(call(w, 'add_task', { title: 'Second', commandId: 'c_conflict' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
    await expect(call(w, 'update_task', { task_id: 't_whatever', title: 'x', commandId: 'c_conflict' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
    expect(rows(w, 'tasks')).toHaveLength(1);
    expect(rows(w, 'command_audit')).toHaveLength(1);
  }));

  it('stores a version 2 receipt whose result is one change for a multi-group update', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'T' });
    await call(w, 'update_task', { task_id: task.id, title: 'U', due_date: '2026-11-02', commandId: 'c_multi001' });
    const stored = JSON.parse((w.sql.prepare("SELECT result_json FROM command_receipts WHERE command_id='c_multi001'").get() as any).result_json);
    expect(stored).toMatchObject({ receiptVersion: 2, tool: 'update_task' });
    expect(stored.result.changes).toHaveLength(1);
    expect(stored.response.title).toBe('U');
    expect(stored.response.due_date).toBe('2026-11-02T12:00:00Z');
    expect(stored.response.due_all_day).toBe(true);
  }));
});

describe('expectedRevision pinning', () => {
  it('refuses a stale caller-pinned expectedRevision', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'Pinned' });
    const revision = (w.sql.prepare('SELECT revision FROM entity_versions WHERE entity_key=?').get(task.id) as any).revision;
    await call(w, 'update_task', { task_id: task.id, notes: 'moved' });
    await expect(call(w, 'update_task', { task_id: task.id, title: 'Mine', expectedRevision: revision })).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    await expect(call(w, 'focus_task', { task_id: task.id, expectedRevision: revision })).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    expect((rows(w, 'tasks')[0] as any).title).toBe('Pinned');
  }));

  it('accepts a correct expectedRevision', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'Pinned' });
    const revision = (w.sql.prepare('SELECT revision FROM entity_versions WHERE entity_key=?').get(task.id) as any).revision;
    expect(await call(w, 'update_task', { task_id: task.id, title: 'Ok', expectedRevision: revision })).toMatchObject({ title: 'Ok' });
  }));
});

describe('no-op receipts', () => {
  it('records the call and replays the stored response even after state changes', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'Pending already' });
    const first = await call(w, 'update_task', { task_id: task.id, status: 'pending', commandId: 'c_noop0001' });
    expect(first.status).toBe('pending');
    const stored = JSON.parse((w.sql.prepare("SELECT result_json FROM command_receipts WHERE command_id='c_noop0001'").get() as any).result_json);
    expect(stored).toMatchObject({ receiptVersion: 2, tool: 'update_task', result: null });
    await call(w, 'complete_task', { task_id: task.id });
    const retry = await call(w, 'update_task', { task_id: task.id, status: 'pending', commandId: 'c_noop0001' });
    expect(retry).toEqual(first);
    expect((rows(w, 'tasks')[0] as any).status).toBe('done');
  }));

  it('an empty patch on a missing task is refused without a receipt', async () => withWorld(async w => {
    await expect(call(w, 'update_task', { task_id: 't_missing', commandId: 'c_missing1' })).rejects.toMatchObject({ detail: { code: 'not_found' } });
    expect(rows(w, 'command_receipts')).toHaveLength(0);
  }));
});

describe('update_task field groups and legacy recurrence refusal', () => {
  it('maps undeclared defer fields to the deferral command and ignores unknown keys', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'T' });
    const deferred = await call(w, 'update_task', { task_id: task.id, defer_kind: 'someday', colour: 'red' });
    expect(deferred).toMatchObject({ defer_kind: 'someday' });
    await expect(call(w, 'update_task', { task_id: task.id, defer_until: '2026-12-01T09:00:00Z' })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
  }));

  it('refuses recurrence on add_task and update_task', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'One-off', due_date: '2026-10-05' });
    expect(await call(w, 'update_task', { task_id: task.id, due_date: '2026-10-12' })).toMatchObject({ due_date: '2026-10-12T12:00:00Z', due_all_day: true });
    await expect(call(w, 'update_task', { task_id: task.id, recurrence: 'FREQ=MONTHLY' })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    await expect(call(w, 'add_task', { title: 'New', due_date: '2026-10-12', recurrence: 'FREQ=WEEKLY' })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
  }));

  it('reopens a done task for status pending, alone or with other fields, without touching a deferral', async () => withWorld(async w => {
    const task = await call(w, 'add_task', { title: 'T' });
    await call(w, 'complete_task', { task_id: task.id });
    expect(await call(w, 'update_task', { task_id: task.id, status: 'pending', title: 'Back' })).toMatchObject({ status: 'pending', title: 'Back' });
    await call(w, 'defer_task', { task_id: task.id, kind: 'someday' });
    expect(await call(w, 'update_task', { task_id: task.id, status: 'pending' })).toMatchObject({ defer_kind: 'someday' });
  }));
});

describe('IDs that cannot name an entity', () => {
  it('are "not found" for task verbs, not an internal validation error', async () => withWorld(async w => {
    for (const [name, args] of [['complete_task', { task_id: 'nope' }], ['focus_task', { task_id: '' }]] as const)
      await expect(call(w, name, args), name).rejects.toMatchObject({ detail: { code: 'not_found' } });
    expect(rows(w, 'command_receipts')).toHaveLength(0);
  }));
});
