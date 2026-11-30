import { describe, expect, it } from 'vitest';
import { DB } from '../../src/db';
import { handleScheduled } from '../../src/scheduled';
import { signUrl } from '../../src/sign';
import worker, { type Env } from '../../src/index';
import { getMigrationVerificationSync, importRawD1DumpSync } from '../../src/workspace/exportRestore';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { dumpD1Workspace, handleMigrateD1ToDo } from '../../src/workspace/migrateD1ToDo';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';
import { sqliteD1 } from '../helpers/sqliteD1';

function authedRequest(url: string, options: RequestInit = {}, token = 'owner-secret'): Request {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return new Request(url, { ...options, headers });
}

describe('Option B D1 -> DO migration and maintenance read-only mode', () => {
  it('copies raw D1 tables identically (preserving receipts, audit, tombstones, cursors) into SQLite engine', async () => {
    const { d1 } = sqliteD1('fresh');
    const db = new DB(d1);

    const graphEnvelope = {
      contractVersion: 2,
      commandId: 'c_migSeed01',
      actor: 'user',
      expectedStructuralRevision: 0,
      commands: [
        {
          kind: 'project.create',
          id: 'p_mig01',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'Migration Project', notes: null, kickoffNote: null },
        },
        {
          kind: 'task.create',
          id: 't_mig01',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: {
            title: 'Keep me',
            notes: 'still here',
            kickoffNote: null,
            taskType: 'action',
            project: { id: 'p_mig01', expectedRevision: 1 },
          },
        },
        {
          kind: 'task.create',
          id: 't_mig02',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'Delete me', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
        {
          kind: 'task.create',
          id: 't_mig03',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'Blocker', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
        {
          kind: 'link.add',
          from: 't_mig03',
          to: 't_mig01',
          linkType: 'blocks',
          expectedRevision: null,
          expectedStructuralRevision: 0,
        },
      ],
    };

    const d1SeedResult = await db.applyChanges(graphEnvelope as never);
    await db.applyChanges({
      contractVersion: 2,
      commandId: 'c_migPref01',
      actor: 'user',
      commands: [{ kind: 'preference.set', key: 'sort_by', value: 'due', expectedRevision: null }],
    });
    await db.applyChanges({
      contractVersion: 2,
      commandId: 'c_migPlan01',
      actor: 'user',
      commands: [
        {
          kind: 'planning.set',
          expectedRevision: null,
          values: {
            timezone: 'UTC',
            bufferMinutes: 15,
            workingHours: [{ weekday: 1, start: '09:00', end: '17:00' }],
          },
        },
      ],
    });

    // Delete t_mig02 so entity_versions contains a real tombstone row.
    const snapBeforeDel = await db.getWorkspaceSnapshot();
    await db.applyChanges({
      contractVersion: 2,
      commandId: 'c_migDel01',
      actor: 'user',
      commands: [
        {
          kind: 'task.delete',
          id: 't_mig02',
          expectedRevision: 1,
          expectedStructuralRevision: snapBeforeDel.structuralRevision,
        },
      ],
    });

    const d1Dump = await dumpD1Workspace(d1);

    const nodeDriver = new NodeSqlDriver();
    applyWorkspaceMigrations(nodeDriver);
    importRawD1DumpSync(nodeDriver, d1Dump.dump);
    // Re-running importRawD1DumpSync must be idempotent
    importRawD1DumpSync(nodeDriver, d1Dump.dump);
    const verified = await getMigrationVerificationSync(nodeDriver);

    expect(verified.tableCounts).toEqual(d1Dump.tableCounts);
    expect(verified.snapshotChecksum).toBe(d1Dump.snapshotChecksum);
    expect(verified.cursor).toEqual(d1Dump.afterCursor);
    expect(verified.sequences.sync_feed).toBeGreaterThanOrEqual(d1Dump.afterCursor.sequence);

    // Empty D1 dump also imports cleanly
    const { d1: emptyD1 } = sqliteD1('fresh');
    const emptyDump = await dumpD1Workspace(emptyD1);
    const emptyDriver = new NodeSqlDriver();
    applyWorkspaceMigrations(emptyDriver);
    importRawD1DumpSync(emptyDriver, emptyDump.dump);
    const emptyVerified = await getMigrationVerificationSync(emptyDriver);
    expect(emptyVerified.snapshotChecksum).toBe(emptyDump.snapshotChecksum);

    // Tombstone preserved in entity_versions
    expect(
      nodeDriver.first<{ deleted_at: string | null }>(
        "SELECT deleted_at FROM entity_versions WHERE entity='task' AND entity_key='t_mig02'",
      )?.deleted_at,
    ).not.toBeNull();

    // Idempotent command replay works verbatim on copied D1 receipt
    const engine = new WorkspaceEngine(nodeDriver);
    const replayed = await engine.callCommandTool('apply_changes', graphEnvelope);
    expect(replayed).toEqual(d1SeedResult);

    // Subsequent write advances sync_feed monotonically above the copied watermark
    const postSnap = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
      structuralRevision: number;
    };
    await engine.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_migPost01',
      actor: 'user',
      commands: [
        {
          kind: 'task.create',
          id: 't_mig04',
          expectedRevision: null,
          expectedStructuralRevision: postSnap.structuralRevision,
          values: { title: 'Post DO task', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
      ],
    });
    const afterPostWrite = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
    };
    expect(afterPostWrite.cursor.sequence).toBeGreaterThan(d1Dump.afterCursor.sequence);
  });

  it('enforces admin endpoint auth, maintenance guardrails, dryRun, and read-only HTTP 503 responses', async () => {
    const { d1 } = sqliteD1('fresh');
    const baseEnv: Env = {
      DB: d1,
      AUTH_TOKEN: 'owner-secret',
      STORAGE_BACKEND: 'd1',
      MAINTENANCE_READ_ONLY: 'false',
    };

    // Missing/wrong token on admin migrate endpoint -> 401
    const unauth = await worker.fetch(
      new Request('https://example.com/api/admin/migrate-d1-to-do', { method: 'POST' }),
      baseEnv,
    );
    expect(unauth.status).toBe(401);

    // Typo keys (e.g. dry_run) must be rejected cleanly with 400 rather than running live wipe
    const typoBody = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', {
        method: 'POST',
        body: JSON.stringify({ dry_run: true }),
      }),
      baseEnv,
    );
    expect(typoBody.status).toBe(400);
    expect((await typoBody.json<{ error: { code: string } }>()).error.code).toBe('invalid_input');

    // Non-owner / OAuth-shaped token fails before admin handler (401)
    const oauthRes = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', { method: 'POST', body: '{}' }, 'alo_at_fake'),
      baseEnv,
    );
    expect(oauthRes.status).toBe(401);

    // Live apply without MAINTENANCE_READ_ONLY="true" -> 409
    const notFrozen = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', {
        method: 'POST',
        body: JSON.stringify({ dryRun: false }),
      }),
      baseEnv,
    );
    expect(notFrozen.status).toBe(409);
    expect((await notFrozen.json<{ error: { code: string } }>()).error.code).toBe('maintenance_mode_required');

    // Live apply when STORAGE_BACKEND="do" -> 409 already_on_do
    const alreadyDo = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', {
        method: 'POST',
        body: JSON.stringify({ dryRun: false }),
      }),
      { ...baseEnv, STORAGE_BACKEND: 'do', MAINTENANCE_READ_ONLY: 'true' },
    );
    expect(alreadyDo.status).toBe(409);
    expect((await alreadyDo.json<{ error: { code: string } }>()).error.code).toBe('already_on_do');

    // Seed a due duty on D1 so we can verify reads under MAINTENANCE_READ_ONLY do NOT materialize it
    const db = new DB(d1);
    await db.applyChanges({
      contractVersion: 2,
      commandId: 'c_roDuty01',
      actor: 'user',
      commands: [
        {
          kind: 'duty.create',
          id: 'd_ro001',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: {
            title: 'Frozen duty',
            notes: null,
            kickoffNote: null,
            taskType: 'action',
            project: null,
            catchUp: 'next',
            schedule: { rrule: 'FREQ=DAILY', dtstart: '2020-01-01T09:00:00Z', timezone: 'UTC' },
          },
        },
      ],
    });
    const cursorBeforeFreeze = (await db.getWorkspaceSnapshot()).cursor;

    // dryRun=true succeeds even when MAINTENANCE_READ_ONLY="false"
    const dryRes = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', {
        method: 'POST',
        body: JSON.stringify({ dryRun: true }),
      }),
      baseEnv,
    );
    expect(dryRes.status).toBe(200);
    const dryJson = await dryRes.json<{ ok: boolean; dryRun: boolean; source: { snapshotChecksum: string } }>();
    expect(dryJson.ok).toBe(true);
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.source.snapshotChecksum).toMatch(/^[0-9a-f]{64}$/);

    // A non-default workspaceKey would strand the data in a DO that requests never read.
    const otherKeyRes = await worker.fetch(
      authedRequest('https://example.com/api/admin/migrate-d1-to-do', {
        method: 'POST',
        body: JSON.stringify({ dryRun: true, workspaceKey: 'owner:other' }),
      }),
      baseEnv,
    );
    expect(otherKeyRes.status).toBe(400);

    // Under MAINTENANCE_READ_ONLY="true": writes -> 503 Retry-After: 5; reads succeed and do not materialize
    const frozenEnv: Env = { ...baseEnv, MAINTENANCE_READ_ONLY: 'true' };

    const writeChanges = await worker.fetch(
      authedRequest('https://example.com/api/v2/changes', { method: 'POST', body: '{}' }),
      frozenEnv,
    );
    expect(writeChanges.status).toBe(503);
    expect(writeChanges.headers.get('Retry-After')).toBe('5');

    const writeRestore = await worker.fetch(
      authedRequest('https://example.com/api/v2/restore', { method: 'POST', body: '{}' }),
      frozenEnv,
    );
    expect(writeRestore.status).toBe(503);
    expect(writeRestore.headers.get('Retry-After')).toBe('5');

    const mcpMutate = await worker.fetch(
      authedRequest('https://example.com/mcp', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'add_task', arguments: { title: 'Blocked during maintenance' } },
        }),
      }),
      frozenEnv,
    );
    expect(mcpMutate.status).toBe(503);
    expect(mcpMutate.headers.get('Retry-After')).toBe('5');

    const capRead = await worker.fetch(authedRequest('https://example.com/api/v2/capabilities'), frozenEnv);
    expect(capRead.status).toBe(200);

    const snapRead = await worker.fetch(authedRequest('https://example.com/api/v2/sync/snapshot'), frozenEnv);
    expect(snapRead.status).toBe(200);
    const snapBody = await snapRead.json<{ cursor: { epoch: number; sequence: number } }>();
    expect(snapBody.cursor).toEqual(cursorBeforeFreeze);

    const mcpFind = await worker.fetch(
      authedRequest('https://example.com/mcp', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'find', arguments: { entity: 'task' } },
        }),
      }),
      frozenEnv,
    );
    expect(mcpFind.status).toBe(200);
    const mcpFindBody = await mcpFind.json<{ result: { isError?: boolean } }>();
    expect(mcpFindBody.result.isError).not.toBe(true);

    const mcpAdminMutate = await worker.fetch(
      authedRequest('https://example.com/mcp/admin', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'restore_workspace', arguments: {} },
        }),
      }),
      frozenEnv,
    );
    expect(mcpAdminMutate.status).toBe(503);
    expect(mcpAdminMutate.headers.get('Retry-After')).toBe('5');

    const signedUiUrl = await signUrl('https://example.com', '/ui/complete/t_any01', 'owner-secret');
    const uiComplete = await worker.fetch(new Request(signedUiUrl, { method: 'POST' }), frozenEnv);
    expect(uiComplete.status).toBe(503);
    expect(uiComplete.headers.get('Retry-After')).toBe('5');

    await handleScheduled(frozenEnv);

    const cursorAfterReads = (await db.getWorkspaceSnapshot()).cursor;
    expect(cursorAfterReads).toEqual(cursorBeforeFreeze);

    // Invalid method still blocked appropriately
    const badMethod = await handleMigrateD1ToDo(
      new Request('https://example.com/api/admin/migrate-d1-to-do', { method: 'GET' }),
      frozenEnv,
    );
    expect(badMethod.status).toBe(405);
  });
});
