import { describe, it, expect } from 'vitest';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseEntityReadKey } from '@shared/wire/versions';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { handleCommandRequest } from '../src/commands';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const SEED_TIME = '2026-10-01T00:00:00Z';

function key(id: string) {
  const parsed = parseEntityReadKey({ entity: 'task', id });
  if (!parsed.ok) throw new Error();
  return parsed.value;
}

function input(id: string, expectedRevision: number, expectedStructuralRevision: number, commandId = 'c_complete1') {
  const parsed = parseCommandEnvelope({
    contractVersion: 2,
    actor: 'user',
    commandId,
    commands: [{ kind: 'task.complete', id, expectedRevision, expectedStructuralRevision, successor: null }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

async function setup() {
  const ws = createTestWorkspace();
  ws.sql.prepare(
    "INSERT INTO tasks(id,title,notes,kickoff_note,due_date,due_all_day,session_log,defer_kind,status,created_at,updated_at) VALUES('t_comp01','Original','Notes','Kickoff','2026-10-05T12:00:00Z',1,'Next kickoff','someday','pending',?,?)",
  ).run(SEED_TIME, SEED_TIME);
  const task = (await ws.engine.getTask('t_comp01'))!;
  const snapshot = await ws.engine.getEntitySnapshot(key(task.id));
  const envelope = input(task.id, snapshot.version!.revision, snapshot.structuralRevision);
  return { ws, task, snapshot, envelope };
}

describe('completion', () => {
  it('previews and commits completion with audit and structural revision step', async () => {
    const { ws, task, snapshot, envelope } = await setup();
    try {
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.requiredStatements).toBe(5);
      expect(preview.changes).toHaveLength(1);
      expect(await ws.engine.getEntitySnapshot(key(task.id))).toEqual(snapshot);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 0 });
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changes[0]).toMatchObject({
        entity: 'task',
        id: task.id,
        before: { row: snapshot.row, revision: 1 },
        after: { revision: 2, row: { status: 'done', defer_kind: 'none', defer_until: null, focused_until: null, updated_at: result.serverNow } },
      });
      const after = await ws.engine.getEntitySnapshot(key(task.id));
      expect(after.structuralRevision).toBe(snapshot.structuralRevision + 1);
      expect(result.refs).toEqual({});
      expect(await ws.engine.listAllTasks()).toHaveLength(1);
      expect(ws.sql.prepare('SELECT changes_json FROM command_audit').get()).toMatchObject({ changes_json: JSON.stringify(result.changes) });
      expect(ws.sql.prepare("SELECT entity_key,revision FROM sync_feed WHERE entity='task' ORDER BY seq DESC LIMIT 1").get()).toEqual({
        entity_key: task.id,
        revision: 2,
      });
    } finally {
      ws.close();
    }
  });
});

it('preserves project, task type, duty occurrence identity and links without creating a successor', async () => {
  const { ws, task } = await setup();
  try {
    ws.sql.prepare("INSERT INTO projects(id,title,status,created_at,updated_at) VALUES('p_comp01','Project','active',?,?)").run(SEED_TIME, SEED_TIME);
    ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_other1','Other','pending',?,?)").run(SEED_TIME, SEED_TIME);
    ws.sql.prepare("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES(?,'t_other1','blocks')").run(task.id);
    ws.sql.exec("INSERT INTO duties(id,title,rrule,dtstart,created_at,updated_at) VALUES('d_example','Duty','FREQ=WEEKLY','2026-10-05T12:00:00Z','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')");
    ws.sql.prepare("UPDATE tasks SET project_id='p_comp01',task_type='plan',duty_id='d_example',occurrence_at='2026-10-05T12:00:00Z' WHERE id=?").run(task.id);
    const before = await ws.engine.getEntitySnapshot(key(task.id));
    const result = await ws.engine.applyChanges(input(task.id, before.version!.revision, before.structuralRevision));
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      after: { row: { status: 'done', project_id: 'p_comp01', task_type: 'plan', duty_id: 'd_example', occurrence_at: '2026-10-05T12:00:00Z' } },
    });
    expect(await ws.engine.getTaskLinks(task.id)).toHaveLength(1);
    expect(await ws.engine.listAllTasks()).toHaveLength(2);
  } finally {
    ws.close();
  }
});

it('blocks completion while open subtasks exist and succeeds once subtasks are done', async () => {
  const { ws, task } = await setup();
  try {
    ws.sql.prepare("INSERT INTO tasks(id,title,status,parent_id,created_at,updated_at) VALUES('t_child1','Child','pending',?,?,?)").run(task.id, SEED_TIME, SEED_TIME);
    const blocked = await ws.engine.getEntitySnapshot(key(task.id));
    await expect(ws.engine.applyChanges(input(task.id, blocked.version!.revision, blocked.structuralRevision))).rejects.toMatchObject({
      detail: { code: 'invalid_transition', message: expect.stringContaining('open subtask') },
    });
    ws.sql.prepare("UPDATE tasks SET status='done' WHERE id='t_child1'").run();
    const ready = await ws.engine.getEntitySnapshot(key(task.id));
    const result = await ws.engine.applyChanges(input(task.id, ready.version!.revision, ready.structuralRevision, 'c_complete2'));
    expect(result.changes[0]).toMatchObject({ after: { row: { status: 'done' } } });
  } finally {
    ws.close();
  }
});

