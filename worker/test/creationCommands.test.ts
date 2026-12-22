import { describe, expect, it } from 'vitest';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseEntityReadKey, parseEntitySnapshot } from '@shared/wire/versions';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { commandHash } from '../src/domain/commands';
import { COMMAND_TOOLS, handleCommandRequest } from '../src/commands';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

function input(
  entity: 'task' | 'project',
  structural = 0,
  commandId = 'c_create1',
  entityId = entity === 'task' ? 't_create1' : 'p_create1',
  project: unknown = null,
) {
  const parsed = parseCommandEnvelope({
    contractVersion: 2,
    commandId,
    actor: 'llm',
    reason: 'Capture work',
    commands: [{
      kind: `${entity}.create`,
      id: entityId,
      clientRef: 'newItem',
      expectedRevision: null,
      expectedStructuralRevision: structural,
      values: { title: 'Created', notes: null, kickoffNote: 'Start here', ...(entity === 'task' ? { taskType: 'action', project } : {}) },
    }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

function key(entity: 'task' | 'project', id = entity === 'task' ? 't_create1' : 'p_create1') {
  const parsed = parseEntityReadKey({ entity, id });
  if (!parsed.ok) throw new Error();
  return parsed.value;
}

describe('stable creation', () => {
  it.each(['task', 'project'] as const)('previews and atomically creates %s with caller ID, receipt/audit/sync and ref mapping', async entity => {
    const ws = createTestWorkspace();
    try {
      const before = await ws.engine.getEntitySnapshot(key(entity));
      expect(before).toMatchObject({ row: null, version: null, structuralRevision: 0 });
      const envelope = input(entity);
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview).toMatchObject({
        dryRun: true,
        requiredStatements: 5,
        refs: { newItem: key(entity).id },
        changes: [{ entity, before: null, after: { revision: 1, row: { id: key(entity).id, title: 'Created' } } }],
      });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 0 });
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
      expect(ws.sql.prepare('SELECT actor,reason FROM command_audit').get()).toMatchObject({ actor: 'llm', reason: 'Capture work' });
      const syncRow = ws.sql.prepare('SELECT entity,entity_key,revision,operation,row_json FROM sync_feed WHERE entity=?').get(entity) as any;
      expect(syncRow).toMatchObject({ entity, entity_key: key(entity).id, revision: 1, operation: 'upsert' });
      expect(JSON.parse(syncRow.row_json)).toEqual(result.changes[0]!.entity === 'planning_settings' ? {} : result.changes[0]!.after.row);
      const after = await ws.engine.getEntitySnapshot(key(entity));
      expect(parseEntitySnapshot(after).ok).toBe(true);
      expect(after).toMatchObject({
        row: result.changes[0]!.entity === 'planning_settings' ? {} : result.changes[0]!.after.row,
        version: { revision: 1, deletedAt: null },
        structuralRevision: 1,
      });
    } finally {
      ws.close();
    }
  });
});

it.each(['task', 'project'] as const)('returns original %s receipt after a lost response, later edit and deletion', async entity => {
  const ws = createTestWorkspace();
  try {
    const envelope = input(entity);
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.exec(`UPDATE ${entity === 'task' ? 'tasks' : 'projects'} SET title='Later' WHERE id='${key(entity).id}'`);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    ws.sql.exec(`DELETE FROM ${entity === 'task' ? 'tasks' : 'projects'} WHERE id='${key(entity).id}'`);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect((await ws.engine.getEntitySnapshot(key(entity))).row).toBeNull();
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    await expect(ws.engine.previewChanges(envelope)).rejects.toMatchObject({ detail: { code: 'already_applied' } });
    const different = input(entity, 0, 'c_create1', entity === 'task' ? 't_another' : 'p_another');
    await expect(ws.engine.applyChanges(different)).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally {
    ws.close();
  }
});

it.each(['task', 'project'] as const)('does not reuse a %s identity under a fresh command ID, including tombstones', async entity => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(input(entity));
    await expect(ws.engine.applyChanges(input(entity, 1, 'c_second'))).rejects.toMatchObject({
      detail: { code: 'revision_conflict', currentEntity: { version: { revision: 1 } } },
    });
    ws.sql.exec(`DELETE FROM ${entity === 'task' ? 'tasks' : 'projects'}`);
    await expect(ws.engine.applyChanges(input(entity, 2, 'c_third1'))).rejects.toMatchObject({
      detail: { code: 'revision_conflict', currentEntity: { row: null, version: { revision: 2 } } },
    });
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
  } finally {
    ws.close();
  }
});

it.each(['identical', 'different', 'phantom'] as const)('handles competing creation (%s)', async race => {
  const ws = createTestWorkspace();
  try {
    const envelope = input('task');
    const winner = await ws.engine.applyChanges(
      race === 'identical' ? envelope : input('task', 0, 'c_winner', race === 'phantom' ? 't_phantom' : 't_create1'),
    );
    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: race === 'different' ? 'revision_conflict' : 'structural_conflict' },
      });
    }
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 1 });
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
  } finally {
    ws.close();
  }
});

