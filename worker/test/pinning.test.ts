import { describe, expect, it } from 'vitest';
import { handleMcpRequest } from '../src/mcp';
import type { WorkspaceEngine } from '../src/workspace/WorkspaceEngine';
import { createTestWorkspace } from './helpers/testWorkspace';

const base = { intent: true, contractVersion: 2 };
const preview = (engine: WorkspaceEngine, args: unknown) => engine.callCommandTool('preview_changes', args) as Promise<any>;
const apply = (engine: WorkspaceEngine, args: unknown) => engine.callCommandTool('apply_changes', args) as Promise<any>;
const addTask = (engine: WorkspaceEngine, args: Record<string, unknown>) => engine.callMcpTool('add_task', args) as Promise<{ id: string }>;

describe('loose-intent preview_changes', () => {
  it('lets an LLM create a project, move three tasks and link two with one preview and one apply', async () => {
    const ws = createTestWorkspace();
    try {
      const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(title => addTask(ws.engine, { title })));
      const result = await preview(ws.engine, { ...base, commands: [
        { kind: 'project.create', clientRef: 'proj', values: { title: 'Garden' } },
        { kind: 'task.project.set', id: a!.id, project: '@proj' },
        { kind: 'task.project.set', id: b!.id, project: '@proj' },
        { kind: 'task.project.set', id: c!.id, project: '@proj' },
        { kind: 'link.add', from: a!.id, to: b!.id },
        { kind: 'link.add', from: b!.id, to: c!.id, linkType: 'blocks' },
      ] });
      expect(result.dryRun).toBe(true);
      expect(result.changes.length).toBeGreaterThanOrEqual(6);
      expect(await ws.engine.listAllLinks()).toEqual([]);                 // preview wrote nothing
      const pinned = result.pinnedEnvelope;
      expect(pinned.expectedStructuralRevision).toBeTypeOf('number');
      expect(pinned.commandId).toMatch(/^c_/);
      const applied = await apply(ws.engine, pinned);                     // passed through unchanged
      expect(applied.applied).toBe(true);
      const projectId = applied.refs.proj;
      expect((await ws.engine.listAllTasks()).every(t => t.project_id === projectId)).toBe(true);
      expect(await ws.engine.listAllLinks()).toHaveLength(2);
      expect(await apply(ws.engine, pinned)).toEqual(applied);            // retry replays the receipt
    } finally { ws.close(); }
  });

  it('fills revisions and merges content patches into current values', async () => {
    const ws = createTestWorkspace();
    try {
      const task = await addTask(ws.engine, { title: 'Old', notes: 'keep me', kickoff_note: 'kick' });
      const result = await preview(ws.engine, { ...base, commandId: 'c_mine001', commands: [{ kind: 'task.content.set', id: task.id, values: { title: 'New' } }] });
      expect(result.pinnedEnvelope.commandId).toBe('c_mine001');
      expect(result.pinnedEnvelope.expectedStructuralRevision).toBeUndefined();   // standalone
      expect(result.pinnedEnvelope.commands[0]).toMatchObject({ expectedRevision: expect.any(Number), values: { title: 'New', notes: 'keep me', kickoffNote: 'kick', sessionLog: null } });
      await apply(ws.engine, result.pinnedEnvelope);
      expect(await ws.engine.getTask(task.id)).toMatchObject({ title: 'New', notes: 'keep me', kickoff_note: 'kick' });
    } finally { ws.close(); }
  });

  it('pins task.complete with successor: null', async () => {
    const ws = createTestWorkspace();
    try {
      const plain = await addTask(ws.engine, { title: 'Once' });
      const one = await preview(ws.engine, { ...base, commands: [{ kind: 'task.complete', id: plain.id }] });
      expect(one.pinnedEnvelope.commands[0].successor).toBeNull();
      const done = await apply(ws.engine, one.pinnedEnvelope);
      expect(done.applied).toBe(true);
      expect((await ws.engine.getTask(plain.id))?.status).toBe('done');
    } finally { ws.close(); }
  });

  it('turns a concurrent edit between preview and apply into revision_conflict', async () => {
    const ws = createTestWorkspace();
    try {
      const task = await addTask(ws.engine, { title: 'Race' });
      const { pinnedEnvelope } = await preview(ws.engine, { ...base, commands: [{ kind: 'task.focus.set', id: task.id, focusedUntil: '2099-01-01T00:00:00Z' }] });
      await ws.engine.callMcpTool('update_task', { task_id: task.id, title: 'Changed' });
      await expect(apply(ws.engine, pinnedEnvelope)).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    } finally { ws.close(); }
  });

  it('still accepts strict envelopes unchanged and returns no pinnedEnvelope for them', async () => {
    const ws = createTestWorkspace();
    try {
      const task = await addTask(ws.engine, { title: 'Strict' });
      const loose = await preview(ws.engine, { ...base, commands: [{ kind: 'task.reopen', id: task.id }] }).catch(e => e);
      expect(loose.detail?.code).toBe('invalid_transition');        // planner still validates pinned commands
      const strict = { contractVersion: 2, commandId: 'c_strict01', actor: 'user', commands: [{ kind: 'task.focus.set', id: task.id, expectedRevision: (await ws.engine.getEntitySnapshot({ entity: 'task', id: task.id } as never)).version!.revision, focusedUntil: '2099-01-01T00:00:00Z' }] };
      const result = await preview(ws.engine, strict);
      expect(result.pinnedEnvelope).toBeUndefined();
      expect(result.dryRun).toBe(true);
    } finally { ws.close(); }
  });

  it.each([
    [{ kind: 'task.content.set', id: 't_missing', values: { title: 'x' } }, 'does not exist'],
    [{ kind: 'task.focus.set', id: '@nope', focusedUntil: '2099-01-01T00:00:00Z' }, 'No earlier command'],
    [{ kind: 'task.reopen', id: 't_abcde', surprise: 1 }, 'Unknown key'],
    [{ kind: 'link.remove', from: 't_abcde', to: 't_fghij' }, 'does not exist'],
    [{ kind: 'task.legacy-schedule.set', id: 't_abcde', values: { dueDate: '2026-11-02' } }, 'Unknown command kind'],
    [{ kind: 'task.explode' }, 'Unknown command kind'],
  ])('rejects bad loose command %j', async (command, message) => {
    const ws = createTestWorkspace();
    try {
      await expect(preview(ws.engine, { ...base, commands: [command] })).rejects.toMatchObject({ detail: { code: 'invalid_input', message: expect.stringContaining(message) } });
    } finally { ws.close(); }
  });

  it('is available over MCP tools/call', async () => {
    const ws = createTestWorkspace();
    try {
      const request = new Request('https://t/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_changes', arguments: { ...base, commands: [{ kind: 'task.create', values: { title: 'Via MCP' } }] } } }) });
      const body = (await (await handleMcpRequest(request, ws.engine)).json()) as any;
      expect(body.result.structuredContent.pinnedEnvelope.commands[0]).toMatchObject({ kind: 'task.create', expectedRevision: null });
    } finally { ws.close(); }
  });
});

