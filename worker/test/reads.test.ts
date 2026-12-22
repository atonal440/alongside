import { describe, expect, it } from 'vitest';
import { parseSchema } from '@shared/parse';
import { CommandEnvelopeSchema } from '@shared/wire/commands';
import { COMMAND_TOOLS } from '../src/commands';
import { callReadTool } from '../src/reads';
import type { WorkspaceEngine } from '../src/workspace/WorkspaceEngine';
import { createTestWorkspace } from './helpers/testWorkspace';

async function addTask(engine: WorkspaceEngine, args: Record<string, unknown>) {
  return (await engine.callMcpTool('add_task', args)) as { id: string; title: string };
}

async function addProject(engine: WorkspaceEngine, title: string, id = `p_${Math.random().toString(36).slice(2, 10)}`) {
  const s = (await engine.getWorkspaceSnapshot()).structuralRevision;
  const res = (await engine.callCommandTool('apply_changes', {
    contractVersion: 2,
    commandId: `c_p${Math.random().toString(36).slice(2, 12)}`,
    actor: 'user',
    commands: [{ kind: 'project.create', id, expectedRevision: null, expectedStructuralRevision: s, values: { title, notes: null, kickoffNote: null } }],
  })) as { changes: Array<{ after: { row: { id: string; title: string } } }> };
  return res.changes[0]!.after.row;
}

async function linkTasks(engine: WorkspaceEngine, from: string, to: string, linkType: 'blocks' | 'related') {
  const [a, b] = linkType === 'related' && from > to ? [to, from] : [from, to];
  const s = (await engine.getWorkspaceSnapshot()).structuralRevision;
  await engine.callCommandTool('apply_changes', {
    contractVersion: 2,
    commandId: `c_l${Math.random().toString(36).slice(2, 12)}`,
    actor: 'user',
    commands: [{ kind: 'link.add', from: a, to: b, linkType, expectedRevision: null, expectedStructuralRevision: s }],
  });
}

async function seeded() {
  const ws = createTestWorkspace();
  const project = await addProject(ws.engine, 'Garden', 'p_garden1');
  const a = await addTask(ws.engine, { title: 'Dig bed', notes: 'with the SPADE', project_id: project.id });
  const b = await addTask(ws.engine, { title: 'Plant seeds', project_id: project.id });
  const c = await addTask(ws.engine, { title: 'Buy tea' });
  await linkTasks(ws.engine, a.id, b.id, 'blocks');
  await linkTasks(ws.engine, a.id, c.id, 'related');
  return { ws, db: ws.engine, project, a, b, c };
}

