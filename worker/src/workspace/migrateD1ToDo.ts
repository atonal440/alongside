import { readWorkspaceSnapshot } from '../storage/sync';
import type { Env } from '../index';
import { DEFAULT_WORKSPACE_NAME, DoWorkspaceBackend, resolveWorkspaceStub } from './doBackend';
import {
  WORKSPACE_TABLE_COLUMNS,
  workspaceSnapshotChecksum,
  type RawWorkspaceDump,
  type WorkspaceSequenceTable,
} from './exportRestore';
import { WORKSPACE_TABLES, type WorkspaceTableName } from './migrations';

export interface D1WorkspaceDumpResult {
  dump: RawWorkspaceDump;
  beforeCursor: { epoch: number; sequence: number; retentionFloor: number };
  afterCursor: { epoch: number; sequence: number; retentionFloor: number };
  tableCounts: Record<WorkspaceTableName, number>;
  snapshotChecksum: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function readD1Cursor(
  d1: D1Database,
): Promise<{ epoch: number; sequence: number; retentionFloor: number }> {
  const row = await d1
    .prepare('SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id = 1')
    .first<{ epoch: number; watermark: number; retention_floor: number }>();
  if (!row) throw new Error('Sync metadata is missing.');
  return { epoch: row.epoch, sequence: row.watermark, retentionFloor: row.retention_floor };
}

export async function dumpD1Workspace(d1: D1Database): Promise<D1WorkspaceDumpResult> {
  const beforeCursor = await readD1Cursor(d1);

  const tables = {} as Record<WorkspaceTableName, Record<string, unknown>[]>;
  const tableCounts = {} as Record<WorkspaceTableName, number>;
  for (const table of WORKSPACE_TABLES) {
    const columns = WORKSPACE_TABLE_COLUMNS[table];
    const result = await d1.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all<Record<string, unknown>>();
    tables[table] = result.results ?? [];
    tableCounts[table] = tables[table].length;
  }

  const sequences: Partial<Record<WorkspaceSequenceTable, number>> = {};
  try {
    const seqResult = await d1
      .prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('action_log', 'change_feed', 'sync_feed')")
      .all<{ name: WorkspaceSequenceTable; seq: number }>();
    for (const row of seqResult.results ?? []) {
      sequences[row.name] = Number(row.seq);
    }
  } catch {
    // Fresh SQLite databases may not have materialized `sqlite_sequence` yet.
  }

  const snapshot = await readWorkspaceSnapshot(d1);
  const snapshotChecksum = await workspaceSnapshotChecksum(snapshot);
  const afterCursor = await readD1Cursor(d1);

  return {
    dump: { tables, sequences },
    beforeCursor,
    afterCursor,
    tableCounts,
    snapshotChecksum,
  };
}

function sameCursor(
  a: { epoch: number; sequence: number; retentionFloor: number },
  b: { epoch: number; sequence: number; retentionFloor: number },
): boolean {
  return a.epoch === b.epoch && a.sequence === b.sequence && a.retentionFloor === b.retentionFloor;
}

export async function handleMigrateD1ToDo(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed.' } }, 405);
  }

  let parsedBody: Record<string, unknown> = {};
  const text = await request.text();
  if (text.trim().length > 0) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return json({ ok: false, error: { code: 'invalid_input', message: 'Invalid JSON request body.' } }, 400);
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return json({ ok: false, error: { code: 'invalid_input', message: 'Expected a JSON object body.' } }, 400);
    }
    parsedBody = raw as Record<string, unknown>;
  }

  if (parsedBody.dryRun !== undefined && typeof parsedBody.dryRun !== 'boolean') {
    return json({ ok: false, error: { code: 'invalid_input', message: 'dryRun must be a boolean.' } }, 400);
  }
  if (
    parsedBody.workspaceKey !== undefined &&
    (typeof parsedBody.workspaceKey !== 'string' || parsedBody.workspaceKey.length === 0)
  ) {
    return json({ ok: false, error: { code: 'invalid_input', message: 'workspaceKey must be a non-empty string.' } }, 400);
  }

  const dryRun = parsedBody.dryRun ?? false;
  const workspaceKey = parsedBody.workspaceKey ?? DEFAULT_WORKSPACE_NAME;

  if (!dryRun && env.STORAGE_BACKEND === 'do') {
    return json(
      { ok: false, error: { code: 'already_on_do', message: 'STORAGE_BACKEND is already set to "do".' } },
      409,
    );
  }
  if (!dryRun && env.MAINTENANCE_READ_ONLY !== 'true') {
    return json(
      {
        ok: false,
        error: {
          code: 'maintenance_mode_required',
          message: 'Set MAINTENANCE_READ_ONLY="true" before running live D1-to-DO migration.',
        },
      },
      409,
    );
  }

  const { dump, beforeCursor, afterCursor, tableCounts, snapshotChecksum } = await dumpD1Workspace(env.DB);
  if (!sameCursor(beforeCursor, afterCursor)) {
    return json(
      {
        ok: false,
        error: {
          code: 'd1_changed_during_dump',
          message: 'D1 sync cursor changed while dumping workspace; retry during a quiet read-only window.',
          beforeCursor,
          afterCursor,
        },
      },
      409,
    );
  }

  if (dryRun) {
    return json({
      ok: true,
      dryRun: true,
      workspaceKey,
      source: { tableCounts, snapshotChecksum, cursor: afterCursor },
    });
  }

  const doBackend = new DoWorkspaceBackend(resolveWorkspaceStub(env, workspaceKey));
  await doBackend.importRawD1Dump(dump);
  const target = await doBackend.getMigrationVerification();

  const matches =
    WORKSPACE_TABLES.every(table => target.tableCounts[table] === tableCounts[table]) &&
    sameCursor(target.cursor, afterCursor) &&
    target.snapshotChecksum === snapshotChecksum;

  if (!matches) {
    return json(
      {
        ok: false,
        error: { code: 'verification_mismatch', message: 'DO verification failed after raw D1 import.' },
        source: { tableCounts, snapshotChecksum, cursor: afterCursor },
        target,
      },
      500,
    );
  }

  return json({
    ok: true,
    dryRun: false,
    verified: true,
    workspaceKey,
    source: { tableCounts, snapshotChecksum, cursor: afterCursor },
    target,
  });
}
