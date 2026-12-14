import { describe, expect, it } from 'vitest';
import { parseLinkKey, parseLinkSnapshot, entityStorageKey } from '@shared/wire/versions';
import { parseCommandEnvelope, parseChangesPreview, parseChangesResult } from '@shared/wire/commands';
import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { handleCommandRequest } from '../src/commands';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

function key(from = 't_first1', to = 't_second', linkType = 'blocks') {
  const p = parseLinkKey({ entity: 'link', from, to, linkType });
  if (!p.ok) throw new Error();
  return p.value;
}

function input(kind: 'link.add' | 'link.remove', expectedRevision: number | null, structuralRevision: number, selected = key(), commandId = 'c_link001') {
  const p = parseCommandEnvelope({
    contractVersion: 2,
    actor: 'user',
    commandId,
    commands: [{ kind, from: selected.from, to: selected.to, linkType: selected.linkType, expectedRevision, expectedStructuralRevision: structuralRevision }],
  });
  if (!p.ok) throw new Error(JSON.stringify(p.error));
  return p.value;
}

function setup() {
  const ws = createTestWorkspace();
  for (const id of ['t_first1', 't_second', 't_third1']) {
    ws.sql.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES(?,?,'pending','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')").run(id, id);
  }
  return ws;
}

describe('reliable links', () => {
  it.each(['blocks', 'related'] as const)('previews/adds/removes/revives %s with exact versioned history', async type => {
    const ws = setup();
    try {
      const selected = key('t_first1', 't_second', type);
      const before = await ws.engine.getLinkSnapshot(selected);
      expect(parseLinkSnapshot(before).ok).toBe(true);
      expect(before).toMatchObject({ row: null, version: null, structuralRevision: 3 });
      const envelope = input('link.add', null, 3, selected);
      const preview = await ws.engine.previewChanges(envelope);
      expect(parseChangesPreview(preview).ok).toBe(true);
      expect(preview.requiredStatements).toBe(type === 'blocks' ? 8 : 7);
      expect(await ws.engine.getLinkSnapshot(selected)).toEqual(before);
      const created = await ws.engine.applyChanges(envelope);
      expect(parseChangesResult(created).ok).toBe(true);
      expect(created).toMatchObject({
        changes: [{ entity: 'link', id: entityStorageKey(selected), before: null, after: { revision: 1, row: { from_task_id: selected.from, to_task_id: selected.to, link_type: type } } }],
        refs: {},
      });
      const live = await ws.engine.getLinkSnapshot(selected);
      expect(live).toMatchObject({ version: { revision: 1, deletedAt: null }, structuralRevision: 4 });
      const removed = await ws.engine.applyChanges(input('link.remove', 1, 4, selected, 'c_remove1'));
      expect(parseChangesResult(removed).ok).toBe(true);
      expect(removed).toMatchObject({ changes: [{ before: { revision: 1, row: live.row }, after: { revision: 2, deleted: true } }] });
      const deleted = await ws.engine.getLinkSnapshot(selected);
      expect(deleted).toMatchObject({ row: null, version: { revision: 2 }, structuralRevision: 5 });
      expect(deleted.version!.deletedAt).not.toBeNull();
      const revived = await ws.engine.applyChanges(input('link.add', 2, 5, selected, 'c_revive1'));
      expect(parseChangesResult(revived).ok).toBe(true);
      expect(revived).toMatchObject({ changes: [{ before: { row: null, revision: 2 }, after: { revision: 3 } }] });
      expect(ws.sql.prepare("SELECT operation,revision FROM sync_feed WHERE entity='link' ORDER BY seq").all()).toEqual([
        { operation: 'upsert', revision: 1 },
        { operation: 'delete', revision: 2 },
        { operation: 'upsert', revision: 3 },
      ]);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_audit').get()).toMatchObject({ n: 3 });
    } finally {
      ws.close();
    }
  });
});

it.each([false, true])('uses a single revision increment with recursive_triggers=%s', async recursive => {
  const ws = setup();
  try {
    ws.sql.exec(`PRAGMA recursive_triggers=${recursive ? 'ON' : 'OFF'}`);
    const selected = key();
    await ws.engine.applyChanges(input('link.add', null, 3));
    await ws.engine.applyChanges(input('link.remove', 1, 4, selected, 'c_delete1'));
    await ws.engine.applyChanges(input('link.add', 2, 5, selected, 'c_again01'));
    expect((await ws.engine.getLinkSnapshot(selected)).version?.revision).toBe(3);
  } finally {
    ws.close();
  }
});

