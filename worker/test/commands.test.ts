import { describe, expect, it } from 'vitest';
import { parseChangesPreview, parseChangesResult, parseCommandEnvelope, parsePlanningSettingsExport, parsePlanningSettingsResponse } from '@shared/wire/commands';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { COMMAND_TOOLS } from '../src/commands';
import { commandHash } from '../src/domain/commands';
import worker from '../src/index';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const values = {
  timezone: 'America/Los_Angeles',
  bufferMinutes: 15,
  workingHours: [
    { weekday: 1, start: '09:00', end: '12:00' },
    { weekday: 1, start: '13:00', end: '17:00' },
  ],
};

function command(commandId = 'c_first1', expectedRevision: number | null = null, settings = values) {
  const parsed = parseCommandEnvelope({ contractVersion: 2, commandId, actor: 'llm', reason: 'Workspace setup', commands: [{ kind: 'planning.set', expectedRevision, values: settings }] });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

const request = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new Request(`https://alongside.test${path}`, {
    method,
    headers: { Authorization: 'Bearer owner-token', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('settings reliable command', () => {
  it('previews without writes and commits values, receipt and audit atomically', async () => {
    const ws = createTestWorkspace();
    try {
      const input = command();
      const preview = await ws.engine.previewChanges(input);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview).toMatchObject({ dryRun: true, changes: [{ before: null, after: { ...values, revision: 1 } }] });
      expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
      expect(await ws.engine.getPlanningSettings()).toBeNull();
      const result = await ws.engine.applyChanges(input);
      expect(parseChangesResult(result).ok).toBe(true);
      expect(await ws.engine.getPlanningSettings()).toEqual({ ...values, revision: 1 });
      expect(ws.sql.prepare('SELECT command_id,actor,reason FROM command_audit').get()).toEqual({ command_id: input.commandId, actor: 'llm', reason: 'Workspace setup' });
      const receipt = ws.sql.prepare('SELECT result_json FROM command_receipts').get()!;
      expect(JSON.parse(receipt.result_json as string)).toEqual(result);
    } finally { ws.close(); }
  });
});

it('returns the original receipt after replay, even after a later edit', async () => {
  const ws = createTestWorkspace();
  try {
    const input = command();
    const first = await ws.engine.applyChanges(input);
    await ws.engine.applyChanges(command('c_later1', 1, { ...values, bufferMinutes: 30 }));
    expect(await ws.engine.applyChanges(input)).toEqual(first);
    await expect(ws.engine.previewChanges(input)).rejects.toMatchObject({ detail: { code: 'already_applied' } });
    expect(await ws.engine.getPlanningSettings()).toMatchObject({ revision: 2, bufferMinutes: 30 });
  } finally { ws.close(); }
});

it('normalizes property and working-hour order without conflating different intent', async () => {
  const ws = createTestWorkspace();
  try {
    const input = command();
    const shuffled = command('c_first1', null, { workingHours: [...values.workingHours].reverse(), bufferMinutes: 15, timezone: values.timezone });
    expect(await commandHash(shuffled)).toBe(await commandHash(input));
    const first = await ws.engine.applyChanges(input);
    expect(await ws.engine.applyChanges(shuffled)).toEqual(first);
    await expect(ws.engine.applyChanges(command('c_first1', null, { ...values, bufferMinutes: 20 }))).rejects.toMatchObject({ status: 409, detail: { code: 'command_id_conflict', path: ['commandId'] } });
    await expect(ws.engine.previewChanges(command('c_first1', 1, { ...values, bufferMinutes: 20 }))).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally { ws.close(); }
});

it('retains current values in stale revision diagnostics without changing any state', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(command());
    const before = ws.sql.prepare('SELECT * FROM planning_settings').all();
    await expect(ws.engine.applyChanges(command('c_stale1', null))).rejects.toMatchObject({ status: 409, detail: { code: 'revision_conflict', expectedRevision: null, currentSettings: { ...values, revision: 1 } } });
    expect(ws.sql.prepare('SELECT * FROM planning_settings').all()).toEqual(before);
    expect(ws.sql.prepare("SELECT * FROM command_receipts WHERE command_id='c_stale1'").all()).toEqual([]);
  } finally { ws.close(); }
});

it('exports/restores settings values with new command identity and current revision', async () => {
  const first = createTestWorkspace();
  const second = createTestWorkspace();
  try {
    await first.engine.applyChanges(command());
    const exported = await first.engine.callCommandTool('export_planning_settings', {});
    const decoded = parsePlanningSettingsExport(exported);
    if (!decoded.ok || !decoded.value.values) throw new Error();
    expect(decoded.value.values).toEqual(values);
    expect(JSON.stringify(exported)).not.toMatch(/commandId|revision|AUTH_TOKEN/);
    await second.engine.applyChanges(command('c_restore', null, decoded.value.values));
    expect(await second.engine.getPlanningSettings()).toEqual({ ...values, revision: 1 });
    expect(parsePlanningSettingsResponse(await second.engine.callCommandTool('get_planning_settings', {})).ok).toBe(true);
  } finally { first.close(); second.close(); }
});

it('rejects corrupt stored receipts instead of trusting raw JSON', async () => {
  const ws = createTestWorkspace();
  try {
    await ws.engine.applyChanges(command());
    ws.sql.exec("UPDATE command_receipts SET result_json='{}'");
    await expect(ws.engine.applyChanges(command())).rejects.toThrow('validation');
  } finally { ws.close(); }
});

describe('REST/MCP command boundaries', () => {
  it('shares normalized results and structured revision errors through both interfaces', async () => {
    const ws = createTestWorkspace();
    try {
      const input = command();
      const rest = await worker.fetch(request('/api/v2/changes', input), ws.env);
      expect(rest.status).toBe(200);
      const result = await rest.json();
      expect(parseChangesResult(result).ok).toBe(true);
      const rpc = request('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: input } });
      expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: result } });
      const conflict = await worker.fetch(request('/api/v2/changes', command('c_stale2', null)), ws.env);
      expect(conflict.status).toBe(409);
      expect(parseFoundationErrorEnvelope(await conflict.json()).ok).toBe(true);
      const staleRpc = request('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'apply_changes', arguments: command('c_stale3', null) } });
      expect(await (await handleMcpRequest(staleRpc, ws.engine)).json()).toMatchObject({ result: { isError: true, structuredContent: { contractVersion: 2, error: { code: 'revision_conflict', currentSettings: { revision: 1 } } } } });
      expect(COMMAND_TOOLS.find(tool => tool.name === 'apply_changes')?.inputSchema).toMatchObject({ required: ['contractVersion', 'commandId', 'actor', 'commands'] });
    } finally { ws.close(); }
  });

  it.each([
    {}, { ...command(), extra: true }, { ...command(), contractVersion: 1 }, { ...command(), commandId: 'raw' },
    { ...command(), commands: [] }, { ...command(), commands: [command().commands[0], command().commands[0]] },
    { ...command(), commands: [{ ...command().commands[0], values: { ...values, revision: 1 } }] },
    { ...command(), commands: [{ ...command().commands[0], expectedRevision: 1.5 }] },
    { ...command(), commands: [{ ...command().commands[0], values: { ...values, workingHours: [values.workingHours[0], values.workingHours[0]] } }] },
  ])('rejects invalid commands before writes', async body => {
    const ws = createTestWorkspace();
    try {
      const response = await worker.fetch(request('/api/v2/changes', body), ws.env);
      expect(response.status).toBe(400);
      expect(parseFoundationErrorEnvelope(await response.json()).ok).toBe(true);
    } finally { ws.close(); }
  });

  it('rejects malformed JSON, unknown query keys and wrong methods', async () => {
    const ws = createTestWorkspace();
    try {
      const badJson = new Request('https://alongside.test/api/v2/changes', { method: 'POST', headers: { Authorization: 'Bearer owner-token' }, body: '{' });
      expect((await worker.fetch(badJson, ws.env)).status).toBe(400);
      expect((await worker.fetch(request('/api/v2/planning-settings?ignored=1'), ws.env)).status).toBe(400);
      expect((await worker.fetch(request('/api/v2/changes'), ws.env)).status).toBe(404);
    } finally { ws.close(); }
  });
});
