import { describe, it, expect } from 'vitest';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseEntityReadKey } from '@shared/wire/versions';
import { handleCommandRequest } from '../src/commands';
import { presentRows } from '../src/present';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const SEED_TIME = '2026-10-01T00:00:00Z';

function key(entity: 'task' | 'project', id: string) {
  const p = parseEntityReadKey({ entity, id });
  if (!p.ok) throw new Error();
  return p.value;
}

function input(kind: string, id: string, revision: number, fields: object, commandId = 'c_fields01') {
  const p = parseCommandEnvelope({ contractVersion: 2, commandId, actor: 'user', commands: [{ kind, id, expectedRevision: revision, ...fields }] });
  if (!p.ok) throw new Error(JSON.stringify(p.error));
  return p.value;
}

async function setup() {
  const ws = createTestWorkspace();
  ws.sql.prepare("INSERT INTO projects(id,title,status,created_at,updated_at) VALUES('p_field1','Project','active',?,?)").run(SEED_TIME, SEED_TIME);
  ws.sql.prepare(
    "INSERT INTO tasks(id,title,notes,due_date,due_all_day,status,created_at,updated_at) VALUES('t_field1','Task','Context','2026-10-05T12:00:00Z',1,'pending',?,?)",
  ).run(SEED_TIME, SEED_TIME);
  const project = (await ws.engine.getProject('p_field1'))!;
  const task = (await ws.engine.getTask('t_field1'))!;
  return { ws, task, project };
}

const dueTarget = { values: { dueDate: '2026-10-12', dueAllDay: true } };

describe('task field commands', () => {
  it('assigns/clears project with coherent guards while preserving other fields', async () => {
    const { ws, task, project } = await setup();
    try {
      const before = await ws.engine.getEntitySnapshot(key('task', task.id));
      const projectBefore = await ws.engine.getEntitySnapshot(key('project', project.id));
      const envelope = input('task.project.set', task.id, 1, { expectedStructuralRevision: before.structuralRevision, project: { id: project.id, expectedRevision: 1 } });
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.requiredStatements).toBe(7);
      expect(await ws.engine.getEntitySnapshot(key('task', task.id))).toEqual(before);
      const result = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result).toMatchObject({ changes: [{ before: { row: task, revision: 1 }, after: { revision: 2, row: { project_id: project.id } } }] });
      expect((await ws.engine.getEntitySnapshot(key('project', project.id))).version).toEqual(projectBefore.version);
      const assigned = await ws.engine.getEntitySnapshot(key('task', task.id));
      const clear = input('task.project.set', task.id, 2, { expectedStructuralRevision: assigned.structuralRevision, project: null }, 'c_clear01');
      expect((await ws.engine.previewChanges(clear)).requiredStatements).toBe(5);
      await ws.engine.applyChanges(clear);
      const after = await ws.engine.getTask(task.id);
      const omit = (row: object) => Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'updated_at'));
      expect(omit(after!)).toEqual(omit(task));
    } finally {
      ws.close();
    }
  });

  it('changes type and due target without altering content, status or attention', async () => {
    const { ws, task } = await setup();
    try {
      await ws.engine.applyChanges(input('task.focus.set', task.id, 1, { focusedUntil: '2026-10-14T10:00:00Z' }, 'c_focus01'));
      const before = await ws.engine.getEntitySnapshot(key('task', task.id));
      const typed = await ws.engine.applyChanges(input('task.type.set', task.id, 2, { taskType: 'plan' }));
      expect(parseChangesResult(typed).ok).toBe(true);
      const changed = await ws.engine.applyChanges(input('task.due.set', task.id, 3, dueTarget, 'c_due0001'));
      expect(parseChangesResult(changed).ok).toBe(true);
      expect(changed).toMatchObject({
        changes: [{
          after: {
            row: {
              due_date: '2026-10-12T12:00:00Z',
              due_all_day: true,
              task_type: 'plan',
              focused_until: before.row!.focused_until,
              status: 'pending',
              notes: 'Context',
            },
            revision: 4,
          },
        }],
      });
      const cleared = await ws.engine.applyChanges(input('task.due.set', task.id, 4, { values: { dueDate: null, dueAllDay: null } }, 'c_clear02'));
      expect(cleared).toMatchObject({ changes: [{ after: { row: { due_date: null, due_all_day: null } } }] });
    } finally {
      ws.close();
    }
  });
});

