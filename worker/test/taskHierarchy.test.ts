import { describe, expect, it } from 'vitest';
import type { Project, Task } from '@shared/types';
import { parseCommandEnvelope, parseChangesResult } from '@shared/wire/commands';
import { parseWorkspaceRestoreInput } from '@shared/wire/workspaceRestore';
import { hierarchyProblems, MAX_TASK_DEPTH } from '@shared/hierarchy';
import { handleMcpRequest } from '../src/mcp';
import { READ_TOOLS } from '../src/reads';
import { applyPlanSync } from '../src/workspace/planExecutor';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

const apply = (ws: TestWorkspace, args: unknown) => ws.engine.callCommandTool('apply_changes', args) as Promise<any>;
const addTask = (ws: TestWorkspace, args: Record<string, unknown>) => ws.engine.callMcpTool('add_task', args) as Promise<Task>;
const base = { intent: true, contractVersion: 2, actor: 'llm' };
let n = 0;
const cid = () => `c_hier${String(++n).padStart(4, '0')}`;
let pSeq = 0;
async function createProject(ws: TestWorkspace, title: string): Promise<Project> {
  const id = `p_hier${String(++pSeq).padStart(4, '0')}`;
  const structural = (await ws.engine.getEntitySnapshot({ entity: 'project', id } as never)).structuralRevision;
  const envelope = parseCommandEnvelope({
    contractVersion: 2,
    commandId: cid(),
    actor: 'user',
    commands: [{ kind: 'project.create', id, expectedRevision: null, expectedStructuralRevision: structural, values: { title, notes: null, kickoffNote: null } }],
  });
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
  await ws.engine.applyChanges(envelope.value);
  return (await ws.engine.getProject(id))!;
}

