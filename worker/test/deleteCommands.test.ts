import { describe, expect, it } from 'vitest';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { parseTaskId } from '@shared/parse';
import { handleCommandRequest } from '../src/commands';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { readDeleteContextSync } from '../src/workspace/readers';
import { createTestWorkspace } from './helpers/testWorkspace';

const instant = '2026-10-01T00:00:00Z';
const target = parseTaskId('t_target1');
if (!target.ok) throw new Error();

const members = (count: number) => Array.from({ length: count }, (_, i) => ({ entity: 'task', id: `t_child${String(i).padStart(3, '0')}`, expectedRevision: 1 }));

async function setup(project = false, count = 2) {
  const ws = createTestWorkspace();
  ws.sql.prepare("INSERT INTO projects(id,title,status,created_at,updated_at) VALUES('p_first1','Project','active',?,?)").run(instant, instant);
  const insert = ws.sql.prepare("INSERT INTO tasks(id,title,status,project_id,notes,created_at,updated_at) VALUES(?,?,'pending',?,'Preserved',?,?)");
  insert.run('t_target1', 'Target', null, instant, instant);
  for (let i = 0; i < count; i++) {
    const id = `t_child${String(i).padStart(3, '0')}`;
    insert.run(id, id, project ? 'p_first1' : null, instant, instant);
    if (!project) ws.sql.prepare("INSERT INTO task_links VALUES('t_target1',?,'blocks')").run(id);
  }
  const id = project ? 'p_first1' : 't_target1';
  const kind = project ? 'project.delete' : 'task.delete';
  const structural = (
    await ws.engine.getEntitySnapshot(project ? { entity: 'project', id: 'p_first1' as never } : { entity: 'task', id: target.value })
  ).structuralRevision;
  const input = parseCommandEnvelope({
    contractVersion: 2,
    actor: 'user',
    commandId: 'c_delete1',
    commands: [{ kind, id, expectedRevision: 1, expectedStructuralRevision: structural, ...(project ? { affected: members(count) } : {}) }],
  });
  if (!input.ok) throw new Error();
  return { ws, input: input.value };
}

describe('reliable deletion', () => {
  it('refuses to delete a project that has subprojects', async () => {
    const { ws, input } = await setup(true);
    try {
      ws.sql.exec(`INSERT INTO projects(id,title,parent_id,created_at,updated_at) VALUES('p_child1','Child','p_first1','${instant}','${instant}')`);
      const { structuralRevision } = await ws.engine.getEntitySnapshot({ entity: 'project', id: 'p_first1' as never });
      const fresh = { ...input, commands: [{ ...input.commands[0]!, expectedStructuralRevision: structuralRevision }] } as typeof input;
      await expect(ws.engine.applyChanges(fresh)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: 'This project has 1 subproject.' } });
      // Deleting the subproject first in the same batch is enough.
      const both = parseCommandEnvelope({ contractVersion: 2, actor: 'user', commandId: 'c_delete2', expectedStructuralRevision: structuralRevision, commands: ['p_child1', 'p_first1'].map(id => ({ kind: 'project.delete', id, expectedRevision: 1, expectedStructuralRevision: structuralRevision, ...(id === 'p_first1' ? { affected: members(2) } : {}) })) });
      if (!both.ok) throw new Error();
      expect((await ws.engine.previewChanges(both.value)).changes.slice(0, 2)).toMatchObject([{ id: 'p_child1', after: { deleted: true } }, { id: 'p_first1', after: { deleted: true } }]);
      ws.sql.exec("UPDATE projects SET parent_id=NULL WHERE id='p_child1'");
      const after = await ws.engine.getEntitySnapshot({ entity: 'project', id: 'p_first1' as never });
      expect(await ws.engine.applyChanges({ ...input, commands: [{ ...input.commands[0]!, expectedStructuralRevision: after.structuralRevision }] } as typeof input)).toMatchObject({ applied: true });
    } finally { ws.close(); }
  });

  it.each([false, true])('returns all derived effects and commits once (project=%s)', async project => {
    const { ws, input } = await setup(project);
    try {
      const preview = await ws.engine.previewChanges(input);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.requiredStatements).toBe(project ? 7 : 5);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 0 });
      const result = await ws.engine.applyChanges(input);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changes).toHaveLength(3);
      expect(result.changes[0]).toMatchObject({ entity: project ? 'project' : 'task', before: { revision: 1 }, after: { deleted: true, revision: 2 } });
      if (project) {
        const tasks = await ws.engine.listTasks();
        expect(tasks).toHaveLength(3);
        for (const change of result.changes.slice(1)) {
          expect(change).toMatchObject({
            entity: 'task',
            before: { row: { project_id: 'p_first1' } },
            after: { revision: 2, row: { project_id: null, notes: 'Preserved', updated_at: instant } },
          });
        }
        expect(await ws.engine.listProjects()).toEqual([]);
      } else {
        expect(await ws.engine.listAllLinks()).toEqual([]);
        expect(ws.sql.prepare("SELECT revision,deleted_at FROM entity_versions WHERE entity='link'").all()).toEqual(
          expect.arrayContaining([expect.objectContaining({ revision: 2, deleted_at: expect.any(String) })]),
        );
      }
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get()).toMatchObject({ n: 1 });
      expect(await ws.engine.applyChanges(input)).toEqual(result);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    } finally {
      ws.close();
    }
  });
});