it.each(['timed', 'ambiguous'] as const)('stores explicit %s target date classification', async kind => {
  const { ws, task } = await setup();
  try {
    const result = await ws.engine.applyChanges(
      input('task.due.set', task.id, 1, { values: { dueDate: '2026-10-06T13:22:59-07:00', dueAllDay: kind === 'timed' ? false : null } }),
    );
    expect(result).toMatchObject({ changes: [{ after: { row: { due_date: '2026-10-06T20:22:00Z', due_all_day: kind === 'timed' ? false : null } } }] });
  } finally {
    ws.close();
  }
});

it('keeps a done task done, refuses it an archived project and lets one already there change', async () => {
  const { ws, task, project } = await setup();
  try {
    ws.sql.prepare("UPDATE tasks SET status='done' WHERE id=?").run(task.id);
    ws.sql.prepare("UPDATE projects SET status='archived' WHERE id=?").run(project.id);
    const move = async (revision: number) => input('task.project.set', task.id, revision, {
      expectedStructuralRevision: (await ws.engine.getEntitySnapshot(key('task', task.id))).structuralRevision, project: { id: project.id, expectedRevision: 2 },
    });
    await expect(ws.engine.applyChanges(await move(2))).rejects.toMatchObject({ detail: { code: 'invalid_transition', path: ['commands', '0', 'project'], currentEntity: { id: project.id } } });
    ws.sql.prepare('UPDATE tasks SET project_id=? WHERE id=?').run(project.id, task.id);
    await ws.engine.applyChanges(input('task.type.set', task.id, 3, { taskType: 'plan' }, 'c_type002'));
    await ws.engine.applyChanges(input('task.due.set', task.id, 4, dueTarget, 'c_dates02'));
    expect(await ws.engine.getTask(task.id)).toMatchObject({ status: 'done', project_id: project.id, task_type: 'plan' });
    expect((await ws.engine.getProject(project.id))?.status).toBe('archived');
  } finally {
    ws.close();
  }
});

it.each(['stale', 'deleted', 'missing'] as const)('reports selected project conflict (%s) with its snapshot', async kind => {
  const { ws, task, project } = await setup();
  try {
    if (kind === 'stale') ws.sql.prepare("UPDATE projects SET notes='Winner' WHERE id=?").run(project.id);
    if (kind === 'deleted') ws.sql.prepare('DELETE FROM projects WHERE id=?').run(project.id);
    const current = await ws.engine.getEntitySnapshot(key('task', task.id));
    const id = kind === 'missing' ? 'p_missing' : project.id;
    await expect(
      ws.engine.applyChanges(input('task.project.set', task.id, 1, { expectedStructuralRevision: current.structuralRevision, project: { id, expectedRevision: 1 } })),
    ).rejects.toMatchObject({ detail: { code: 'revision_conflict', currentEntity: { entity: 'project', id }, expectedRevision: 1 } });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
  } finally {
    ws.close();
  }
});

it.each(['task-edit', 'project-edit', 'project-delete', 'phantom', 'identical'] as const)('handles competing membership write (%s)', async race => {
  const { ws, task, project } = await setup();
  try {
    const before = await ws.engine.getEntitySnapshot(key('task', task.id));
    const envelope = input('task.project.set', task.id, 1, { expectedStructuralRevision: before.structuralRevision, project: { id: project.id, expectedRevision: 1 } });
    let winner: unknown;
    if (race === 'task-edit') ws.sql.prepare("UPDATE tasks SET notes='Winner' WHERE id=?").run(task.id);
    else if (race === 'project-edit') ws.sql.prepare("UPDATE projects SET notes='Winner' WHERE id=?").run(project.id);
    else if (race === 'project-delete') ws.sql.prepare('DELETE FROM projects WHERE id=?').run(project.id);
    else if (race === 'phantom') ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_phantom','Phantom','pending',?,?)").run(SEED_TIME, SEED_TIME);
    else winner = await ws.engine.applyChanges(envelope);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: race === 'task-edit' ? 'revision_conflict' : 'structural_conflict' },
      });
      expect((await ws.engine.getTask(task.id))?.project_id).toBeNull();
      expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it.each(['task.type.set', 'task.due.set'] as const)('allows unrelated writes for %s but rejects task conflicts', async kind => {
  const { ws, task, project } = await setup();
  try {
    const fields = kind === 'task.type.set' ? { taskType: 'plan' } : dueTarget;
    ws.sql.prepare("UPDATE projects SET notes='Unrelated' WHERE id=?").run(project.id);
    expect(parseChangesResult(await ws.engine.applyChanges(input(kind, task.id, 1, fields))).ok).toBe(true);
    ws.sql.prepare("UPDATE tasks SET notes='Winner' WHERE id=?").run(task.id);
    await expect(ws.engine.applyChanges(input(kind, task.id, 2, fields, 'c_race002'))).rejects.toMatchObject({
      detail: { code: 'revision_conflict' },
    });
  } finally {
    ws.close();
  }
});

