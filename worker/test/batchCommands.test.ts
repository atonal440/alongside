import { describe, expect, it } from 'vitest';
import { parseChangesPreview, parseChangesResult, parseCommandEnvelope } from '@shared/wire/commands';
import { COMMAND_TOOLS } from '../src/commands';
import worker from '../src/index';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { applyPlanSync } from '../src/workspace/planExecutor';
import { createTestWorkspace } from './helpers/testWorkspace';

const values = { title: 'Task', notes: null, kickoffNote: null, taskType: 'action', project: null };
function input(commands: unknown[], expectedStructuralRevision = 0, commandId = 'c_batch01') {
  const parsed = parseCommandEnvelope({ contractVersion: 2, actor: 'user', commandId, expectedStructuralRevision, commands });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}
function create(id: string, expectedStructuralRevision = 0, patch = {}) {
  return { kind: 'task.create', id, expectedRevision: null, expectedStructuralRevision, values, ...patch };
}
function link(from: string, to: string, expectedStructuralRevision = 0, patch = {}) {
  return { kind: 'link.add', from, to, linkType: 'blocks', expectedRevision: null, expectedStructuralRevision, ...patch };
}

describe('mixed batch', () => {
  it('creates project/tasks/edges with stable refs and one receipt', async () => {
    const ws = createTestWorkspace();
    try {
      const envelope = input([
        { kind: 'project.create', id: 'p_first1', clientRef: 'project', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'Project', notes: null, kickoffNote: null } },
        create('t_first1', 0, { clientRef: 'first', values: { ...values, project: { id: 'p_first1', expectedRevision: 1 } } }),
        create('t_second', 0, { clientRef: 'second' }),
        link('t_first1', 't_second'),
      ]);
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.batch).toBe(true);
      expect(await ws.engine.listAllTasks()).toEqual([]);
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changes).toHaveLength(4);
      expect(result.refs).toEqual({ project: 'p_first1', first: 't_first1', second: 't_second' });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get()).toMatchObject({ n: 1 });
      expect((await ws.engine.getEntitySnapshot({ entity: 'task', id: 't_first1' as never })).row?.project_id).toBe('p_first1');

      const s = (await ws.engine.getWorkspaceSnapshot()).structuralRevision;
      await ws.engine.callCommandTool('apply_changes', {
        contractVersion: 2, commandId: 'c_delsec1', actor: 'user',
        commands: [{ kind: 'task.delete', id: 't_second', expectedRevision: 1, expectedStructuralRevision: s }],
      });
      expect(await ws.engine.applyChanges(envelope)).toEqual(result);
      await expect(ws.engine.applyChanges({ ...envelope, reason: 'Changed' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
    } finally { ws.close(); }
  });
});

it.each([false, true])('validates final blocks graph regardless of removal position (removeFirst=%s)', async removeFirst => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(input([create('t_first1'), create('t_second'), link('t_first1', 't_second')]));
    const remove = { kind: 'link.remove', from: 't_first1', to: 't_second', linkType: 'blocks', expectedRevision: 1, expectedStructuralRevision: 3 };
    const add = link('t_second', 't_first1', 3);
    const envelope = input(removeFirst ? [remove, add] : [add, remove], 3, 'c_reverse1');
    const result = await ws.engine.applyChanges(envelope);
    expect(parseChangesResult(result).ok).toBe(true);
    expect(await ws.engine.listAllLinks()).toEqual([{ from_task_id: 't_second', to_task_id: 't_first1', link_type: 'blocks' }]);
  } finally { ws.close(); }
});

it('rejects cycles formed only by multiple new edges before writes', async () => {
  const ws = createTestWorkspace();
  try {
    const envelope = input([create('t_first1'), create('t_second'), link('t_first1', 't_second'), link('t_second', 't_first1')]);
    for (const action of [() => ws.engine.previewChanges(envelope), () => ws.engine.applyChanges(envelope)]) {
      await expect(action()).rejects.toMatchObject({ detail: { code: 'graph_cycle', retryable: false } });
    }
    expect(await ws.engine.listAllTasks()).toEqual([]);
  } finally { ws.close(); }
});

it('atomically replaces a reverse legacy related identity in either command order', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(input([create('t_first1'), create('t_second')]));
    ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_second','t_first1','related')");
    const envelope = input([
      link('t_first1', 't_second', 3, { linkType: 'related' }),
      { kind: 'link.remove', from: 't_second', to: 't_first1', linkType: 'related', expectedRevision: 1, expectedStructuralRevision: 3 },
    ], 3, 'c_related1');
    expect(parseChangesResult(await ws.engine.applyChanges(envelope)).ok).toBe(true);
    expect(await ws.engine.listAllLinks()).toEqual([{ from_task_id: 't_first1', to_task_id: 't_second', link_type: 'related' }]);
  } finally { ws.close(); }
});

it('reports the actual command index when a later command in a batch is invalid', async () => {
  const ws = createTestWorkspace();
  try {
    await expect(ws.engine.applyChanges(input([create('t_first1'), link('t_first1', 't_second')]))).rejects.toMatchObject({ detail: { code: 'invalid_transition', path: ['commands', '1'] } });
    expect(await ws.engine.listAllTasks()).toEqual([]);
  } finally { ws.close(); }
});