it.each([false, true])('handles large atomic deletions without a 100-statement D1 cap (project=%s)', async project => {
  const count = project ? 32 : 94;
  const { ws, input } = await setup(project, count);
  try {
    const preview = await ws.engine.previewChanges(input);
    expect(parseChangesPreview(preview).ok).toBe(true);
    expect(preview.changes).toHaveLength(1 + count);
    const result = await ws.engine.applyChanges(input);
    expect(parseChangesResult(result).ok).toBe(true);
    expect(result.changes).toHaveLength(1 + count);
    if (project) {
      expect(await ws.engine.listProjects()).toEqual([]);
      expect((await ws.engine.listTasks()).filter(t => t.project_id === 'p_first1')).toEqual([]);
    } else {
      expect(await ws.engine.listAllLinks()).toEqual([]);
      expect(await ws.engine.getTask('t_target1')).toBeNull();
    }
  } finally {
    ws.close();
  }
});

it.each([false, true])('guards competing phantom/member/edge writes (project=%s)', async project => {
  const { ws, input } = await setup(project);
  try {
    const task = (await ws.engine.callMcpTool('add_task', { title: 'Phantom', ...(project ? { project_id: 'p_first1' } : {}) })) as { id: string };
    if (!project) ws.sql.prepare("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_target1',?,'related')").run(task.id);
    const receiptsBefore = (ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get() as { n: number }).n;
    const auditsBefore = (ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get() as { n: number }).n;
    await expect(ws.engine.applyChanges(input)).rejects.toMatchObject({ detail: { code: 'structural_conflict' } });
    expect((ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get() as { n: number }).n).toBe(receiptsBefore);
    expect((ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get() as { n: number }).n).toBe(auditsBefore);
    expect(ws.sql.prepare('SELECT id FROM tasks WHERE id=?').get('t_target1')).toBeDefined();
  } finally {
    ws.close();
  }
});