describe('find', () => {
  it('matches listAllTasks, listReadyTasks and listProjects results', async () => {
    const { ws, db, project, a } = await seeded();
    try {
      const legacy = await db.listAllTasks(['pending']);
      const found = (await callReadTool('find', { entity: 'task' }, db)) as { items: { id: string }[]; nextCursor: null };
      expect(found.items.map(t => t.id).sort()).toEqual(legacy.map(t => t.id).sort());
      expect(found.nextCursor).toBeNull();
      const ready = (await callReadTool('find', { entity: 'task', preset: 'ready', sort: 'readiness' }, db)) as { items: { id: string }[] };
      expect(ready.items.map(t => t.id)).toEqual((await db.listReadyTasks()).map(t => t.id));
      expect(ready.items.map(t => t.id)).not.toContain((await db.listAllTasks()).find(t => t.title === 'Plant seeds')!.id);
      const scoped = (await callReadTool('find', { entity: 'task', preset: 'ready', filter: { project_id: project.id } }, db)) as { items: { id: string }[] };
      expect(scoped.items.map(t => t.id)).toEqual([a.id]);
      const projects = (await callReadTool('find', { entity: 'project' }, db)) as { items: { id: string }[] };
      expect(projects.items.map(p => p.id)).toEqual([project.id]);
      expect(((await callReadTool('find', { entity: 'project', filter: { status: 'archived' } }, db)) as { items: unknown[] }).items).toEqual([]);
    } finally { ws.close(); }
  });

  it('searches text case-insensitively over title and notes', async () => {
    const { ws, db, a, c } = await seeded();
    try {
      const byNotes = (await callReadTool('find', { entity: 'task', filter: { text: 'spade' } }, db)) as { items: { id: string }[] };
      expect(byNotes.items.map(t => t.id)).toEqual([a.id]);
      const byTitle = (await callReadTool('find', { entity: 'task', filter: { text: 'TEA' } }, db)) as { items: { id: string }[] };
      expect(byTitle.items.map(t => t.id)).toEqual([c.id]);
    } finally { ws.close(); }
  });

  it('pages deterministically with a cursor and rejects a malformed one', async () => {
    const { ws, db } = await seeded();
    try {
      const first = (await callReadTool('find', { entity: 'task', limit: 2 }, db)) as { items: { id: string }[]; nextCursor: string };
      expect(first.items).toHaveLength(2);
      const second = (await callReadTool('find', { entity: 'task', limit: 2, cursor: first.nextCursor }, db)) as { items: { id: string }[]; nextCursor: null };
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(new Set([...first.items, ...second.items].map(t => t.id)).size).toBe(3);
      await expect(callReadTool('find', { entity: 'task', cursor: 't_gone' }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    } finally { ws.close(); }
  });

  it('rejects a cursor from a different search', async () => {
    const { ws, db } = await seeded();
    try {
      const projects = (await callReadTool('find', { entity: 'project', limit: 1 }, db)) as { nextCursor: string | null };
      const tasks = (await callReadTool('find', { entity: 'task', limit: 1 }, db)) as { nextCursor: string };
      await expect(callReadTool('find', { entity: 'project', cursor: tasks.nextCursor }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      await expect(callReadTool('find', { entity: 'task', cursor: btoa('[1]') }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      expect(projects.nextCursor).toBeNull();
    } finally { ws.close(); }
  });

  it.each([{}, { preset: 'ready' }])('keeps paging after the cursor item leaves the results %j', async extra => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      for (const title of ['One', 'Two', 'Three']) await addTask(db, { title });
      const all = (await callReadTool('find', { entity: 'task', ...extra }, db)) as { items: { id: string }[] };
      const first = (await callReadTool('find', { entity: 'task', ...extra, limit: 1 }, db)) as { items: { id: string }[]; nextCursor: string };
      const targetId = first.items[0]!.id;
      const snap = await db.getEntitySnapshot({ entity: 'task', id: targetId as never });
      await db.callCommandTool('apply_changes', {
        contractVersion: 2, commandId: 'c_delpage1', actor: 'user',
        commands: [{ kind: 'task.delete', id: targetId, expectedRevision: snap.version!.revision, expectedStructuralRevision: snap.structuralRevision }],
      });
      const rest = (await callReadTool('find', { entity: 'task', ...extra, cursor: first.nextCursor }, db)) as { items: { id: string }[] };
      expect(rest.items.map(t => t.id)).toEqual(all.items.slice(1).map(t => t.id));
    } finally { ws.close(); }
  });

  it.each([
    { entity: 'task', filter: { status: 'active' } },
    { entity: 'project', filter: { statuses: ['pending'] } },
    { entity: 'task', preset: 'ready', filter: { statuses: ['done'] } },
    { entity: 'task', limit: 0 },
    { entity: 'thing' },
    { entity: 'task', surprise: true },
  ])('rejects invalid input %j', async input => {
    const { ws, db } = await seeded();
    try { await expect(callReadTool('find', input, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } }); } finally { ws.close(); }
  });
});

describe('get_context', () => {
  it('depth 0 equals get_entity / get_link / get_planning_settings', async () => {
    const { ws, db, a, b, project } = await seeded();
    try {
      for (const key of [{ entity: 'task', id: a.id }, { entity: 'project', id: project.id }, { entity: 'task', id: 't_missing' }]) {
        expect(await callReadTool('get_context', { ...key, depth: 0 }, db)).toEqual(await db.callCommandTool('get_entity', key));
      }
      const link = { entity: 'link', from: a.id, to: b.id, linkType: 'blocks' };
      expect(await callReadTool('get_context', { ...link, depth: 0 }, db)).toEqual(await db.callCommandTool('get_link', link));
      expect(await callReadTool('get_context', { entity: 'settings' }, db)).toEqual(await db.callCommandTool('get_planning_settings', {}));
    } finally { ws.close(); }
  });

  it('adds the task neighborhood by default', async () => {
    const { ws, db, a, b, c, project } = await seeded();
    try {
      const ctx = (await callReadTool('get_context', { entity: 'task', id: b.id }, db)) as any;
      expect(ctx.row.id).toBe(b.id);
      expect(ctx.version.revision).toBeGreaterThanOrEqual(0);
      expect(ctx.context.project.id).toBe(project.id);
      expect(ctx.context.prerequisites.map((t: any) => t.id)).toEqual([a.id]);
      expect(ctx.context.dependents).toEqual([]);
      const first = (await callReadTool('get_context', { entity: 'task', id: a.id }, db)) as any;
      expect(first.context.dependents.map((t: any) => t.id)).toEqual([b.id]);
      expect(first.context.related.map((t: any) => t.id)).toEqual([c.id]);
    } finally { ws.close(); }
  });

  it('adds ready tasks to a project and returns tombstones/missing rows unchanged', async () => {
    const { ws, db, a, project } = await seeded();
    try {
      const ctx = (await callReadTool('get_context', { entity: 'project', id: project.id }, db)) as any;
      expect(ctx.context.ready_tasks.map((t: any) => t.id)).toEqual((await db.listReadyTasks(new Set([project.id]))).map(t => t.id));
      expect(ctx.context.ready_tasks.map((t: any) => t.id)).toEqual([a.id]);
      expect(ctx.context.task_counts).toEqual({ pending: 2, done: 0 });
      expect(await callReadTool('get_context', { entity: 'task', id: 't_missing' }, db)).toMatchObject({ row: null, version: null });
    } finally { ws.close(); }
  });
});

describe('get_history', () => {
  it('merges historical action-log entries with the command audit, newest first', async () => {
    const { ws, db, a } = await seeded();
    try {
      ws.sql.prepare("INSERT INTO action_log(tool_name,task_id,title,created_at) VALUES('add_task',?,?,?)")
        .run(a.id, a.title, '2026-01-01T00:00:00.000Z');
      const { structuralRevision } = (await db.callCommandTool('get_entity', { entity: 'task', id: a.id })) as { structuralRevision: number };
      await db.applyChanges(parseCommand({
        contractVersion: 2,
        commandId: 'c_history1',
        actor: 'llm',
        commands: [{ kind: 'task.create', id: 't_history1', expectedRevision: null, expectedStructuralRevision: structuralRevision, values: { title: 'From command', notes: null, kickoffNote: null, taskType: 'action', project: null } }],
      }));
      const { entries } = (await callReadTool('get_history', {}, db)) as { entries: { source: string; at: string }[] };
      expect(new Set(entries.map(e => e.source))).toEqual(new Set(['action_log', 'command']));
      expect([...entries].sort((x, y) => y.at.localeCompare(x.at))).toEqual(entries);
      expect(entries.find(e => e.source === 'command')).toMatchObject({ command_id: 'c_history1', actor: 'llm' });
    } finally { ws.close(); }
  });
});

function parseCommand(input: unknown) {
  const parsed = parseSchema(CommandEnvelopeSchema, input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

describe('describe_commands', () => {
  it.each(['task', 'project', 'filter', 'link', 'planning'])('returns only %s variants and a valid example', async family => {
    const { ws, db } = await seeded();
    try {
      const described = (await callReadTool('describe_commands', { family }, db)) as any;
      expect(described.commands.length).toBeGreaterThan(0);
      for (const variant of described.commands) expect(variant.properties.kind.const.startsWith(`${family}.`)).toBe(true);
      expect(parseSchema(CommandEnvelopeSchema, described.example).ok).toBe(true);
      expect(described.errorCodes).toContain('revision_conflict');
    } finally { ws.close(); }
  });

  it('covers every command kind apply_changes accepts', async () => {
    const { ws, db } = await seeded();
    try {
      const kinds = new Set<string>();
      for (const family of ['task', 'project', 'duty', 'reminder', 'tag', 'filter', 'link', 'planning', 'preference']) {
        for (const variant of ((await callReadTool('describe_commands', { family }, db)) as any).commands) {
          kinds.add(variant.properties.kind.const);
        }
      }
      const applyTool = COMMAND_TOOLS.find(tool => tool.name === 'apply_changes')!;
      expect(kinds.size).toBe((applyTool.inputSchema.properties.commands.items.oneOf as unknown[]).length);
      await expect(callReadTool('describe_commands', { family: 'series' }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    } finally { ws.close(); }
  });
});

describe('find sort, order and focused', () => {
  const ids = (result: unknown) => (result as { items: { id: string }[] }).items.map(t => t.id);

  it('defaults to newest first and flips with order', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      const made = [];
      for (const title of ['One', 'Two', 'Three']) {
        made.push(await addTask(db, { title }));
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      const newest = made.map(t => t.id).reverse();
      expect(ids(await callReadTool('find', { entity: 'task' }, db))).toEqual(newest);
      expect(ids(await callReadTool('find', { entity: 'task', order: 'asc' }, db))).toEqual([...newest].reverse());
      expect(ids(await callReadTool('find', { entity: 'task', preset: 'ready' }, db))).toEqual(newest);
      const projects = [await addProject(db, 'A', 'p_projA01')];
      await new Promise(resolve => setTimeout(resolve, 5));
      projects.push(await addProject(db, 'B', 'p_projB01'));
      expect(ids(await callReadTool('find', { entity: 'project' }, db))).toEqual(projects.map(p => p.id).reverse());
    } finally { ws.close(); }
  });

  it('sorts by due date ascending with undated tasks last, and pages in either direction', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      const later = await addTask(db, { title: 'Later', due_date: '2026-12-01' });
      const undated = await addTask(db, { title: 'Undated' });
      const sooner = await addTask(db, { title: 'Sooner', due_date: '2026-11-01' });
      expect(ids(await callReadTool('find', { entity: 'task', sort: 'due' }, db))).toEqual([sooner.id, later.id, undated.id]);
      for (const order of ['asc', 'desc']) {
        const all = ids(await callReadTool('find', { entity: 'task', sort: 'due', order }, db));
        const first = (await callReadTool('find', { entity: 'task', sort: 'due', order, limit: 1 }, db)) as { items: { id: string }[]; nextCursor: string };
        const rest = await callReadTool('find', { entity: 'task', sort: 'due', order, cursor: first.nextCursor }, db);
        expect([first.items[0]!.id, ...ids(rest)]).toEqual(all);
      }
    } finally { ws.close(); }
  });

  it('filters by focus', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      const a = await addTask(db, { title: 'Focused' });
      const b = await addTask(db, { title: 'Other' });
      await db.callMcpTool('focus_task', { task_id: a.id, hours: 1 });
      expect(ids(await callReadTool('find', { entity: 'task', filter: { focused: true } }, db))).toEqual([a.id]);
      expect(ids(await callReadTool('find', { entity: 'task', filter: { focused: false } }, db))).toEqual([b.id]);
      expect(ids(await callReadTool('find', { entity: 'task', preset: 'ready', filter: { focused: true } }, db))).toEqual([a.id]);
    } finally { ws.close(); }
  });

  it('rejects a cursor from a different ordering and bad arguments', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      for (const title of ['One', 'Two']) await addTask(db, { title });
      const page = (await callReadTool('find', { entity: 'task', limit: 1 }, db)) as { nextCursor: string };
      for (const input of [{ sort: 'updated' }, { order: 'asc' }]) {
        await expect(callReadTool('find', { entity: 'task', ...input, cursor: page.nextCursor }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      }
      for (const input of [{ entity: 'task', sort: 'size' }, { entity: 'task', order: 'up' }, { entity: 'project', sort: 'created' }, { entity: 'task', filter: { focused: 'yes' } }, { entity: 'project', filter: { focused: true } }]) {
        await expect(callReadTool('find', input, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      }
    } finally { ws.close(); }
  });
});

describe('get_context preferences', () => {
  it('returns stored preferences with defaults merged in', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      await db.callCommandTool('apply_changes', {
        contractVersion: 2, commandId: 'c_pref01', actor: 'user',
        commands: [{ kind: 'preference.set', key: 'sort_by', value: 'due', expectedRevision: null }],
      });
      const result = (await callReadTool('get_context', { entity: 'preferences' }, db)) as { preferences: Record<string, string> };
      expect(result.preferences).toMatchObject({ sort_by: 'due', kickoff_nudge: 'always' });
      await expect(callReadTool('get_context', { entity: 'preferences', id: 'x' }, db)).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    } finally { ws.close(); }
  });
});

describe('find sort readiness', () => {
  it('ranks a blocked task below actionable ones even without the ready preset', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      const blocker = await addTask(db, { title: 'Blocker' });
      const blocked = await addTask(db, { title: 'Blocked', kickoff_note: 'start here' });
      const plain = await addTask(db, { title: 'Plain' });
      await linkTasks(db, blocker.id, blocked.id, 'blocks');
      const found = (await callReadTool('find', { entity: 'task', sort: 'readiness' }, db)) as { items: { id: string }[] };
      expect(found.items.map(t => t.id)[found.items.length - 1]).toBe(blocked.id);
      expect(found.items.map(t => t.id)).toContain(plain.id);
    } finally { ws.close(); }
  });
});

describe('find sort readiness and deferral', () => {
  it('ranks a deferred task below actionable ones', async () => {
    const ws = createTestWorkspace();
    const db = ws.engine;
    try {
      const deferred = await addTask(db, { title: 'Later', kickoff_note: 'start here' });
      await db.callMcpTool('defer_task', { task_id: deferred.id, kind: 'someday' });
      const plain = await addTask(db, { title: 'Plain' });
      const found = (await callReadTool('find', { entity: 'task', sort: 'readiness' }, db)) as { items: { id: string }[] };
      expect(found.items.map(t => t.id)).toEqual([plain.id, deferred.id]);
    } finally { ws.close(); }
  });
});
