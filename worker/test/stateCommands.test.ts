import { expect, it, describe } from 'vitest';
import { parseCommandEnvelope, parseChangesResult, parseChangesPreview } from '@shared/wire/commands';
import { parseEntityReadKey } from '@shared/wire/versions';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { COMMAND_TOOLS, handleCommandRequest } from '../src/commands';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const SEED_TIME = '2026-10-01T00:00:00Z';

function input(kind: string, id: string, expectedRevision = 1, fields: object = {}, commandId = 'c_state01') {
  const parsed = parseCommandEnvelope({ contractVersion: 2, commandId, actor: 'user', commands: [{ kind, id, expectedRevision, ...fields }] });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

function key(entity: 'task' | 'project', id: string) {
  const parsed = parseEntityReadKey({ entity, id });
  if (!parsed.ok) throw new Error();
  return parsed.value;
}

async function setup() {
  const ws = createTestWorkspace();
  ws.sql.prepare(
    "INSERT INTO projects(id,title,notes,kickoff_note,status,created_at,updated_at) VALUES('p_state1','Project','Project notes','Project kickoff','active',?,?)",
  ).run(SEED_TIME, SEED_TIME);
  ws.sql.prepare(
    "INSERT INTO tasks(id,title,notes,project_id,due_date,due_all_day,kickoff_note,status,created_at,updated_at) VALUES('t_state1','Task','Task notes','p_state1','2026-10-05T12:00:00Z',1,'Task kickoff','pending',?,?)",
  ).run(SEED_TIME, SEED_TIME);
  const project = (await ws.engine.getProject('p_state1'))!;
  const task = (await ws.engine.getTask('t_state1'))!;
  return { ws, task, project };
}

const focus = { focusedUntil: '2026-10-05T11:22:59.123-07:00' };

describe('guarded state', () => {
  it('previews without writes and atomically moves between focus and deferral with precise diffs', async () => {
    const { ws, task } = await setup();
    try {
      const envelope = input('task.focus.set', task.id, 1, focus);
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview).toMatchObject({
        requiredStatements: 4,
        changes: [{ before: { revision: 1, row: { focused_until: null } }, after: { revision: 2, row: { focused_until: '2026-10-05T18:22:00Z' } } }],
      });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 0 });
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      const deferred = await ws.engine.applyChanges(input('task.defer.set', task.id, 2, { defer: { kind: 'until', until: '2026-10-06T10:00:39+02:00' } }, 'c_defer01'));
      expect(deferred).toMatchObject({
        changes: [{ before: { revision: 2 }, after: { revision: 3, row: { defer_kind: 'until', defer_until: '2026-10-06T08:00:00Z', focused_until: null } } }],
      });
      const focused = await ws.engine.applyChanges(input('task.focus.set', task.id, 3, focus, 'c_focus02'));
      expect(focused).toMatchObject({
        changes: [{ after: { revision: 4, row: { defer_kind: 'none', defer_until: null, focused_until: '2026-10-05T18:22:00Z' } } }],
      });
      const after = (await ws.engine.getEntitySnapshot(key('task', task.id))).row!;
      const preserved = (row: object) => Object.fromEntries(Object.entries(row).filter(([name]) => !['updated_at', 'defer_kind', 'defer_until', 'focused_until'].includes(name)));
      expect(preserved(after)).toEqual(preserved(task));
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 3 });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get()).toMatchObject({ n: 3 });
    } finally {
      ws.close();
    }
  });

  it('archives/reopens project without changing tasks, links, membership or content', async () => {
    const { ws, task, project } = await setup();
    try {
      ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_other1','Other','pending',?,?)").run(SEED_TIME, SEED_TIME);
      ws.sql.prepare("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES(?,'t_other1','related')").run(task.id);
      const beforeTask = await ws.engine.getEntitySnapshot(key('task', task.id));
      const links = await ws.engine.listAllLinks();
      await ws.engine.applyChanges(input('project.archive', project.id));
      const archived = await ws.engine.getEntitySnapshot(key('project', project.id));
      expect(archived).toMatchObject({ version: { revision: 2 }, row: { status: 'archived', title: project.title, notes: project.notes, kickoff_note: project.kickoff_note } });
      await ws.engine.applyChanges(input('project.reopen', project.id, 2, {}, 'c_project2'));
      expect((await ws.engine.getEntitySnapshot(key('project', project.id))).row?.status).toBe('active');
      const afterTask = await ws.engine.getEntitySnapshot(key('task', task.id));
      expect(afterTask.row).toEqual(beforeTask.row);
      expect(afterTask.version).toEqual(beforeTask.version);
      expect(await ws.engine.listAllLinks()).toEqual(links);
    } finally {
      ws.close();
    }
  });
});

