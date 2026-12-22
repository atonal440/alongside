import { describe, expect, it } from 'vitest';
import { parseCommandEnvelope, parseChangesResult, parseChangesPreview } from '@shared/wire/commands';
import { createTestWorkspace } from './helpers/testWorkspace';

const SEED_TIME = '2026-10-01T00:00:00Z';

function envelope(commands: unknown[], structural: number, id = 'c_life001') {
  const parsed = parseCommandEnvelope({ contractVersion: 2, actor: 'user', commandId: id, expectedStructuralRevision: structural, commands });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

async function setup() {
  const ws = createTestWorkspace();
  ws.sql.prepare("INSERT INTO projects(id,title,status,created_at,updated_at) VALUES('p_life01','Project','active',?,?)").run(SEED_TIME, SEED_TIME);
  ws.sql.prepare("INSERT INTO tasks(id,title,project_id,status,created_at,updated_at) VALUES('t_life01','Target','p_life01','pending',?,?)").run(SEED_TIME, SEED_TIME);
  ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_life02','Other','pending',?,?)").run(SEED_TIME, SEED_TIME);
  ws.sql.prepare("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_life01','t_life02','blocks')").run();
  const project = (await ws.engine.getProject('p_life01'))!;
  const task = (await ws.engine.getTask('t_life01'))!;
  const other = (await ws.engine.getTask('t_life02'))!;
  return { ws, project, task, other, structural: 4 };
}

describe('compound lifecycle batches', () => {
  it('completes work plus unrelated edits atomically with one receipt', async () => {
    const { ws, task, other, structural } = await setup();
    try {
      const input = envelope(
        [
          { kind: 'task.complete', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural, successor: null },
          { kind: 'task.content.set', id: other.id, expectedRevision: 1, values: { title: 'Edited', notes: null, kickoffNote: null, sessionLog: null } },
        ],
        structural,
      );
      const preview = await ws.engine.previewChanges(input);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.changeGroups).toEqual([1, 1]);
      expect((await ws.engine.getTask(task.id))?.status).toBe('pending');
      const result = await ws.engine.applyChanges(input);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changeGroups).toEqual([1, 1]);
      expect(result.changes[0]).toMatchObject({ after: { row: { status: 'done' } } });
      expect(result.changes[1]).toMatchObject({ after: { row: { title: 'Edited' } } });
      ws.sql.prepare('DELETE FROM tasks WHERE id=?').run(other.id);
      expect(await ws.engine.applyChanges(input)).toEqual(result);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    } finally {
      ws.close();
    }
  });

  it('deletes a task with link cascades and changes a surviving task atomically', async () => {
    const { ws, task, other, structural } = await setup();
    try {
      const input = envelope(
        [
          { kind: 'task.delete', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural },
          { kind: 'task.type.set', id: other.id, expectedRevision: 1, taskType: 'plan' },
        ],
        structural,
      );
      const result = await ws.engine.applyChanges(input);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changeGroups).toEqual([2, 1]);
      expect(result.changes.slice(0, 2).every(change => 'deleted' in change.after)).toBe(true);
      expect((await ws.engine.getTask(other.id))?.task_type).toBe('plan');
      expect(await ws.engine.listAllLinks()).toEqual([]);
      expect(await ws.engine.applyChanges(input)).toEqual(result);
    } finally {
      ws.close();
    }
  });

  it('detaches project members while preserving unrelated field intent', async () => {
    const { ws, project, task, other, structural } = await setup();
    try {
      const input = envelope(
        [
          { kind: 'project.delete', id: project.id, expectedRevision: 1, expectedStructuralRevision: structural, affected: [{ entity: 'task', id: task.id, expectedRevision: 1 }] },
          { kind: 'task.type.set', id: other.id, expectedRevision: 1, taskType: 'plan' },
        ],
        structural,
      );
      const result = await ws.engine.applyChanges(input);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(result.changeGroups).toEqual([2, 1]);
      expect((await ws.engine.getTask(task.id))?.project_id).toBeNull();
      expect(await ws.engine.listAllLinks()).toHaveLength(1);
      expect((await ws.engine.getTask(other.id))?.task_type).toBe('plan');
    } finally {
      ws.close();
    }
  });
});

it('allows explicitly removed cascade edges without double-writing their identity', async () => {
  const { ws, task, other, structural } = await setup();
  try {
    const input = envelope(
      [
        { kind: 'link.remove', from: task.id, to: other.id, linkType: 'blocks', expectedRevision: 1, expectedStructuralRevision: structural },
        { kind: 'task.delete', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural },
      ],
      structural,
    );
    const result = await ws.engine.applyChanges(input);
    expect(result.changeGroups).toEqual([1, 1]);
    expect(result.changes).toHaveLength(2);
    expect(parseChangesResult(result).ok).toBe(true);
    expect(ws.sql.prepare("SELECT revision FROM entity_versions WHERE entity='link'").all()).toEqual([{ revision: 2 }]);
  } finally {
    ws.close();
  }
});