it('rejects cycles in side-effect-free preview and apply', async () => {
  const ws = setup();
  try {
    ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_first1','t_second','blocks'),('t_second','t_third1','blocks')");
    const selected = key('t_third1', 't_first1');
    const current = await ws.engine.getLinkSnapshot(selected);
    const envelope = input('link.add', null, current.structuralRevision, selected);
    await expect(ws.engine.previewChanges(envelope)).rejects.toMatchObject({ detail: { code: 'graph_cycle', retryable: false } });
    await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({ detail: { code: 'graph_cycle' } });
    expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
    expect(await ws.engine.listAllLinks()).toHaveLength(2);
  } finally {
    ws.close();
  }
});

it('preserves legacy reverse related identities and avoids duplicate new edges', async () => {
  const ws = setup();
  try {
    const reversed = key('t_second', 't_first1', 'related');
    ws.sql.prepare('INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES(?,?,?)').run(reversed.from, reversed.to, reversed.linkType);
    const current = await ws.engine.getLinkSnapshot(reversed);
    expect(current.row).not.toBeNull();
    await expect(ws.engine.applyChanges(input('link.add', null, current.structuralRevision, key('t_first1', 't_second', 'related')))).rejects.toMatchObject({
      detail: { code: 'invalid_transition', currentLink: current },
    });
    await ws.engine.applyChanges(input('link.remove', 1, current.structuralRevision, reversed));
    const canonical = await ws.engine.getLinkSnapshot(key('t_first1', 't_second', 'related'));
    await ws.engine.applyChanges(input('link.add', null, canonical.structuralRevision, canonical.key, 'c_canonical'));
    expect(await ws.engine.listAllLinks()).toEqual([{ from_task_id: 't_first1', to_task_id: 't_second', link_type: 'related' }]);
    expect((await ws.engine.getLinkSnapshot(reversed)).version?.deletedAt).not.toBeNull();
  } finally {
    ws.close();
  }
});

it.each(['add', 'remove'] as const)('returns original %s after lost response, later writes and endpoint deletion', async action => {
  const ws = setup();
  try {
    if (action === 'remove') ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_first1','t_second','blocks')");
    const before = await ws.engine.getLinkSnapshot(key());
    const envelope = input(action === 'add' ? 'link.add' : 'link.remove', before.version?.revision ?? null, before.structuralRevision);
    const first = await ws.engine.applyChanges(envelope);
    ws.sql.exec("DELETE FROM tasks WHERE id='t_second'");
    expect(await ws.engine.applyChanges(envelope)).toEqual(first);
    expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM command_receipts').get()).toMatchObject({ n: 1 });
    await expect(ws.engine.applyChanges({ ...envelope, reason: 'Changed' })).rejects.toMatchObject({ detail: { code: 'command_id_conflict' } });
  } finally {
    ws.close();
  }
});

it.each(['edge', 'endpoint', 'phantom', 'cycle', 'identical'] as const)('guards competing add (%s) without a partial receipt', async race => {
  const ws = setup();
  try {
    const envelope = input('link.add', null, 3);
    let winner: unknown;
    if (race === 'edge') ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_first1','t_second','blocks')");
    else if (race === 'endpoint') ws.sql.exec("DELETE FROM tasks WHERE id='t_second'");
    else if (race === 'phantom') ws.sql.exec("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('t_other1','Unrelated','pending','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')");
    else if (race === 'cycle') ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_second','t_first1','blocks')");
    else winner = await ws.engine.applyChanges(envelope);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: race === 'edge' ? 'revision_conflict' : 'structural_conflict' },
      });
      for (const table of ['command_receipts', 'command_audit']) {
        expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
    }
  } finally {
    ws.close();
  }
});

