import { describe, expect, it } from 'vitest';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseEntityReadKey } from '@shared/wire/versions';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { handleCommandRequest } from '../src/commands';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const SEED_TIME = '2026-10-01T00:00:00Z';

function input(entity: 'task' | 'project', id: string, rev = 1, commandId = 'c_content1') {
  const parsed = parseCommandEnvelope({
    contractVersion: 2,
    commandId,
    actor: 'user',
    commands: [{
      kind: `${entity}.content.set`,
      id,
      expectedRevision: rev,
      values: { title: 'Edited', ...(entity === 'task' ? { notes: null, kickoffNote: 'Next start', sessionLog: 'Session notes' } : {}) },
    }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

function key(entity: 'task' | 'project', id: string) {
  const parsed = parseEntityReadKey({ entity, id });
  if (!parsed.ok) throw new Error();
  return parsed.value;
}

async function setup(entity: 'task' | 'project') {
  const ws = createTestWorkspace();
  const id = entity === 'task' ? 't_orig01' : 'p_orig01';
  if (entity === 'task') {
    ws.sql.prepare(
      "INSERT INTO tasks(id,title,notes,status,due_date,due_all_day,task_type,created_at,updated_at) VALUES(?,'Original','Old notes','pending','2026-10-05T12:00:00Z',1,'plan',?,?)",
    ).run(id, SEED_TIME, SEED_TIME);
  } else {
    ws.sql.prepare(
      "INSERT INTO projects(id,title,notes,status,created_at,updated_at) VALUES(?,'Original','Old notes','active',?,?)",
    ).run(id, SEED_TIME, SEED_TIME);
  }
  const row = entity === 'task' ? (await ws.engine.getTask(id))! : (await ws.engine.getProject(id))!;
  return { ws, row, input: input(entity, id) };
}

describe('content commands', () => {
  it.each(['task', 'project'] as const)('previews and commits %s text with versioned before/after and audit/sync', async entity => {
    const { ws, row, input: envelope } = await setup(entity);
    try {
      const before = await ws.engine.getEntitySnapshot(key(entity, row.id));
      const preview = await ws.engine.previewChanges(envelope);
      expect(preview).toMatchObject({
        dryRun: true,
        requiredStatements: 4,
        refs: {},
        changes: [{ before: { revision: 1 }, after: { revision: 2, row: { title: 'Edited' } } }],
      });
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(await ws.engine.getEntitySnapshot(key(entity, row.id))).toEqual(before);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 0 });
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result).toMatchObject({
        changes: [{
          before: { row: { title: 'Original' }, revision: 1 },
          after: { row: { title: 'Edited', ...(entity === 'task' ? { notes: null, kickoff_note: 'Next start' } : {}), created_at: before.row!.created_at }, revision: 2 },
        }],
      });
      const after = await ws.engine.getEntitySnapshot(key(entity, row.id));
      expect(after.version?.revision).toBe(2);
      const managed = (value: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(value).filter(([name]) => !['title', 'notes', 'kickoff_note', 'session_log', 'updated_at'].includes(name)));
      expect(managed(after.row!)).toEqual(managed(before.row!));
      if (entity === 'task') {
        expect(after.row).toMatchObject({
          due_date: '2026-10-05T12:00:00Z',
          due_all_day: true,
          task_type: 'plan',
          status: 'pending',
          session_log: 'Session notes',
        });
      } else {
        expect(after.row).toMatchObject({ status: 'active' });
      }
      expect(ws.sql.prepare('SELECT changes_json FROM command_audit').get()).toMatchObject({ changes_json: JSON.stringify(result.changes) });
      expect(ws.sql.prepare('SELECT revision FROM sync_feed WHERE entity=? AND entity_key=? ORDER BY seq DESC LIMIT 1').get(entity, row.id)).toMatchObject({ revision: 2 });
    } finally {
      ws.close();
    }
  });
});

it.each(['task', 'project'] as const)('replays a lost %s edit response after later edits and deletion', async entity => {
  const { ws, row, input: envelope } = await setup(entity);
  try {
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.prepare(`UPDATE ${entity === 'task' ? 'tasks' : 'projects'} SET notes='Later' WHERE id=?`).run(row.id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    ws.sql.exec(`DELETE FROM ${entity === 'task' ? 'tasks' : 'projects'}`);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    await expect(ws.engine.applyChanges(input(entity, row.id, 2, 'c_content1'))).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally {
    ws.close();
  }
});

it.each(['edit', 'delete', 'identical'] as const)('handles competing task content command (%s)', async race => {
  const { ws, row, input: envelope } = await setup('task');
  try {
    let winner: unknown;
    if (race === 'identical') winner = await ws.engine.applyChanges(envelope);
    else if (race === 'delete') ws.sql.prepare('DELETE FROM tasks WHERE id=?').run(row.id);
    else ws.sql.prepare("UPDATE tasks SET notes='Winner' WHERE id=?").run(row.id);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: 'revision_conflict', currentEntity: { version: { revision: 2 } } },
      });
      expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
      expect(ws.sql.prepare('SELECT * FROM command_audit').all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it('allows unrelated concurrent edits while preserving their structural revision', async () => {
  const { ws, row, input: envelope } = await setup('task');
  try {
    const other = (await ws.engine.callMcpTool('add_task', { title: 'Unrelated' })) as { id: string };
    await ws.engine.callMcpTool('update_task', { task_id: other.id, notes: 'Concurrent' });
    expect(await ws.engine.applyChanges(envelope)).toMatchObject({ changes: [{ after: { revision: 2 } }] });
    expect((await ws.engine.getEntitySnapshot(key('task', row.id))).structuralRevision).toBe(4);
  } finally {
    ws.close();
  }
});

it.each([2, 3])('rolls back content, receipt, versions and audit on late failure %s', async failOnWrite => {
  const { ws, row, input: envelope } = await setup('task');
  try {
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'storage_unavailable' } });
    expect((await ws.engine.getEntitySnapshot(key('task', row.id))).row?.title).toBe('Original');
    expect((await ws.engine.getEntitySnapshot(key('task', row.id))).version?.revision).toBe(1);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it.each(['entity', 'workspace'] as const)('reports %s exhaustion before writing', async which => {
  const { ws, row } = await setup('task');
  try {
    ws.sql.exec(
      which === 'entity'
        ? "UPDATE entity_versions SET revision=9007199254740991 WHERE entity='task'"
        : 'UPDATE workspace_versions SET structural_revision=9007199254740991',
    );
    await expect(ws.engine.applyChanges(input('task', row.id, which === 'entity' ? Number.MAX_SAFE_INTEGER : 1))).rejects.toMatchObject({
      detail: { code: 'revision_exhausted', retryable: false },
    });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

it('exposes shared content results through REST and MCP and structured conflicts', async () => {
  const { ws, row, input: envelope } = await setup('project');
  try {
    const req = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
    const response = (await handleCommandRequest(req, new URL(req.url), ws.engine))!;
    const result = await response.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: result } });
    const stale = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(input('project', row.id, 1, 'c_stale11')) });
    const conflict = (await handleCommandRequest(stale, new URL(stale.url), ws.engine))!;
    expect(conflict.status).toBe(409);
    expect(parseFoundationErrorEnvelope(await conflict.json()).ok).toBe(true);
  } finally {
    ws.close();
  }
});

it.each(['status', 'project_id', 'recurrence', 'due_date', 'focused_until', 'defer_kind', 'taskType'])('rejects managed content field %s', field => {
  const envelope = input('task', 't_first1');
  expect(
    parseCommandEnvelope({ ...envelope, commands: [{ ...envelope.commands[0], values: { ...envelope.commands[0]!.values, [field]: 'managed' } }] }).ok,
  ).toBe(false);
});

it.each(['task', 'project'] as const)('preserves terminal/archived state during %s content edits', async entity => {
  const { ws, row } = await setup(entity);
  try {
    ws.sql.exec(entity === 'task' ? "UPDATE tasks SET status='done'" : "UPDATE projects SET status='archived'");
    expect(await ws.engine.applyChanges(input(entity, row.id, 2))).toMatchObject({
      changes: [{ after: { row: { status: entity === 'task' ? 'done' : 'archived' }, revision: 3 } }],
    });
  } finally {
    ws.close();
  }
});