it.each([false, true])('replays lost response and identical retries after deletion (project=%s)', async project => {
  const { ws, input } = await setup(project);
  try {
    const result = await ws.engine.applyChanges(input);
    expect(await ws.engine.applyChanges(input)).toEqual(result);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    await expect(ws.engine.applyChanges({ ...input, reason: 'different' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally {
    ws.close();
  }
});

it.each([false, true])('rolls back deletion effects and all provenance after late failure (project=%s)', async project => {
  const { ws, input } = await setup(project);
  try {
    const before = readDeleteContextSync(ws.driver, { entity: 'task', id: target.value });
    const origRun = ws.driver.run.bind(ws.driver);
    const failOnWrite = project ? 5 : 3;
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(input)).rejects.toMatchObject({ detail: { code: 'storage_unavailable' } });
    expect(readDeleteContextSync(ws.driver, { entity: 'task', id: target.value })).toEqual(before);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
    expect(await ws.engine.listProjects()).toHaveLength(1);
    expect((await ws.engine.listTasks()).filter(task => task.project_id === 'p_first1')).toHaveLength(project ? 2 : 0);
  } finally {
    ws.close();
  }
});

it.each(['entity', 'effect', 'workspace'] as const)('rejects %s revision exhaustion before writes', async exhaustion => {
  const { ws, input } = await setup();
  try {
    if (exhaustion === 'entity') ws.sql.exec("UPDATE entity_versions SET revision=9007199254740991 WHERE entity_key='t_target1'");
    else if (exhaustion === 'effect') ws.sql.exec("UPDATE entity_versions SET revision=9007199254740991 WHERE entity='link'");
    else ws.sql.exec('UPDATE workspace_versions SET structural_revision=9007199254740990');
    const current = await ws.engine.getEntitySnapshot({ entity: 'task', id: target.value });
    const command = input.commands[0];
    if (command.kind !== 'task.delete') throw new Error();
    const envelope = {
      ...input,
      commands: [{ ...command, expectedRevision: current.version!.revision, expectedStructuralRevision: current.structuralRevision }],
    };
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'revision_exhausted', retryable: false } });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

it('detaches routines along with tasks, once the caller has listed them', async () => {
  const { ws, input } = await setup(true, 1);
  try {
    ws.sql.exec(
      "INSERT INTO duties(id,title,dtstart,timezone,rrule,project_id,status,created_at,updated_at) VALUES('d_first1','Duty','2026-10-01T00:00:00Z','UTC','FREQ=DAILY','p_first1','ended','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')",
    );
    const { structuralRevision } = await ws.engine.getEntitySnapshot({ entity: 'project', id: 'p_first1' as never });
    const listing = (affected?: unknown[]) => ({ ...input, commands: [{ ...input.commands[0]!, expectedStructuralRevision: structuralRevision, affected }] }) as typeof input;
    const duty = { entity: 'duty', id: 'd_first1', expectedRevision: 1 };
    for (const affected of [undefined, members(1), [...members(1), { ...duty, expectedRevision: 2 }], [...members(2), duty]]) {
      await expect(ws.engine.previewChanges(listing(affected))).rejects.toMatchObject({ detail: { code: 'revision_conflict', path: ['commands', '0', 'affected'] } });
    }
    await expect(ws.engine.applyChanges(listing())).rejects.toThrow('leave 1 task and 1 routine without a project');
    const result = await ws.engine.applyChanges(listing([duty, ...members(1)]));
    expect(parseChangesResult(result).ok).toBe(true);
    expect(result.changes.slice(1)).toMatchObject([
      { entity: 'task', after: { revision: 2, row: { project_id: null, updated_at: instant } } },
      { entity: 'duty', after: { revision: 2, row: { project_id: null, status: 'ended', updated_at: instant } } },
    ]);
    expect(await ws.engine.listDuties()).toMatchObject([{ id: 'd_first1', project_id: null }]);
  } finally {
    ws.close();
  }
});

it('still reads receipts from when detaching a task moved its updated_at', async () => {
  const { ws, input } = await setup(true, 1);
  try {
    const result = await ws.engine.applyChanges(input);
    const detached = (updatedAt: string) => ({ ...result, changes: result.changes.map(change => change.entity === 'task' && 'row' in change.after
      ? { ...change, after: { ...change.after, row: { ...change.after.row, updated_at: updatedAt } } } : change) });
    expect(parseChangesResult(detached(result.serverNow)).ok).toBe(true);
    expect(parseChangesResult(detached('2026-10-02T00:00:00Z')).ok).toBe(false);
  } finally {
    ws.close();
  }
});

it('shares complete deletion and retained stale diagnostics over REST/MCP', async () => {
  const { ws, input } = await setup();
  try {
    const request = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(input) });
    const response = (await handleCommandRequest(request, new URL(request.url), ws.engine))!;
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: input } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
    const stale = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify({ ...input, commandId: 'c_stale001' }) });
    const failed = (await handleCommandRequest(stale, new URL(stale.url), ws.engine))!;
    expect(failed.status).toBe(409);
    const body = await failed.json();
    expect(parseFoundationErrorEnvelope(body).ok).toBe(true);
    expect(body).toMatchObject({ error: { code: 'revision_conflict', currentEntity: { row: null, version: { revision: 2 } } } });
  } finally {
    ws.close();
  }
});