it.each(['task.project.set', 'task.type.set', 'task.due.set'] as const)('replays %s after lost response, edits and deletion', async kind => {
  const { ws, task, project } = await setup();
  try {
    const current = await ws.engine.getEntitySnapshot(key('task', task.id));
    const fields =
      kind === 'task.project.set'
        ? { expectedStructuralRevision: current.structuralRevision, project: { id: project.id, expectedRevision: 1 } }
        : kind === 'task.type.set'
          ? { taskType: 'plan' }
          : dueTarget;
    const envelope = input(kind, task.id, 1, fields);
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.prepare("UPDATE tasks SET notes='Later' WHERE id=?").run(task.id);
    ws.sql.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
  } finally {
    ws.close();
  }
});

it.each([2, 3])('rolls back membership and ledgers/audit on late failure %s', async failOnWrite => {
  const { ws, task, project } = await setup();
  try {
    const before = await ws.engine.getEntitySnapshot(key('task', task.id));
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(
      ws.engine.applyChanges(input('task.project.set', task.id, 1, { expectedStructuralRevision: before.structuralRevision, project: { id: project.id, expectedRevision: 1 } })),
    ).rejects.toMatchObject({ detail: { code: 'storage_unavailable' } });
    expect(await ws.engine.getEntitySnapshot(key('task', task.id))).toEqual(before);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it('uses REST/MCP shared field contract and parsed diffs', async () => {
  const { ws, task } = await setup();
  try {
    const envelope = input('task.due.set', task.id, 1, dueTarget);
    const req = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
    const r = (await handleCommandRequest(req, new URL(req.url), ws.engine))!;
    expect(r.status).toBe(200);
    const result = await r.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: presentRows(result) } });
  } finally {
    ws.close();
  }
});

describe('task.due.set', () => {
  it('writes only the target date, leaving everything else alone', async () => {
    const { ws, task } = await setup();
    try {
      const set = await ws.engine.applyChanges(input('task.due.set', task.id, 1, { values: { dueDate: '2026-10-12', dueAllDay: true } }, 'c_due0001'));
      expect(parseChangesResult(set).ok).toBe(true);
      expect(set).toMatchObject({ changes: [{ after: { revision: 2, row: { due_date: '2026-10-12T12:00:00Z', due_all_day: true, notes: 'Context' } } }] });
      const plain = (await ws.engine.callMcpTool('add_task', { title: 'Plain' })) as { id: string };
      const timed = await ws.engine.applyChanges(input('task.due.set', plain.id, 1, { values: { dueDate: '2026-10-12T15:30:00Z', dueAllDay: false } }, 'c_due0002'));
      expect(timed).toMatchObject({ changes: [{ after: { row: { due_date: '2026-10-12T15:30:00Z', due_all_day: false } } }] });
      const cleared = await ws.engine.applyChanges(input('task.due.set', plain.id, 2, { values: { dueDate: null, dueAllDay: null } }, 'c_due0003'));
      expect(cleared).toMatchObject({ changes: [{ after: { row: { due_date: null, due_all_day: null } } }] });
    } finally {
      ws.close();
    }
  });

  it('rejects recurrence, half-cleared, out-of-range, and extra fields at boundary', () => {
    const bad = (values: object) =>
      parseCommandEnvelope({ contractVersion: 2, commandId: 'c_due0004', actor: 'user', commands: [{ kind: 'task.due.set', id: 't_first1', expectedRevision: 1, values }] }).ok;
    expect(bad({ dueDate: '2026-10-12', dueAllDay: true, recurrence: null })).toBe(false);
    expect(bad({ dueDate: null, dueAllDay: true })).toBe(false);
    expect(bad({ dueDate: '0099-12-31', dueAllDay: true })).toBe(false);
    expect(bad({ dueDate: '0100-01-01T00:00:00+01:00', dueAllDay: false })).toBe(false);
    expect(bad({ dueDate: '2026-10-05', dueAllDay: true, deadline: null })).toBe(false);
    expect(bad({ dueDate: '2026-10-12', dueAllDay: true })).toBe(true);
  });
});