it('returns original completion after lost response, subsequent changes and deletion', async () => {
  const { ws, task, envelope } = await setup();
  try {
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.prepare("UPDATE tasks SET status='pending',notes='Reopened' WHERE id=?").run(task.id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    ws.sql.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    expect(await ws.engine.listAllTasks()).toEqual([]);
    await expect(ws.engine.applyChanges({ ...envelope, reason: 'Different' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally {
    ws.close();
  }
});

it.each(['task-edit', 'phantom', 'identical'] as const)('guards competing write (%s)', async race => {
  const { ws, task, envelope } = await setup();
  try {
    let winner: unknown;
    if (race === 'identical') winner = await ws.engine.applyChanges(envelope);
    else if (race === 'task-edit') ws.sql.prepare("UPDATE tasks SET notes='Winner' WHERE id=?").run(task.id);
    else ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_phantom','Unrelated phantom','pending',?,?)").run(SEED_TIME, SEED_TIME);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
      expect(await ws.engine.listAllTasks()).toHaveLength(1);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: race === 'task-edit' ? 'revision_conflict' : 'structural_conflict' },
      });
      expect((await ws.engine.getTask(task.id))?.status).toBe('pending');
      for (const table of ['command_receipts', 'command_audit']) {
        expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
    }
  } finally {
    ws.close();
  }
});

it.each([2, 3])('rolls back task, ledgers, receipt and audit after late failure %s', async failOnWrite => {
  const { ws, task, snapshot, envelope } = await setup();
  try {
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'storage_unavailable' } });
    expect(await ws.engine.getEntitySnapshot(key(task.id))).toEqual(snapshot);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it('requires pending status and retains replay even when now done', async () => {
  const { ws, task, envelope } = await setup();
  try {
    const result = await ws.engine.applyChanges(envelope);
    expect(await ws.engine.applyChanges(envelope)).toEqual(result);
    const current = await ws.engine.getEntitySnapshot(key(task.id));
    await expect(ws.engine.applyChanges(input(task.id, current.version!.revision, current.structuralRevision, 'c_again001'))).rejects.toMatchObject({
      detail: { code: 'invalid_transition', currentEntity: current },
    });
    expect(await ws.engine.listAllTasks()).toHaveLength(1);
  } finally {
    ws.close();
  }
});

it.each(['entity', 'workspace'] as const)('rejects revision exhaustion (%s) before partial completion', async kind => {
  const { ws, task } = await setup();
  try {
    if (kind === 'entity') ws.sql.prepare("UPDATE entity_versions SET revision=9007199254740991 WHERE entity='task' AND entity_key=?").run(task.id);
    else ws.sql.exec('UPDATE workspace_versions SET structural_revision=9007199254740991');
    const current = await ws.engine.getEntitySnapshot(key(task.id));
    await expect(ws.engine.applyChanges(input(task.id, current.version!.revision, current.structuralRevision))).rejects.toMatchObject({
      detail: { code: 'revision_exhausted', retryable: false },
    });
    expect((await ws.engine.getTask(task.id))?.status).toBe('pending');
  } finally {
    ws.close();
  }
});

it('shares completion results and structured errors over REST/MCP', async () => {
  const { ws, envelope, task } = await setup();
  try {
    const req = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
    const response = (await handleCommandRequest(req, new URL(req.url), ws.engine))!;
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
    const stale = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify({ ...envelope, commandId: 'c_stale001' }) });
    const rejected = (await handleCommandRequest(stale, new URL(stale.url), ws.engine))!;
    expect(rejected.status).toBe(409);
    expect(parseFoundationErrorEnvelope(await rejected.json()).ok).toBe(true);
    expect((await ws.engine.getTask(task.id))?.status).toBe('done');
  } finally {
    ws.close();
  }
});

it.each([
  { successor: { id: 't_successor' } },
  { successor: { id: 't_successor', clientRef: 'next' } },
  { completedAt: '2026-10-01T12:00:00Z' },
  { expectedStructuralRevision: undefined },
])('rejects non-null successor, incomplete, or managed completion input', patch => {
  expect(
    parseCommandEnvelope({
      contractVersion: 2,
      commandId: 'c_complete1',
      actor: 'user',
      commands: [{ kind: 'task.complete', id: 't_first1', expectedRevision: 1, expectedStructuralRevision: 1, successor: null, ...patch }],
    }).ok,
  ).toBe(false);
});
