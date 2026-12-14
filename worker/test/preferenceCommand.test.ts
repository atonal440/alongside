import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { handleMcpRequest } from '../src/mcp';
import { applyPlanSync } from '../src/workspace/planExecutor';
import { ChangesResultSchema, CommandEnvelopeSchema } from '@shared/wire/commands';
import { parseSchema } from '@shared/parse';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

const withWorld = async (fn: (w: TestWorkspace) => Promise<void>) => {
  const w = createTestWorkspace();
  try {
    await fn(w);
  } finally {
    w.close();
  }
};

async function tool(w: TestWorkspace, name: string, args: Record<string, unknown>) {
  const request = new Request('https://t/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await (await handleMcpRequest(request, w.engine)).json()) as any;
  if (body.error) throw new Error(body.error.message);
  if (body.result.isError) throw Object.assign(new Error(body.result.content[0].text), { detail: body.result.structuredContent.error });
  return body.result.structuredContent as any;
}

const envelope = (commandId: string, command: Record<string, unknown>) => {
  const parsed = parseSchema(CommandEnvelopeSchema, { contractVersion: 2, commandId, actor: 'user', commands: [{ kind: 'preference.set', ...command }] });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
};

const pref = (w: TestWorkspace, key: string) => w.sql.prepare('SELECT value FROM user_preferences WHERE key=?').get(key) as { value: string } | undefined;

describe('preference.set command', () => {
  it('sets a new preference, records a before/after diff, and replays', async () => withWorld(async w => {
    const input = envelope('c_pref0001', { key: 'sort_by', value: 'due', expectedRevision: null });
    const preview = await w.engine.previewChanges(input);
    expect(preview.changes[0]).toMatchObject({ entity: 'preference', id: 'sort_by', before: null, after: { revision: 1, value: 'due' } });
    expect(pref(w, 'sort_by')).toBeUndefined();                           // a preview writes nothing
    const result = await w.engine.applyChanges(input);
    expect(v.safeParse(ChangesResultSchema, result).success).toBe(true);
    expect(pref(w, 'sort_by')?.value).toBe('due');
    expect(await w.engine.applyChanges(input)).toEqual(result);
    expect(w.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get()).toEqual({ n: 1 });
    expect(w.sql.prepare("SELECT revision FROM sync_aux_versions WHERE entity='preference' AND entity_key='sort_by'").get()).toEqual({ revision: 1 });
  }));

  it('steps the revision by one and refuses a stale or wrong guard', async () => withWorld(async w => {
    await w.engine.applyChanges(envelope('c_pref0002', { key: 'sort_by', value: 'due', expectedRevision: null }));
    const second = await w.engine.applyChanges(envelope('c_pref0003', { key: 'sort_by', value: 'project', expectedRevision: 1 }));
    expect(second.changes[0]).toMatchObject({ before: { revision: 1, value: 'due' }, after: { revision: 2, value: 'project' } });
    await expect(w.engine.applyChanges(envelope('c_pref0004', { key: 'sort_by', value: 'due', expectedRevision: 1 }))).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    await expect(w.engine.applyChanges(envelope('c_pref0005', { key: 'sort_by', value: 'due', expectedRevision: null }))).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    await expect(w.engine.applyChanges(envelope('c_pref0006', { key: 'urgency_visibility', value: 'hide', expectedRevision: 3 }))).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    expect(pref(w, 'sort_by')?.value).toBe('project');
  }));

  it('guards the commit against an intervening preference write', async () => withWorld(async w => {
    await w.engine.applyChanges(envelope('c_pref0007', { key: 'sort_by', value: 'due', expectedRevision: null }));
    w.sql.prepare("UPDATE user_preferences SET value='readiness' WHERE key='sort_by'").run();
    const input = envelope('c_pref0008', { key: 'sort_by', value: 'project', expectedRevision: 1 });
    await expect(w.engine.applyChanges(input)).rejects.toMatchObject({ detail: { code: 'revision_conflict' } });
    const direct = applyPlanSync(w.driver, {
      assertions: [{ kind: 'preference.revision', key: 'sort_by' as never, expected: 1 as never }],
      ops: [{ kind: 'pref.upsert', entry: { key: 'sort_by' as never, value: 'project' } as never }],
    });
    expect(direct.ok).toBe(false);
    expect(pref(w, 'sort_by')?.value).toBe('readiness');
  }));

  it('validates the value for its key and refuses unknown keys', async () => withWorld(async w => {
    await expect(w.engine.previewChanges(envelope('c_pref0009', { key: 'sort_by', value: 'colour', expectedRevision: null }))).rejects.toMatchObject({ detail: { code: 'invalid_input' } });
    expect(parseSchema(CommandEnvelopeSchema, { contractVersion: 2, commandId: 'c_pref0010', actor: 'user', commands: [{ kind: 'preference.set', key: 'favourite', value: 'x', expectedRevision: null }] }).ok).toBe(false);
  }));

  it('stays standalone: it cannot join a mixed batch', async () => {
    const mixed = parseSchema(CommandEnvelopeSchema, {
      contractVersion: 2,
      commandId: 'c_pref0011',
      actor: 'user',
      expectedStructuralRevision: 0,
      commands: [
        { kind: 'preference.set', key: 'sort_by', value: 'due', expectedRevision: null },
        { kind: 'task.create', id: 't_prefmx1', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'T', notes: null, kickoffNote: null, taskType: 'action', project: null } },
      ],
    });
    expect(mixed.ok).toBe(false);
  });

  it('is available through preview_changes loose intent and describe_commands', async () => withWorld(async w => {
    const preview = (await w.engine.callCommandTool('preview_changes', { intent: true, contractVersion: 2, commands: [{ kind: 'preference.set', key: 'sort_by', value: 'due' }] })) as any;
    expect(preview.pinnedEnvelope.commands[0]).toMatchObject({ kind: 'preference.set', expectedRevision: null });
    await w.engine.callCommandTool('apply_changes', preview.pinnedEnvelope);
    expect(pref(w, 'sort_by')?.value).toBe('due');
    const described = await tool(w, 'describe_commands', { family: 'preference' });
    expect(parseSchema(CommandEnvelopeSchema, described.example).ok).toBe(true);
  }));
});