async function tool(ws: TestWorkspace, name: string, args: unknown) {
  const request = new Request('https://t/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await (await handleMcpRequest(request, ws.engine, 'default')).json()) as { result?: any; error?: any };
}

/** Run a task.parent.set through the real planner with live guards. */
async function setParent(ws: TestWorkspace, id: string, parentId: string | null, position: number | null = null) {
  const task = await ws.engine.getEntitySnapshot({ entity: 'task', id } as never);
  const parent = parentId === null ? null : await ws.engine.getEntitySnapshot({ entity: 'task', id: parentId } as never);
  const envelope = parseCommandEnvelope({
    contractVersion: 2,
    commandId: cid(),
    actor: 'user',
    commands: [{
      kind: 'task.parent.set',
      id,
      expectedRevision: task.version!.revision,
      expectedStructuralRevision: task.structuralRevision,
      parent: parent === null ? null : { id: parentId, expectedRevision: parent.version!.revision },
      position,
    }],
  });
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
  return ws.engine.applyChanges(envelope.value);
}

describe('task.parent.set', () => {
  it('nests a task, orders by position, and reaches the sync feed', async () => {
    const ws = createTestWorkspace();
    try {
      const parent = await addTask(ws, { title: 'Parent' });
      const a = await addTask(ws, { title: 'A' });
      const b = await addTask(ws, { title: 'B' });
      const planned = await ws.engine.previewChanges(
        parseCommandEnvelope({
          contractVersion: 2,
          commandId: 'c_hierpv01',
          actor: 'user',
          commands: [{
            kind: 'task.parent.set',
            id: a.id,
            expectedRevision: 1,
            expectedStructuralRevision: (await ws.engine.getEntitySnapshot({ entity: 'task', id: a.id } as never)).structuralRevision,
            parent: { id: parent.id, expectedRevision: 1 },
            position: 2,
          }],
        }).value as never,
      );
      expect(planned.requiredStatements).toBe(7);
      const result = await setParent(ws, a.id, parent.id, 2);
      expect(parseChangesResult(result).ok).toBe(true);
      await setParent(ws, b.id, parent.id, 1);
      expect(await ws.engine.getTask(a.id)).toMatchObject({ parent_id: parent.id, position: 2 });
      expect(
        JSON.parse(ws.sql.prepare("SELECT row_json FROM sync_feed WHERE entity='task' AND entity_key=? ORDER BY seq DESC").get(a.id)!['row_json'] as string),
      ).toMatchObject({ parent_id: parent.id, position: 2 });
      const context = (await ws.engine.callReadTool('get_context', { entity: 'task', id: parent.id })) as any;
      expect(context.context.subtasks.map((task: any) => task.title)).toEqual(['B', 'A']);
      const child = (await ws.engine.callReadTool('get_context', { entity: 'task', id: a.id })) as any;
      expect(child.context.parent.id).toBe(parent.id);
      const found = (await ws.engine.callReadTool('find', { entity: 'task', filter: { parent_id: parent.id } })) as any;
      expect(found.items.map((task: any) => task.title).sort()).toEqual(['A', 'B']);
      expect(READ_TOOLS.find(t => t.name === 'find')!.inputSchema.properties.filter.properties).toHaveProperty('parent_id');
      const top = (await ws.engine.callReadTool('find', { entity: 'task', filter: { parent_id: null } })) as any;
      expect(top.items.map((task: any) => task.title)).toEqual(['Parent']);
      await setParent(ws, a.id, null);
      expect(await ws.engine.getTask(a.id)).toMatchObject({ parent_id: null, position: null });
    } finally {
      ws.close();
    }
  });

  it('refuses a self parent, a loop, a different project and a chain past the limit', async () => {
    const ws = createTestWorkspace();
    try {
      const a = await addTask(ws, { title: 'A' });
      const b = await addTask(ws, { title: 'B' });
      const c = await addTask(ws, { title: 'C' });
      await expect(setParent(ws, a.id, a.id)).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
      await setParent(ws, b.id, a.id);
      await setParent(ws, c.id, b.id);
      await expect(setParent(ws, a.id, c.id)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: expect.stringContaining('ancestor') } });
      const project = await createProject(ws, 'P');
      const other = await addTask(ws, { title: 'Other', project_id: project.id });
      await expect(setParent(ws, other.id, a.id)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: expect.stringContaining('same project') } });
      // A chain of exactly MAX_TASK_DEPTH tasks is allowed; one more is not.
      let tail = c.id;
      for (let depth = 4; depth <= MAX_TASK_DEPTH; depth++) {
        const next = await addTask(ws, { title: `L${depth}` });
        await setParent(ws, next.id, tail);
        tail = next.id;
      }
      const extra = await addTask(ws, { title: 'Too deep' });
      // The moved task's own subtree counts too: a two-level subtree cannot hang under the last level.
      const leaf = await addTask(ws, { title: 'Leaf' });
      const holder = await addTask(ws, { title: 'Holder' });
      await setParent(ws, leaf.id, holder.id);
      await expect(setParent(ws, holder.id, tail)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: expect.stringContaining('deep') } });
      await expect(setParent(ws, extra.id, tail)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: expect.stringContaining('deep') } });
    } finally {
      ws.close();
    }
  });

  it('guards completion and deletion around subtasks, and moves them with their parent', async () => {
    const ws = createTestWorkspace();
    try {
      const project = await createProject(ws, 'P');
      const parent = await addTask(ws, { title: 'Parent' });
      const child = await addTask(ws, { title: 'Child' });
      await setParent(ws, child.id, parent.id);
      const done = (id: string) => tool(ws, 'complete_task', { task_id: id, commandId: cid() });
      const refused = await done(parent.id);
      expect(JSON.stringify(refused)).toContain('open subtask');
      expect((await ws.engine.getTask(parent.id))!.status).toBe('pending');
      const moved = await tool(ws, 'update_task', { task_id: child.id, project_id: project.id, commandId: cid() });
      expect(JSON.stringify(moved)).toContain('parent');
      const movedParent = await tool(ws, 'update_task', { task_id: parent.id, project_id: project.id, commandId: cid() });
      expect(movedParent.error).toBeUndefined();
      expect((await ws.engine.getTask(child.id))!.project_id).toBe(project.id);
      const snapshot = await ws.engine.getEntitySnapshot({ entity: 'task', id: parent.id } as never);
      const remove = parseCommandEnvelope({
        contractVersion: 2,
        commandId: cid(),
        actor: 'user',
        commands: [{ kind: 'task.delete', id: parent.id, expectedRevision: snapshot.version!.revision, expectedStructuralRevision: snapshot.structuralRevision }],
      });
      if (!remove.ok) throw new Error('bad envelope');
      await expect(ws.engine.applyChanges(remove.value)).rejects.toMatchObject({ detail: { code: 'invalid_transition', message: expect.stringContaining('subtask') } });
      expect(JSON.stringify(await done(child.id))).not.toContain('error');
      expect(JSON.stringify(await done(parent.id))).not.toContain('open subtask');
      expect((await ws.engine.getTask(parent.id))!.status).toBe('done');
    } finally {
      ws.close();
    }
  });

  it('creates a subtask with add_task and moves it with update_task', async () => {
    const ws = createTestWorkspace();
    try {
      const parent = await addTask(ws, { title: 'Parent' });
      const added = await tool(ws, 'add_task', { title: 'Sub', parent_id: parent.id, position: 3, deadline: '2026-10-09', timezone: 'UTC', commandId: cid() });
      expect(added.error).toBeUndefined();
      const sub = JSON.parse(added.result.content[0].text);
      expect(sub).toMatchObject({ title: 'Sub', parent_id: parent.id, position: 3 });
      const other = await addTask(ws, { title: 'Other' });
      await tool(ws, 'update_task', { task_id: sub.id, parent_id: other.id, commandId: cid() });
      expect(await ws.engine.getTask(sub.id)).toMatchObject({ parent_id: other.id, position: 3 });
      await tool(ws, 'update_task', { task_id: sub.id, parent_id: null, commandId: cid() });
      expect(await ws.engine.getTask(sub.id)).toMatchObject({ parent_id: null, position: null });
    } finally {
      ws.close();
    }
  });

  it('sees earlier commands in a batch: children first, then the parent', async () => {
    const ws = createTestWorkspace();
    try {
      const parent = await addTask(ws, { title: 'Parent' });
      const child = await addTask(ws, { title: 'Child' });
      await setParent(ws, child.id, parent.id);
      const wrongOrder = await ws.engine
        .callCommandTool('preview_changes', { ...base, commands: [{ kind: 'task.complete', id: parent.id }, { kind: 'task.complete', id: child.id }] })
        .catch((error: any) => error);
      expect(JSON.stringify(wrongOrder.detail ?? wrongOrder)).toContain('open subtask');
      const preview = (await ws.engine.callCommandTool('preview_changes', {
        ...base,
        commands: [{ kind: 'task.complete', id: child.id }, { kind: 'task.complete', id: parent.id }],
      })) as any;
      expect(parseChangesResult(await apply(ws, preview.pinnedEnvelope)).ok).toBe(true);
      expect((await ws.engine.getTask(parent.id))!.status).toBe('done');
    } finally {
      ws.close();
    }
  });

  it('moves a task into another project and under a parent there in one update', async () => {
    const ws = createTestWorkspace();
    try {
      const project = await createProject(ws, 'P');
      const parent = await addTask(ws, { title: 'Parent', project_id: project.id });
      const loose = await addTask(ws, { title: 'Loose' });
      const moved = await tool(ws, 'update_task', { task_id: loose.id, project_id: project.id, parent_id: parent.id, commandId: cid() });
      expect(moved.error).toBeUndefined();
      expect(JSON.stringify(moved)).not.toContain('isError');
      expect(await ws.engine.getTask(loose.id)).toMatchObject({ project_id: project.id, parent_id: parent.id });
      // A subtask changing project must detach first, then re-parent under the new project's task.
      const project2 = await createProject(ws, 'P2');
      const parent2 = await addTask(ws, { title: 'Parent2', project_id: project2.id });
      await tool(ws, 'update_task', { task_id: loose.id, project_id: project2.id, parent_id: parent2.id, commandId: cid() });
      expect(await ws.engine.getTask(loose.id)).toMatchObject({ project_id: project2.id, parent_id: parent2.id });
    } finally {
      ws.close();
    }
  });

  it('keeps hierarchy plan pre-checks atomic even without a preceding read', async () => {
    const ws = createTestWorkspace();
    try {
      const parent = await addTask(ws, { title: 'Parent' });
      const child = await addTask(ws, { title: 'Child' });
      const project = await createProject(ws, 'P');
      ws.sql.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(parent.id, child.id);
      const guardedComplete = applyPlanSync(ws.driver, {
        assertions: [{ kind: 'task.no_open_children', id: parent.id as never }],
        ops: [{ kind: 'task.complete', id: parent.id as never, completedAt: '2026-10-01T00:00:00Z' as never }],
      });
      expect(guardedComplete.ok).toBe(false);
      expect((await ws.engine.getTask(parent.id))!.status).toBe('pending');
      const guardedMove = applyPlanSync(ws.driver, {
        assertions: [{ kind: 'task.unattached', id: child.id as never }],
        ops: [{ kind: 'task.replace', row: { ...child, project_id: project.id } as never }],
      });
      expect(guardedMove.ok).toBe(false);
      expect((await ws.engine.getTask(child.id))!.project_id).toBeNull();
    } finally {
      ws.close();
    }
  });

  it('builds a parent and child in one batch with client refs', async () => {
    const ws = createTestWorkspace();
    try {
      const preview = (await ws.engine.callCommandTool('preview_changes', {
        ...base,
        commands: [
          { kind: 'task.create', clientRef: 'p', values: { title: 'Parent', notes: null, kickoffNote: null, taskType: 'action', project: null } },
          { kind: 'task.create', clientRef: 'c', values: { title: 'Child', notes: null, kickoffNote: null, taskType: 'action', project: null } },
          { kind: 'task.parent.set', id: '@c', parent: '@p', position: 1 },
        ],
      })) as any;
      expect(preview.pinnedEnvelope).toBeDefined();
      const result = await apply(ws, preview.pinnedEnvelope);
      expect(parseChangesResult(result).ok).toBe(true);
      const tasks = await ws.engine.listAllTasks();
      const parent = tasks.find(task => task.title === 'Parent')!;
      const child = tasks.find(task => task.title === 'Child')!;
      expect(child).toMatchObject({ parent_id: parent.id, position: 1 });
    } finally {
      ws.close();
    }
  });
});