it('guards the selected project and rejects stale structural or project revisions', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(input('project'));
    const envelope = input('task', 1, 'c_task111', 't_create1', { id: 'p_create1', expectedRevision: 1 });
    expect(await ws.engine.previewChanges(envelope)).toMatchObject({ requiredStatements: 7 });
    const projectEdit = parseCommandEnvelope({
      contractVersion: 2,
      commandId: 'c_pedit1',
      actor: 'user',
      commands: [{ kind: 'project.content.set', id: 'p_create1', expectedRevision: 1, values: { title: 'Created', notes: 'Concurrent', kickoffNote: 'Start here' } }],
    });
    if (!projectEdit.ok) throw new Error();
    await ws.engine.applyChanges(projectEdit.value);
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'structural_conflict' } });
    expect((await ws.engine.getEntitySnapshot(key('task'))).version).toBeNull();
    await expect(ws.engine.applyChanges(input('task', 2, 'c_task333', 't_create1', { id: 'p_create1', expectedRevision: 1 }))).rejects.toMatchObject({
      detail: { code: 'revision_conflict', currentEntity: { entity: 'project' } },
    });
    const applied = await ws.engine.applyChanges(input('task', 2, 'c_task444', 't_create1', { id: 'p_create1', expectedRevision: 2 }));
    expect(applied).toMatchObject({ changes: [{ after: { row: { project_id: 'p_create1' } } }] });
  } finally {
    ws.close();
  }
});

it.each([1, 2, 3])('rolls back receipt, row, versions and audit on late statement failure %s', async failOnWrite => {
  const ws = createTestWorkspace();
  try {
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated storage failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(input('task'))).rejects.toMatchObject({ status: 503, detail: { code: 'storage_unavailable' } });
    for (const table of ['tasks', 'entity_versions', 'command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
    expect(ws.sql.prepare('SELECT structural_revision FROM workspace_versions').get()).toMatchObject({ structural_revision: 0 });
  } finally {
    ws.close();
  }
});

it('reports aggregate exhaustion durably before writes', async () => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec('UPDATE workspace_versions SET structural_revision=9007199254740991');
    await expect(ws.engine.applyChanges(input('task', Number.MAX_SAFE_INTEGER))).rejects.toMatchObject({
      detail: { code: 'revision_exhausted', retryable: false },
    });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

describe('creation/read boundaries', () => {
  it('shares REST/MCP results, parsed conflicts and coherent content reads', async () => {
    const ws = createTestWorkspace();
    try {
      const envelope = input('task');
      const req = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
      const rest = (await handleCommandRequest(req, new URL(req.url), ws.engine))!;
      expect(rest.status).toBe(200);
      const result = await rest.json();
      expect(parseChangesResult(result).ok).toBe(true);
      const rpc = new Request('https://test/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
      });
      expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
      const read = new Request('https://test/api/v2/entity', { method: 'POST', body: JSON.stringify(key('task')) });
      const snapshot = await (await handleCommandRequest(read, new URL(read.url), ws.engine))!.json();
      expect(parseEntitySnapshot(snapshot).ok).toBe(true);
      const stale = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(input('task', 1, 'c_other1')) });
      const conflict = (await handleCommandRequest(stale, new URL(stale.url), ws.engine))!;
      expect(conflict.status).toBe(409);
      expect(parseFoundationErrorEnvelope(await conflict.json()).ok).toBe(true);
      expect(COMMAND_TOOLS.find(tool => tool.name === 'apply_changes')?.inputSchema.properties.commands.items.oneOf).toHaveLength(39);
    } finally {
      ws.close();
    }
  });

  it.each([
    { ...input('task'), commands: [{ ...input('task').commands[0], expectedRevision: 0 }] },
    { ...input('task'), commands: [{ ...input('task').commands[0], expectedStructuralRevision: -1 }] },
    { ...input('task'), commands: [{ ...input('task').commands[0], clientRef: '__proto__' }] },
    { ...input('task'), commands: [{ ...input('task').commands[0], values: { title: 'Created', notes: null, kickoffNote: null, taskType: 'action', project: null, status: 'done' } }] },
  ])('rejects invalid or managed create fields before reads/writes', async body => {
    const ws = createTestWorkspace();
    try {
      let sqlOps = 0;
      const origExec = ws.driver.exec.bind(ws.driver);
      const origFirst = ws.driver.first.bind(ws.driver);
      const origRun = ws.driver.run.bind(ws.driver);
      ws.driver.exec = (q, ...p) => { sqlOps++; return origExec(q, ...p); };
      ws.driver.first = (q, ...p) => { sqlOps++; return origFirst(q, ...p); };
      ws.driver.run = (q, ...p) => { sqlOps++; return origRun(q, ...p); };
      const req = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(body) });
      expect((await handleCommandRequest(req, new URL(req.url), ws.engine))!.status).toBe(400);
      expect(sqlOps).toBe(0);
    } finally {
      ws.close();
    }
  });

  it('normalizes title whitespace before hashing and rejects corrupt snapshot combinations', async () => {
    const first = input('task');
    const candidate = { ...first, commands: [{ ...first.commands[0], values: { ...first.commands[0]!.values, title: '  Created  ' } }] };
    const normalized = parseCommandEnvelope(candidate);
    if (!normalized.ok) throw new Error();
    expect(await commandHash(normalized.value)).toBe(await commandHash(first));
    expect(parseEntitySnapshot({ contractVersion: 2, entity: 'task', id: 't_create1', structuralRevision: 1, row: null, version: { revision: 1, deletedAt: null } }).ok).toBe(false);
  });
});