it('guards edited project references against their initial ledger version', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.callCommandTool('apply_changes', {
      contractVersion: 2, commandId: 'c_proj01', actor: 'user',
      commands: [{ kind: 'project.create', id: 'p_old001', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'Old', notes: null, kickoffNote: null } }],
    });
    const envelope = input([
      { kind: 'project.content.set', id: 'p_old001', expectedRevision: 1, values: { title: 'New', notes: null, kickoffNote: null } },
      create('t_first1', 1, { values: { ...values, project: { id: 'p_old001', expectedRevision: 2 } } }),
    ], 1);
    const result = await ws.engine.applyChanges(envelope);
    expect(parseChangesResult(result).ok).toBe(true);
    expect((await ws.engine.getProject('p_old001'))?.title).toBe('New');
    expect((await ws.engine.getTask('t_first1'))?.project_id).toBe('p_old001');
  } finally { ws.close(); }
});

it('returns stored conflict values rather than uncommitted virtual images', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.callCommandTool('apply_changes', {
      contractVersion: 2, commandId: 'c_proj02', actor: 'user',
      commands: [{ kind: 'project.create', id: 'p_stored', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'Stored', notes: null, kickoffNote: null } }],
    });
    const envelope = input([
      { kind: 'project.content.set', id: 'p_stored', expectedRevision: 1, values: { title: 'Proposed', notes: null, kickoffNote: null } },
      create('t_first1', 1, { values: { ...values, project: { id: 'p_stored', expectedRevision: 99 } } }),
    ], 1);
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '1', 'values', 'project'], currentEntity: { structuralRevision: 1, version: { revision: 1 }, row: { title: 'Stored' } } } });
    expect((await ws.engine.getProject('p_stored'))?.title).toBe('Stored');
  } finally { ws.close(); }
});

it.each([
  { expectedStructuralRevision: undefined },
  { commands: [create('t_first1'), { kind: 'planning.set', expectedRevision: null, values: { timezone: 'UTC', workingHours: [], bufferMinutes: 0 } }] },
  { commands: [create('t_first1'), create('t_second', 0, { clientRef: 'same' }), create('t_third1', 0, { clientRef: 'same' })] },
  { commands: Array.from({ length: 101 }, (_, i) => create(`t_child${i.toString().padStart(3, '0')}`)) },
])('rejects missing aggregate guards, unsupported compound families and duplicate refs', patch => {
  expect(parseCommandEnvelope({ contractVersion: 2, actor: 'user', commandId: 'c_batch01', expectedStructuralRevision: 0, commands: [create('t_first1'), create('t_second')], ...patch }).ok).toBe(false);
});

it('shares batch schemas, preview and receipt replay across REST/MCP', async () => {
  const ws = createTestWorkspace();
  try {
    const envelope = input([create('t_first1'), create('t_second'), link('t_first1', 't_second')]);
    const request = new Request('https://test/api/v2/changes', {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });
    const response = await worker.fetch(request, ws.env);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }) });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
    const tool = COMMAND_TOOLS.find(tool => tool.name === 'apply_changes');
    expect(tool?.inputSchema.properties.commands.maxItems).toBe(100);
    expect(tool?.inputSchema.properties.expectedStructuralRevision.type).toBe('integer');
  } finally { ws.close(); }
});

it('enforces the final graph guard in SQL after all staged edge writes', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(input([create('t_first1'), create('t_second')]));
    const result = applyPlanSync(ws.driver, {
      assertions: [],
      ops: [
        { kind: 'link.insert', row: { from_task_id: 't_first1', to_task_id: 't_second', link_type: 'blocks' } },
        { kind: 'link.insert', row: { from_task_id: 't_second', to_task_id: 't_first1', link_type: 'blocks' } },
        { kind: 'graph.assert_acyclic', from: 't_first1' as never, to: 't_second' as never },
      ],
    });
    expect(result).toMatchObject({ ok: false, error: { kind: 'conflict' } });
    expect(await ws.engine.listAllLinks()).toEqual([]);
    expect(ws.sql.prepare("SELECT * FROM entity_versions WHERE entity='link'").all()).toEqual([]);
    expect(ws.sql.prepare('SELECT structural_revision FROM workspace_versions').get()).toMatchObject({ structural_revision: 2 });
  } finally { ws.close(); }
});

it('rejects aggregate exhaustion across the entire proposed batch before writes', async () => {
  const ws = createTestWorkspace();
  try {
    const expected = Number.MAX_SAFE_INTEGER - 1;
    ws.sql.prepare('UPDATE workspace_versions SET structural_revision=?').run(expected);
    await expect(ws.engine.applyChanges(input([create('t_first1', expected), create('t_second', expected)], expected))).rejects.toMatchObject({ detail: { code: 'revision_exhausted', path: ['commands', '1', 'expectedStructuralRevision'] } });
    expect(await ws.engine.listAllTasks()).toEqual([]);
  } finally { ws.close(); }
});