it('clear focus retains deferral; clear deferral retains focus; someday removes old until; reopen clears attention', async () => {
  const { ws, task } = await setup();
  try {
    await ws.engine.callMcpTool('defer_task', { task_id: task.id, kind: 'until', until: '2026-10-07T10:00:00Z' });
    expect(await ws.engine.applyChanges(input('task.focus.set', task.id, 2, { focusedUntil: null }))).toMatchObject({
      changes: [{ after: { row: { defer_kind: 'until', defer_until: '2026-10-07T10:00:00Z' } } }],
    });
    await ws.engine.applyChanges(input('task.defer.set', task.id, 3, { defer: { kind: 'someday' } }, 'c_someday'));
    expect((await ws.engine.getTask(task.id))?.defer_until).toBeNull();
    await ws.engine.applyChanges(input('task.reopen', task.id, 4, {}, 'c_reopen1'));
    expect(await ws.engine.getTask(task.id)).toMatchObject({ status: 'pending', defer_kind: 'none', focused_until: null });
    await ws.engine.applyChanges(input('task.focus.set', task.id, 5, focus, 'c_focus03'));
    await ws.engine.applyChanges(input('task.defer.set', task.id, 6, { defer: { kind: 'none' } }, 'c_clear01'));
    expect((await ws.engine.getTask(task.id))?.focused_until).toBe('2026-10-05T18:22:00Z');
  } finally {
    ws.close();
  }
});

it('reopens a completed task back to pending while preserving its due date', async () => {
  const { ws, task } = await setup();
  try {
    await ws.engine.callMcpTool('complete_task', { task_id: task.id });
    expect((await ws.engine.getTask(task.id))?.status).toBe('done');
    await ws.engine.applyChanges(input('task.reopen', task.id, 2));
    expect(await ws.engine.listAllTasks()).toHaveLength(1);
    expect(await ws.engine.getTask(task.id)).toMatchObject({ status: 'pending', due_date: task.due_date, due_all_day: task.due_all_day });
  } finally {
    ws.close();
  }
});