it('rejects overlapping derived writes before any mutation', async () => {
  const { ws, project, task, structural } = await setup();
  try {
    const input = envelope(
      [
        { kind: 'task.type.set', id: task.id, expectedRevision: 1, taskType: 'plan' },
        { kind: 'project.delete', id: project.id, expectedRevision: 1, expectedStructuralRevision: structural, affected: [{ entity: 'task', id: task.id, expectedRevision: 2 }] },
      ],
      structural,
    );
    await expect(ws.engine.applyChanges(input)).rejects.toMatchObject({ detail: { code: 'invalid_input', path: ['commands', '1'] } });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
    expect((await ws.engine.getTask(task.id))?.project_id).toBe(project.id);
    expect((await ws.engine.getTask(task.id))?.task_type).toBe('action');
  } finally {
    ws.close();
  }
});

it.each(['phantom', 'identical', 'failure'] as const)('keeps compound lifecycle effects atomic under %s', async race => {
  const { ws, task, other, structural } = await setup();
  try {
    const input = envelope(
      [
        { kind: 'task.delete', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural },
        { kind: 'task.type.set', id: other.id, expectedRevision: 1, taskType: 'plan' },
      ],
      structural,
    );
    let winner: unknown;
    if (race === 'failure') {
      const origRun = ws.driver.run.bind(ws.driver);
      let writes = 0;
      ws.driver.run = (query, ...params) => {
        if (++writes === 4) throw new Error('Simulated failure');
        return origRun(query, ...params);
      };
    } else if (race === 'identical') {
      winner = await ws.engine.applyChanges(input);
    } else {
      ws.sql.prepare("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES(?,?,'related')").run(other.id, task.id);
    }

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(input)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(input)).rejects.toMatchObject({
        detail: { code: race === 'phantom' ? 'structural_conflict' : 'storage_unavailable' },
      });
      expect((await ws.engine.getTask(task.id))?.status).toBe('pending');
      expect((await ws.engine.getTask(other.id))?.task_type).toBe('action');
      for (const table of ['command_receipts', 'command_audit']) {
        expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
    }
  } finally {
    ws.close();
  }
});

it('handles large compound lifecycle deletions without a 100-statement D1 cap', async () => {
  const { ws, project, task, other, structural } = await setup();
  try {
    const count = 30;
    for (let i = 1; i < count; i++) {
      ws.sql
        .prepare("INSERT INTO tasks(id,title,project_id,status,created_at,updated_at) VALUES(?,?,?,'pending',?,?)")
        .run(`t_mem${String(i).padStart(3, '0')}`, `Member ${i}`, project.id, SEED_TIME, SEED_TIME);
    }
    const expected = structural + count - 1;
    const input = envelope(
      [
        { kind: 'project.delete', id: project.id, expectedRevision: 1, expectedStructuralRevision: expected,
          affected: [task.id, ...Array.from({ length: count - 1 }, (_, i) => `t_mem${String(i + 1).padStart(3, '0')}`)].map(id => ({ entity: 'task', id, expectedRevision: 1 })) },
        { kind: 'task.type.set', id: other.id, expectedRevision: 1, taskType: 'plan' },
      ],
      expected,
    );
    const preview = await ws.engine.previewChanges(input);
    expect(parseChangesPreview(preview).ok).toBe(true);
    expect(preview.changeGroups).toEqual([31, 1]);
    const result = await ws.engine.applyChanges(input);
    expect(parseChangesResult(result).ok).toBe(true);
    expect(result.changeGroups).toEqual([31, 1]);
    expect(await ws.engine.getProject(project.id)).toBeNull();
    expect((await ws.engine.getTask(other.id))?.task_type).toBe('plan');
  } finally {
    ws.close();
  }
});

it('can complete a task, create a follow-up task, and link it within the same atomic command', async () => {
  const { ws, task, other, structural } = await setup();
  try {
    const input = envelope(
      [
        { kind: 'task.complete', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural, successor: null },
        { kind: 'task.create', id: 't_next001', expectedRevision: null, expectedStructuralRevision: structural, values: { title: 'Follow-up', notes: null, kickoffNote: null, taskType: 'action', project: null } },
        { kind: 'link.add', from: 't_next001', to: other.id, linkType: 'blocks', expectedRevision: null, expectedStructuralRevision: structural },
      ],
      structural,
    );
    const result = await ws.engine.applyChanges(input);
    expect(result.changeGroups).toEqual([1, 1, 1]);
    expect(parseChangesResult(result).ok).toBe(true);
    expect((await ws.engine.getTask(task.id))?.status).toBe('done');
    expect(await ws.engine.listAllLinks()).toHaveLength(2);
  } finally {
    ws.close();
  }
});

it('can explicitly move a member before deleting its former project without detaching it again', async () => {
  const { ws, task, project, structural } = await setup();
  try {
    const input = envelope(
      [
        { kind: 'task.project.set', id: task.id, expectedRevision: 1, expectedStructuralRevision: structural, project: null },
        { kind: 'project.delete', id: project.id, expectedRevision: 1, expectedStructuralRevision: structural },
      ],
      structural,
    );
    const result = await ws.engine.applyChanges(input);
    expect(result.changeGroups).toEqual([1, 1]);
    expect(parseChangesResult(result).ok).toBe(true);
    expect((await ws.engine.getEntitySnapshot({ entity: 'task', id: task.id as never })).version?.revision).toBe(2);
  } finally {
    ws.close();
  }
});