describe('hierarchy in bulk documents', () => {
  const row = (id: string, parent_id: string | null, project_id: string | null = null) => ({ id, parent_id, project_id });
  it('reports a missing parent, a loop, a project mismatch and an over-deep chain', () => {
    expect(hierarchyProblems([row('t_a', null), row('t_b', 't_a'), row('t_c', 't_b')])).toEqual([]);
    expect(hierarchyProblems([row('t_a', 't_gone')])).toEqual([{ index: 0, message: expect.stringContaining('not a task') }]);
    expect(hierarchyProblems([row('t_a', 't_b'), row('t_b', 't_a')]).map(problem => problem.index)).toEqual([0, 1]);
    expect(hierarchyProblems([row('t_a', null, 'p_x'), row('t_b', 't_a', null)])).toEqual([{ index: 1, message: expect.stringContaining('same project') }]);
    const chain = Array.from({ length: MAX_TASK_DEPTH + 1 }, (_, i) => row(`t_${i}`, i === 0 ? null : `t_${i - 1}`));
    expect(hierarchyProblems(chain)).toEqual([{ index: MAX_TASK_DEPTH, message: expect.stringContaining('deep') }]);
    expect(hierarchyProblems(chain.slice(0, MAX_TASK_DEPTH))).toEqual([]);
  });

  it('restore carries hierarchy and rejects a loop', async () => {
    const ws = createTestWorkspace();
    try {
      const parent = await addTask(ws, { title: 'Parent' });
      const child = await addTask(ws, { title: 'Child' });
      await setParent(ws, child.id, parent.id, 4);
      const exported = await ws.engine.exportWorkspace();
      expect(exported.tasks.find(r => r.id === child.id)).toMatchObject({ parent_id: parent.id, position: 4 });
      const cursor = ws.sql.prepare('SELECT epoch, watermark AS sequence FROM sync_metadata').get() as { epoch: number; sequence: number };
      const make = (document: unknown) => parseWorkspaceRestoreInput({ contractVersion: 2, mode: 'apply', expectedCursor: cursor, document });
      const loop = make({ ...exported, tasks: exported.tasks.map(r => (r.id === parent.id ? { ...r, parent_id: child.id } : r)) });
      if (!loop.ok) throw new Error('schema should accept the document; the semantic check refuses it');
      await expect(ws.engine.restoreWorkspace(loop.value as never)).rejects.toMatchObject({ status: 400, detail: { code: 'invalid_input' } });
      const good = make(exported);
      if (!good.ok) throw new Error('unreachable');
      await ws.engine.restoreWorkspace(good.value as never);
      expect(await ws.engine.getTask(child.id)).toMatchObject({ parent_id: parent.id, position: 4 });
    } finally {
      ws.close();
    }
  });
});