it.each(['delete', 'identical'] as const)('guards competing remove (%s)', async race => {
  const ws = setup();
  try {
    ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_first1','t_second','blocks')");
    const envelope = input('link.remove', 1, 4);
    let winner: unknown;
    if (race === 'delete') ws.sql.exec("DELETE FROM task_links WHERE from_task_id='t_first1' AND to_task_id='t_second' AND link_type='blocks'");
    else winner = await ws.engine.applyChanges(envelope);

    if (race === 'identical') {
      expect(await ws.engine.applyChanges(envelope)).toEqual(winner);
    } else {
      await expect(ws.engine.applyChanges(envelope)).rejects.toMatchObject({
        detail: { code: 'revision_conflict', currentLink: { row: null, version: { revision: 2 } } },
      });
      expect(ws.sql.prepare('SELECT * FROM command_receipts').all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it.each([2, 3])('rolls back link, ledger, structural counter and audit after late failure %s', async failOnWrite => {
  const ws = setup();
  try {
    const before = await ws.engine.getLinkSnapshot(key());
    const origRun = ws.driver.run.bind(ws.driver);
    let writes = 0;
    ws.driver.run = (query, ...params) => {
      if (++writes === failOnWrite) throw new Error('Simulated failure');
      return origRun(query, ...params);
    };
    await expect(ws.engine.applyChanges(input('link.add', null, 3))).rejects.toMatchObject({ detail: { code: 'storage_unavailable' } });
    expect(await ws.engine.getLinkSnapshot(key())).toEqual(before);
    for (const table of ['command_receipts', 'command_audit']) {
      expect(ws.sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally {
    ws.close();
  }
});

it('rejects live-add and missing-remove as durable invalid transitions', async () => {
  const ws = setup();
  try {
    await ws.engine.applyChanges(input('link.add', null, 3));
    await expect(ws.engine.applyChanges(input('link.add', 1, 4, key(), 'c_exists1'))).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
    await ws.engine.applyChanges(input('link.remove', 1, 4, key(), 'c_remove1'));
    await expect(ws.engine.applyChanges(input('link.remove', 2, 5, key(), 'c_missing1'))).rejects.toMatchObject({ detail: { code: 'invalid_transition' } });
  } finally {
    ws.close();
  }
});

it.each(['entity', 'workspace'] as const)('rejects %s exhaustion before writes', async kind => {
  const ws = setup();
  try {
    ws.sql.exec("INSERT INTO task_links(from_task_id,to_task_id,link_type) VALUES('t_first1','t_second','blocks')");
    if (kind === 'entity') ws.sql.exec("UPDATE entity_versions SET revision=9007199254740991 WHERE entity='link'");
    else ws.sql.exec('UPDATE workspace_versions SET structural_revision=9007199254740991');
    const before = await ws.engine.getLinkSnapshot(key());
    await expect(ws.engine.applyChanges(input('link.remove', before.version!.revision, before.structuralRevision))).rejects.toMatchObject({
      detail: { code: 'revision_exhausted', retryable: false },
    });
    expect(await ws.engine.getLinkSnapshot(key())).toEqual(before);
  } finally {
    ws.close();
  }
});

it('shares coherent link reads, mutations and parsed conflicts over REST/MCP', async () => {
  const ws = setup();
  try {
    const read = new Request('https://test/api/v2/link', { method: 'POST', body: JSON.stringify(key()) });
    const response = (await handleCommandRequest(read, new URL(read.url), ws.engine))!;
    expect(parseLinkSnapshot(await response.json()).ok).toBe(true);
    const envelope = input('link.add', null, 3);
    const write = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify(envelope) });
    const result = await (await handleCommandRequest(write, new URL(write.url), ws.engine))!.json();
    expect(parseChangesResult(result).ok).toBe(true);
    const rpc = new Request('https://test/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apply_changes', arguments: envelope } }),
    });
    expect(await (await handleMcpRequest(rpc, ws.engine)).json()).toMatchObject({ result: { structuredContent: result } });
    const stale = new Request('https://test/api/v2/changes', { method: 'POST', body: JSON.stringify({ ...envelope, commandId: 'c_stale001' }) });
    const failed = (await handleCommandRequest(stale, new URL(stale.url), ws.engine))!;
    expect(failed.status).toBe(409);
    const error = await failed.json();
    expect(parseFoundationErrorEnvelope(error).ok).toBe(true);
    expect(error).toMatchObject({ error: { currentLink: { version: { revision: 1 } } } });
  } finally {
    ws.close();
  }
});

it.each([
  { from: 't_first1', to: 't_first1' },
  { from: 't_second', to: 't_first1', linkType: 'related' },
  { expectedStructuralRevision: undefined },
  { clientRef: 'edge' },
])('rejects malformed/self/reversed additions', patch => {
  expect(
    parseCommandEnvelope({
      contractVersion: 2,
      commandId: 'c_link001',
      actor: 'user',
      commands: [{ kind: 'link.add', from: 't_first1', to: 't_second', linkType: 'blocks', expectedRevision: null, expectedStructuralRevision: 1, ...patch }],
    }).ok,
  ).toBe(false);
});
