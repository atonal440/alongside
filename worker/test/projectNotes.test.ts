import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseStoredResult } from '@shared/wire/receipts';
import { parseWorkspaceRestoreInput } from '@shared/wire/workspaceRestore';
import { callReadTool } from '../src/reads';
import { createTestWorkspace } from './helpers/testWorkspace';

type Json = Record<string, any>;
const at = '2026-10-01T12:00:00Z';
const SECRET = 'retired-text';
const FIELDS = { notes: `${SECRET} notes`, kickoff_note: `${SECRET} kickoff` };
const row = { id: 'p_old01', title: 'Old', ...FIELDS, status: 'active', created_at: at, updated_at: at };
const changes = [{ entity: 'project', id: 'p_old01', before: null, after: { revision: 1, row } }];

let ws: ReturnType<typeof createTestWorkspace>;
/** A workspace from when projects held text: in the row, the sync feed, the audit log and a receipt. */
beforeEach(() => {
  ws = createTestWorkspace();
  ws.sql.prepare('INSERT INTO projects(id,title,notes,kickoff_note,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(row.id, row.title, row.notes, row.kickoff_note, row.status, at, at);
  ws.sql.prepare("INSERT INTO tasks(id,title,project_id,created_at,updated_at) VALUES('t_in001','Inside','p_old01',?,?)").run(at, at);
  ws.sql.prepare("INSERT INTO command_receipts(command_id,payload_hash,result_json,created_at) VALUES('c_old001',?,?,?)")
    .run('a'.repeat(64), JSON.stringify({ contractVersion: 2, commandId: 'c_old001', payloadHash: 'a'.repeat(64), serverNow: at, applied: true, changes, warnings: [], refs: {} }), at);
  ws.sql.prepare("INSERT INTO command_audit(command_id,actor,reason,changes_json,created_at) VALUES('c_old001','llm',NULL,?,?)").run(JSON.stringify(changes), at);
});
afterEach(() => ws.close());

const silent = (value: unknown) => {
  const text = JSON.stringify(value);
  expect(text).toContain('Old');
  expect(text).not.toContain(SECRET);
};
const stored = () => ws.sql.prepare("SELECT notes, kickoff_note FROM projects WHERE id='p_old01'").get();
const read = (name: string, args: Json) => callReadTool(name, args, ws.engine);
const apply = (command: Json, commandId = 'c_new001') =>
  ws.engine.callCommandTool('apply_changes', { contractVersion: 2, commandId, actor: 'user', commands: [command] }) as Promise<Json>;
const intent = (command: Json) => ws.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands: [command] }) as Promise<Json>;

describe('project notes', () => {
  it('stay out of every read tool', async () => {
    silent(await read('find', { entity: 'project' }));
    for (const depth of [0, 1]) silent(await read('get_context', { entity: 'project', id: 'p_old01', depth }));
    silent(await read('get_context', { entity: 'task', id: 't_in001' }));
    silent(await read('get_history', {}));
    silent(await ws.engine.callCommandTool('get_entity', { entity: 'project', id: 'p_old01' }));
    const commands = JSON.stringify(await read('describe_commands', { family: 'project' }));
    expect(commands).not.toMatch(/notes|kickoff/i);
  });

  it('stay out of the snapshot, the feed and the export', async () => {
    silent(await ws.engine.getWorkspaceSnapshot());
    silent(await ws.engine.getWorkspaceDelta({ cursor: { epoch: 0, sequence: 0 } } as never));
    silent(await ws.engine.exportWorkspace());
  });

  it('stay out of results, previews, conflicts and what those leave in the history', async () => {
    const rename = { kind: 'project.content.set', id: 'p_old01', expectedRevision: 1, values: { title: 'Older Old' } };
    silent(await intent({ kind: 'project.content.set', id: 'p_old01', values: { title: 'Older Old' } }));
    const result = await apply(rename);
    silent(result);
    expect(await apply(rename)).toEqual(result);
    const conflict = await apply({ kind: 'project.archive', id: 'p_old01', expectedRevision: 1 }, 'c_new002').catch((error: Json) => error);
    expect(conflict).toMatchObject({ detail: { code: 'revision_conflict' } });
    silent((conflict as Json).detail);
    silent(ws.sql.prepare("SELECT changes_json FROM command_audit WHERE command_id='c_new001'").get());
  });

  it('cannot be written', async () => {
    const structural = (await ws.engine.getWorkspaceSnapshot()).structuralRevision;
    for (const text of [{ notes: 'New' }, { kickoffNote: 'New' }, { notes: null }]) {
      const key = Object.keys(text)[0];
      const refused = { detail: { code: 'invalid_input', path: ['commands', '0', 'values', key] } };
      await expect(apply({ kind: 'project.content.set', id: 'p_old01', expectedRevision: 1, values: { title: 'Old', ...text } })).rejects.toMatchObject(refused);
      await expect(apply({ kind: 'project.create', id: 'p_new01', expectedRevision: null, expectedStructuralRevision: structural, values: { title: 'New', ...text } })).rejects.toMatchObject(refused);
      await expect(intent({ kind: 'project.content.set', id: 'p_old01', values: text })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
      await expect(intent({ kind: 'project.create', values: { title: 'New', ...text } })).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    }
  });

  it('are left as stored by every edit, since nothing was asked to delete them', async () => {
    await apply({ kind: 'project.content.set', id: 'p_old01', expectedRevision: 1, values: { title: 'Renamed' } });
    await apply({ kind: 'project.archive', id: 'p_old01', expectedRevision: 2 }, 'c_new002');
    expect(stored()).toMatchObject(FIELDS);
  });

  it('are dropped from an older export, which still restores', async () => {
    const exported = await ws.engine.exportWorkspace() as Json;
    const { epoch, sequence } = (await ws.engine.getWorkspaceSnapshot()).cursor;
    const document = { ...exported, projects: exported.projects.map((project: Json) => ({ ...project, ...FIELDS })),
      command_audit: [{ command_id: 'c_old001', actor: 'llm', reason: null, changes_json: JSON.stringify(changes), created_at: at }] };
    const input = parseWorkspaceRestoreInput({ contractVersion: 2, mode: 'apply', expectedCursor: { epoch, sequence }, document });
    if (!input.ok) throw new Error(JSON.stringify(input.error));
    silent(input.value);
    await ws.engine.restoreWorkspace(input.value);
    expect(stored()).toMatchObject({ notes: null, kickoff_note: null });
    // Any other unknown field is still refused rather than lost.
    expect(parseWorkspaceRestoreInput({ contractVersion: 2, mode: 'apply', expectedCursor: { epoch, sequence },
      document: { ...exported, projects: exported.projects.map((project: Json) => ({ ...project, colour: 'red' })) } }).ok).toBe(false);
  });

  it.each([
    ['create_project', { project: row, linked_task_count: 0 }],
    ['update_project', { ...row, action_log_entry: { tool_name: 'update_project', title: 'Old', detail: null } }],
  ])('stay out of a replayed %s receipt', (tool, response) => {
    const result = { contractVersion: 2, commandId: 'c_old001', payloadHash: 'a'.repeat(64), serverNow: at, applied: true, changes, warnings: [], refs: {} };
    const parsed = parseStoredResult(JSON.stringify({ receiptVersion: 2, tool, result, response }));
    expect(parsed.ok).toBe(true);
    silent(parsed);
  });

  it('leave task text alone', async () => {
    ws.sql.exec("UPDATE tasks SET notes='task text' WHERE id='t_in001'");
    expect(JSON.stringify(await ws.engine.exportWorkspace())).toContain('task text');
  });
});
