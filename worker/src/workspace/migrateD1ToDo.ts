import { readWorkspaceSnapshot } from '../storage/sync';
import type { Env } from '../index';
import { resolveStorageBackend } from './backend';
import { DEFAULT_WORKSPACE_NAME, DoWorkspaceBackend, resolveWorkspaceStub } from './doBackend';
import {
  WORKSPACE_TABLE_COLUMNS,
  workspaceSnapshotChecksum,
  type RawWorkspaceDump,
  type WorkspaceSequenceTable,
} from './exportRestore';
import { D1_WORKSPACE_TABLES, WORKSPACE_TABLES, type WorkspaceTableName } from './migrations';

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

function parseCursorRow(row: Record<string, unknown> | undefined): {
  epoch: number;
  sequence: number;
  retentionFloor: number;
} {
  if (!row) throw new Error('Sync metadata is missing.');
  return {
    epoch: Number(row.epoch),
    sequence: Number(row.watermark),
    retentionFloor: Number(row.retention_floor),
  };
}

export async function dumpD1Workspace(d1: D1Database): Promise<D1WorkspaceDumpResult> {
  const batchStatements = [
    d1.prepare('SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id = 1'),
    ...D1_WORKSPACE_TABLES.map(table => d1.prepare(`SELECT ${WORKSPACE_TABLE_COLUMNS[table].join(', ')} FROM ${table}`)),
    d1.prepare('SELECT epoch, watermark, retention_floor FROM sync_metadata WHERE id = 1'),
  ];
  const batchResults = await d1.batch<Record<string, unknown>>(batchStatements);
  const beforeCursor = parseCursorRow(batchResults[0]?.results?.[0]);

  const tables = {} as Record<WorkspaceTableName, Record<string, unknown>[]>;
  const tableCounts = {} as Record<WorkspaceTableName, number>;
  for (const table of WORKSPACE_TABLES) { tables[table] = []; tableCounts[table] = 0; }
  D1_WORKSPACE_TABLES.forEach((table, index) => {
    const rows = batchResults[1 + index]?.results ?? [];
    tables[table] = rows;
    tableCounts[table] = rows.length;
  });

  const afterCursor = parseCursorRow(batchResults[1 + D1_WORKSPACE_TABLES.length]?.results?.[0]);

  const sequences: Partial<Record<WorkspaceSequenceTable, number>> = {};
  try {
    const seqResult = await d1
      .prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('action_log', 'change_feed', 'sync_feed')")
      .all<{ name: WorkspaceSequenceTable; seq: number }>();
    for (const row of seqResult.results ?? []) {
      sequences[row.name] = Number(row.seq);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!/no such table/i.test(msg)) throw error;
    // Fresh SQLite databases may not have materialized `sqlite_sequence` yet.
  }

  const snapshot = await readWorkspaceSnapshot(d1);
  const snapshotChecksum = await workspaceSnapshotChecksum(snapshot);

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

const ALLOWED_MIGRATE_KEYS = new Set(['dryRun', 'workspaceKey']);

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

  for (const key of Object.keys(parsedBody)) {
    if (!ALLOWED_MIGRATE_KEYS.has(key)) {
      return json({ ok: false, error: { code: 'invalid_input', message: `Unknown request parameter "${key}".` } }, 400);
    }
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

  if (parsedBody.workspaceKey !== undefined && parsedBody.workspaceKey !== DEFAULT_WORKSPACE_NAME) {
    // Normal requests always resolve the default workspace, so importing elsewhere would strand the data.
    return json(
      {
        ok: false,
        error: { code: 'invalid_input', message: `workspaceKey must be "${DEFAULT_WORKSPACE_NAME}"; requests only ever read that workspace.` },
      },
      400,
    );
  }

  const dryRun = parsedBody.dryRun ?? false;
  const workspaceKey = parsedBody.workspaceKey ?? DEFAULT_WORKSPACE_NAME;

  try {
    const storageBackend = resolveStorageBackend(env);
    if (!dryRun && storageBackend === 'do') {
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

    const sequencesValid =
      target.sequences.sync_feed >= Math.max(dump.sequences.sync_feed ?? 0, afterCursor.sequence) &&
      target.sequences.action_log >= (dump.sequences.action_log ?? 0) &&
      target.sequences.change_feed >= (dump.sequences.change_feed ?? 0);

    const matches =
      WORKSPACE_TABLES.every(table => target.tableCounts[table] === tableCounts[table]) &&
      sameCursor(target.cursor, afterCursor) &&
      target.snapshotChecksum === snapshotChecksum &&
      sequencesValid;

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
  } catch (error) {
    return json(
      {
        ok: false,
        error: {
          code: 'migration_failed',
          message: error instanceof Error ? error.message : 'Unexpected migration failure.',
        },
      },
      500,
    );
  }
}