it.each([
  ['task.focus.set', focus, 'done'],
  ['task.focus.set', { focusedUntil: null }, 'done'],
  ['task.defer.set', { defer: { kind: 'none' } }, 'done'],
  ['task.defer.set', { defer: { kind: 'someday' } }, 'done'],
  ['task.reopen', {}, 'pending'],
  ['project.archive', {}, 'archived'],
  ['project.reopen', {}, 'active'],
])('rejects invalid %s transition from %s without a receipt', async (kind, fields, status) => {
  const { ws, task, project } = await setup();
  try {
    const entity = kind.startsWith('task.') ? 'task' : 'project';
    const id = entity === 'task' ? task.id : project.id;
    if (status === 'done' || status === 'archived') {
      ws.sql.prepare(`UPDATE ${entity === 'task' ? 'tasks' : 'projects'} SET status=? WHERE id=?`).run(status, id);
    }
    const before = await ws.engine.getEntitySnapshot(key(entity, id));
    await expect(ws.engine.applyChanges(input(kind, id, before.version!.revision, fields))).rejects.toMatchObject({
      status: 409,
      detail: { code: 'invalid_transition', retryable: false, currentEntity: before },
    });
    expect(await ws.engine.getEntitySnapshot(key(entity, id))).toEqual(before);
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

it.each(['task.focus.set', 'project.archive'] as const)('returns original %s after lost response, later edits and deletion', async kind => {
  const { ws, task, project } = await setup();
  try {
    const entity = kind.startsWith('task.') ? 'task' : 'project';
    const id = entity === 'task' ? task.id : project.id;
    const envelope = input(kind, id, 1, entity === 'task' ? focus : {});
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.prepare(`UPDATE ${entity === 'task' ? 'tasks' : 'projects'} SET notes='Later' WHERE id=?`).run(id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    if (entity === 'project') ws.sql.prepare('UPDATE tasks SET project_id=NULL WHERE project_id=?').run(id);
    ws.sql.prepare(`DELETE FROM ${entity === 'task' ? 'tasks' : 'projects'} WHERE id=?`).run(id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    await expect(ws.engine.applyChanges(input(kind, id, 2, entity === 'task' ? focus : {}))).rejects.toMatchObject({
      detail: { code: 'command_id_conflict' },
    });
  } finally {
    ws.close();
  }
});

it.each(['complete', 'delete', 'identical', 'unrelated'] as const)('handles competing writes (%s)', async race => {
  const { ws, task, project } = await setup();
  try {
    const envelope = input('task.defer.set', task.id, 1, { defer: { kind: 'someday' } });
    let winner: unknown;
    if (race === 'complete') ws.sql.prepare("UPDATE tasks SET status='done' WHERE id=?").run(task.id);
    else if (race === 'delete') ws.sql.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
    else if (race === 'identical') winner = await ws.engine.applyChanges(envelope);
    else ws.sql.prepare("UPDATE projects SET notes='Unrelated' WHERE id=?").run(project.id);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else if (race === 'unrelated') {
      expect(parseChangesResult(await ws.engine.applyChanges(envelope)).ok).toBe(true);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: 'revision_conflict', currentEntity: { version: { revision: 2 } } },
      });
      for (const table of ['command_receipts', 'command_audit']) {
        expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
    }
  } finally {
    ws.close();
  }
});

it.each([2, 3])('rolls back state/version/receipt/audit on late failure %s', async failOnWrite => {
  const { ws, task } = await setup();
  try {
    const before = await ws.engine.getEntitySnapshot(key('task', task.id));
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(input('task.focus.set', task.id, 1, focus))).rejects.toMatchObject({
      detail: { code: 'storage_unavailable' },
    });
    expect(await ws.engine.getEntitySnapshot(key('task', task.id))).toEqual(before);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it.each(['entity', 'workspace'] as const)('classifies exhaustion (%s) as durable', async which => {
  const { ws, task } = await setup();
  try {
    ws.sql.exec(
      which === 'entity'
        ? "UPDATE entity_versions SET revision=9007199254740991 WHERE entity='task'"
        : 'UPDATE workspace_versions SET structural_revision=9007199254740991',
    );
    await expect(ws.engine.applyChanges(input('task.focus.set', task.id, which === 'entity' ? Number.MAX_SAFE_INTEGER : 1, focus))).rejects.toMatchObject({
      detail: { code: 'revision_exhausted', retryable: false },
    });
    expect((await ws.engine.getTask(task.id))?.focused_until).toBeNull();
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

it('shares state contracts over REST/MCP, including parsed invalid-transition errors', async () => {
  const { ws, task } = await setup();
  try {
    const envelope = input('task.defer.set', task.id, 1, { defer: { kind: 'someday' } });
    const request = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
    const response = (await handleCommandRequest(request, new URL(request.url), ws.engine))!;
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
    const reopen = new Request('https://test/api/v2/changes', {
      method: 'POST',
      body: JSON.stringify(input('project.reopen', (await ws.engine.getProject(task.project_id!))!.id)),
    });
    const rejected = (await handleCommandRequest(reopen, new URL(reopen.url), ws.engine))!;
    expect(rejected.status).toBe(409);
    expect(parseFoundationErrorEnvelope(await rejected.json()).ok).toBe(true);
    const variants = COMMAND_TOOLS.find(tool => tool.name === 'apply_changes')!.inputSchema.properties.commands.items.oneOf;
    expect(variants.map(schema => schema.properties.kind.const)).toEqual(
      expect.arrayContaining(['task.focus.set', 'task.defer.set', 'task.reopen', 'project.archive', 'project.reopen']),
    );
  } finally {
    ws.close();
  }
});

it.each([
  ['task.focus.set', { focusedUntil: '2026-10-05' }],
  ['task.focus.set', { focusedUntil: undefined }],
  ['task.defer.set', { defer: { kind: 'until' } }],
  ['task.defer.set', { defer: { kind: 'none', until: null } }],
  ['task.defer.set', { defer: { kind: 'someday', focusedUntil: null } }],
  ['task.reopen', { status: 'pending' }],
  ['project.archive', { values: { status: 'archived' } }],
])('rejects invalid/managed %s input', (kind, fields) => {
  expect(
    parseCommandEnvelope({
      contractVersion: 2,
      commandId: 'c_state01',
      actor: 'user',
      commands: [{ kind, id: kind.startsWith('task.') ? 't_first1' : 'p_first1', expectedRevision: 1, ...fields }],
    }).ok,
  ).toBe(false);
});

it('canonicalizes equivalent focus offsets/seconds before replay hashing', async () => {
  const { ws, task } = await setup();
  try {
    const first = await ws.engine.applyChanges(input('task.focus.set', task.id, 1, focus));
    expect(await ws.engine.applyChanges(input('task.focus.set', task.id, 1, { focusedUntil: '2026-10-05T18:22:01Z' }))).toEqual(first);
  } finally {
    ws.close();
  }
});

it.each(['0001-01-01T00:00:00Z', '0099-12-31T23:59:00Z', '0100-01-01T00:00:00+01:00'])('rejects scheduling outside row range at boundary: %s', instant => {
  for (const [kind, fields] of [['task.focus.set', { focusedUntil: instant }], ['task.defer.set', { defer: { kind: 'until', until: instant } }]] as const) {
    expect(parseCommandEnvelope({ contractVersion: 2, commandId: 'c_state01', actor: 'user', commands: [{ kind, id: 't_first1', expectedRevision: 1, ...fields }] }).ok).toBe(false);
  }
});

it.each(['0100-01-01T00:00:00Z', '9999-12-31T23:59:00Z'])('stores accepted scheduling boundary: %s', async instant => {
  const { ws, task } = await setup();
  try {
    const focused = await ws.engine.applyChanges(input('task.focus.set', task.id, 1, { focusedUntil: instant }));
    expect(parseChangesResult(focused).ok).toBe(true);
    const deferred = await ws.engine.applyChanges(input('task.defer.set', task.id, 2, { defer: { kind: 'until', until: instant } }, 'c_range01'));
    expect(parseChangesResult(deferred).ok).toBe(true);
    expect((await ws.engine.getTask(task.id))?.defer_until).toBe(instant);
  } finally {
    ws.close();
  }
});
