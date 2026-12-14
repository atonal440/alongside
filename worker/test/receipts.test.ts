import { describe, expect, it } from 'vitest';
import { parseSchema } from '@shared/parse';
import { CommandEnvelopeSchema } from '@shared/wire/commands';
import { parseStoredResult, ReceiptV2Schema } from '@shared/wire/receipts';
import { toolRequestHash } from '../src/domain/commands';
import { findToolReceiptSync } from '../src/workspace/commandExecutor';
import { applyPlanSync } from '../src/workspace/planExecutor';
import type { WorkspaceEngine } from '../src/workspace/WorkspaceEngine';
import { createTestWorkspace } from './helpers/testWorkspace';

const entry = (tool: string, title: string) => ({ tool_name: tool, title, detail: null });

async function committedEnvelope(engine: WorkspaceEngine, id = 'c_v1check') {
  const envelope = parseSchema(CommandEnvelopeSchema, {
    contractVersion: 2,
    commandId: id,
    actor: 'user',
    commands: [{ kind: 'task.create', id: 't_receip', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'T', notes: null, kickoffNote: null, taskType: 'action', project: null } }],
  });
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
  return { envelope: envelope.value, result: await engine.applyChanges(envelope.value) };
}

describe('receipt versions', () => {
  it('stores apply_changes receipts as version 1 and replays them', async () => {
    const ws = createTestWorkspace();
    try {
      const { envelope, result } = await committedEnvelope(ws.engine);
      const row = ws.sql.prepare("SELECT result_json FROM command_receipts WHERE command_id='c_v1check'").get() as { result_json: string };
      expect(JSON.parse(row.result_json).receiptVersion).toBeUndefined();
      expect(parseStoredResult(row.result_json)).toMatchObject({ ok: true, value: { receiptVersion: 1 } });
      expect(await ws.engine.applyChanges(envelope)).toEqual(result);
      expect(() => findToolReceiptSync(ws.driver, 'c_v1check' as never, 'add_task', 'x')).toThrow();
    } finally { ws.close(); }
  });

  it('replays a version 2 receipt verbatim, including after the entities it names change', async () => {
    const ws = createTestWorkspace();
    try {
      const { result } = await committedEnvelope(ws.engine);
      const a = (await ws.engine.callMcpTool('add_task', { title: 'Alpha' })) as { id: string };
      const b = (await ws.engine.callMcpTool('add_task', { title: 'Beta' })) as { id: string };
      const hash = await toolRequestHash('link_tasks', { from_task_id: a.id, to_task_id: b.id });
      const response = { linked: true, from_task_id: a.id, from_task_title: 'Alpha', to_task_id: b.id, to_task_title: 'Beta', link_type: 'blocks', action_log_entry: entry('link_tasks', 'Alpha → Beta') };
      const applied = applyPlanSync(ws.driver, { assertions: [], ops: [{ kind: 'receipt.insert', result: { ...result, commandId: 'c_linkrep1' as never, payloadHash: hash }, stored: { tool: 'link_tasks', response } }] });
      expect(applied.ok).toBe(true);
      await ws.engine.callMcpTool('update_task', { task_id: a.id, title: 'Renamed' });
      const replay = findToolReceiptSync(ws.driver, 'c_linkrep1' as never, 'link_tasks', hash);
      expect(replay?.response).toEqual(response);
      expect(replay?.result?.commandId).toBe('c_linkrep1');
      expect(findToolReceiptSync(ws.driver, 'c_unused01' as never, 'link_tasks', hash)).toBeNull();
      for (const [tool, requestHash] of [['unlink_tasks', hash], ['link_tasks', 'f'.repeat(64)]] as const) {
        expect(() => findToolReceiptSync(ws.driver, 'c_linkrep1' as never, tool, requestHash)).toThrow();
      }
    } finally { ws.close(); }
  });

  it('stores a no-op as a version 2 receipt with a null result and replays it', async () => {
    const ws = createTestWorkspace();
    try {
      const task = (await ws.engine.callMcpTool('add_task', { title: 'Noop' })) as Record<string, unknown>;
      const hash = await toolRequestHash('update_task', { task_id: task.id, status: 'pending' });
      const noop = { kind: 'receipt.insert_noop' as const, commandId: 'c_noop0001' as never, payloadHash: hash, serverNow: '2026-10-03T12:00:00.000Z' as never, tool: 'update_task' as const, response: task };
      expect(applyPlanSync(ws.driver, { assertions: [], ops: [noop] }).ok).toBe(true);
      const replay = findToolReceiptSync(ws.driver, 'c_noop0001' as never, 'update_task', hash);
      expect(replay).toEqual({ response: task, result: null });
      expect(applyPlanSync(ws.driver, { assertions: [], ops: [noop] }).ok).toBe(false);
      await expect(ws.engine.applyChanges(parseSchema(CommandEnvelopeSchema, {
        contractVersion: 2, commandId: 'c_noop0001', actor: 'user', commands: [{ kind: 'task.reopen', id: task.id, expectedRevision: 1 }],
      }).value as never)).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
    } finally { ws.close(); }
  });

  it('rejects a version 2 receipt whose response does not match its tool', async () => {
    const ws = createTestWorkspace();
    try {
      ws.sql.prepare('INSERT INTO command_receipts(command_id,payload_hash,result_json,created_at) VALUES(?,?,?,?)')
        .run('c_badresp1', 'a'.repeat(64), JSON.stringify({ receiptVersion: 2, tool: 'link_tasks', result: null, response: { deleted: true } }), '2026-10-03T12:00:00.000Z');
      expect(() => findToolReceiptSync(ws.driver, 'c_badresp1' as never, 'link_tasks', 'a'.repeat(64))).toThrow('failed validation');
      expect(ReceiptV2Schema).toBeDefined();
      for (const bad of [{ receiptVersion: 2, tool: 'nope', result: null, response: {} }, { receiptVersion: 3, tool: 'add_task', result: null, response: {} }, { receiptVersion: 2, tool: 'update_preference', result: null, response: { updated: true, key: 'k', value: 'v', extra: 1 } }]) {
        expect(parseStoredResult(JSON.stringify(bad)).ok, JSON.stringify(bad)).toBe(false);
      }
      expect(parseStoredResult(JSON.stringify({ receiptVersion: 2, tool: 'update_preference', result: null, response: { updated: true, key: 'sort_by', value: 'due' } }))).toMatchObject({ ok: true });
    } finally { ws.close(); }
  });
});