describe('loose intent with several commands on one identity', () => {
  it('pins a dated task creation (create + task.due.set) and a multi-group edit, each as one change', async () => {
    const ws = createTestWorkspace();
    try {
      const created = await preview(ws.engine, { ...base, commands: [
        { kind: 'task.create', clientRef: 'it', values: { title: 'Dated' } },
        { kind: 'task.due.set', id: '@it', values: { dueDate: '2026-11-02', dueAllDay: true } },
      ] });
      expect(created.changes).toHaveLength(1);
      expect(created.pinnedEnvelope.commands[1].expectedRevision).toBe(1);
      const applied = await apply(ws.engine, created.pinnedEnvelope);
      expect(await ws.engine.getTask(applied.refs.it)).toMatchObject({ title: 'Dated', due_date: '2026-11-02T12:00:00Z', due_all_day: true });

      const task = await addTask(ws.engine, { title: 'Old', notes: 'keep' });
      const edit = await preview(ws.engine, { ...base, commands: [
        { kind: 'task.content.set', id: task.id, values: { title: 'New' } },
        { kind: 'task.due.set', id: task.id, values: { dueDate: '2026-11-03', dueAllDay: true } },
        { kind: 'task.type.set', id: task.id, taskType: 'plan' },
      ] });
      const [first, second, third] = edit.pinnedEnvelope.commands;
      expect([first.expectedRevision, second.expectedRevision, third.expectedRevision]).toEqual([first.expectedRevision, first.expectedRevision + 1, first.expectedRevision + 1]);
      expect(edit.changes).toHaveLength(1);
      await apply(ws.engine, edit.pinnedEnvelope);
      expect(await ws.engine.getTask(task.id)).toMatchObject({ title: 'New', notes: 'keep', task_type: 'plan', due_date: '2026-11-03T12:00:00Z' });
    } finally { ws.close(); }
  });
});
