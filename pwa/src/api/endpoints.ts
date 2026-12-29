import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { parseWorkspaceSnapshot, parseWorkspaceDelta, type WorkspaceSnapshot, type WorkspaceDelta, type WorkspaceDeltaInput } from '@shared/wire/sync';
import { parseChangesResult, type ChangesResult, type CommandEnvelope } from '@shared/wire/commands';
import { parseEntitySnapshot, type EntityReadKey, type EntitySnapshot } from '@shared/wire/versions';
import { parseRestorePoints, parseRollbackResult, type RestorePoints, type RollbackResult, type RollbackTarget } from '@shared/wire/restorePoints';
import { parseWorkspaceRestoreResult, type WorkspaceRestoreResult } from '@shared/wire/workspaceRestore';
import type { WorkspaceExport } from '@shared/wire/workspaceExport';
import type { SyncCursor } from '@shared/wire/syncCursor';
import * as v from 'valibot';
import { parseSchema, type ValidationError } from '@shared/parse';
import type { Result } from '@shared/result';
import { apiRequest, type ApiConfig } from './client';
import type { ApiErrorBody, ApiResult } from './result';

function jsonBody(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) };
}

const LegacyErrorSchema = v.object({
  error: v.string(),
  details: v.optional(v.array(v.object({ code: v.string(), path: v.array(v.string()), message: v.string() }))),
});

function parseFoundationError(raw: unknown): Result<ApiErrorBody, ValidationError[]> {
  // Auth/gateway errors may predate v2. Only unversioned string envelopes use
  // this validated fallback; declared v2 and all other JSON use the v2 parser.
  if (raw !== null && typeof raw === 'object' && !('contractVersion' in raw)
    && 'error' in raw && typeof raw.error === 'string') {
    const legacy = parseSchema(LegacyErrorSchema, raw);
    return legacy.ok ? { ok: true, value: { error: legacy.value.error, ...(legacy.value.details === undefined ? {} : { details: legacy.value.details }) } } : legacy;
  }
  const parsed = parseFoundationErrorEnvelope(raw);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: {
      error: parsed.value.error.message,
      contractError: parsed.value.error,
      ...(parsed.value.error.details === undefined ? {} : { details: parsed.value.error.details }),
    },
  };
}

const QuickAddInterpretationSchema = v.object({
  title: v.string(),
  notes: v.nullable(v.string()),
  task_type: v.picklist(['action', 'plan']),
});
export type QuickAddInterpretation = v.InferOutput<typeof QuickAddInterpretationSchema>;

// A download is saved as it came: a part this build does not know must reach the file, not block it.
const DownloadSchema = v.looseObject({ version: v.number(), exported_at: v.string(), tasks: v.array(v.unknown()) });

export const api = {
  workspaceSnapshot(config: ApiConfig): Promise<ApiResult<WorkspaceSnapshot>> {
    return apiRequest('/api/v2/sync/snapshot', {}, config, parseWorkspaceSnapshot, parseFoundationError);
  },

  workspaceDelta(body: WorkspaceDeltaInput, config: ApiConfig): Promise<ApiResult<WorkspaceDelta>> {
    return apiRequest('/api/v2/sync/delta', jsonBody(body), config, raw => {
      const parsed = parseWorkspaceDelta(raw);
      if (!parsed.ok) return parsed;
      const result = parsed.value;
      if (result.from.epoch !== body.cursor.epoch || result.from.sequence !== body.cursor.sequence
        || (body.watermark !== undefined && (result.watermark.epoch !== body.watermark.epoch || result.watermark.sequence !== body.watermark.sequence))
        || result.changes.length > (body.limit ?? 100)
        || result.changes.some(change => change.sequence <= body.cursor.sequence || change.sequence > result.cursor.sequence)) {
        return { ok: false, error: [{ code: 'sync_delta_mismatch', path: [], message: 'Workspace delta does not match the requested cursor or watermark.' }] };
      }
      return parsed;
    }, parseFoundationError);
  },

  entity(body: EntityReadKey, config: ApiConfig): Promise<ApiResult<EntitySnapshot>> {
    return apiRequest('/api/v2/entity', jsonBody(body), config, raw => {
      const parsed = parseEntitySnapshot(raw);
      if (!parsed.ok) return parsed;
      const snapshot = parsed.value;
      const matches = snapshot.entity === body.entity && snapshot.id === body.id;
      return matches ? parsed : { ok: false, error: [{ code: 'entity_mismatch', path: [], message: 'Entity response does not match the requested entity.' }] };
    }, parseFoundationError);
  },

  applyChanges(body: CommandEnvelope, config: ApiConfig): Promise<ApiResult<ChangesResult>> {
    return apiRequest('/api/v2/changes', jsonBody(body), config, parseChangesResult, parseFoundationError);
  },

  /** Title, notes and task type for the text the quick-add parser left over (Workers AI). Any non-ok result means: keep the parser's own reading. */
  interpretQuickAdd(rest: string, config: ApiConfig, signal?: AbortSignal): Promise<ApiResult<QuickAddInterpretation>> {
    return apiRequest('/api/v2/quick-add/interpret', { ...jsonBody({ rest }), ...(signal ? { signal } : {}) }, config, raw => parseSchema(QuickAddInterpretationSchema, raw));
  },

  exportWorkspace(config: ApiConfig): Promise<ApiResult<v.InferOutput<typeof DownloadSchema>>> {
    return apiRequest('/api/v2/export', {}, config, raw => parseSchema(DownloadSchema, raw), parseFoundationError);
  },

  /** Replace the whole workspace with an export, or only check that it would work. Refused if anything changed after `expectedCursor`. */
  restoreWorkspace(mode: 'preflight' | 'apply', document: WorkspaceExport, expectedCursor: SyncCursor, config: ApiConfig): Promise<ApiResult<WorkspaceRestoreResult>> {
    return apiRequest('/api/v2/restore', jsonBody({ contractVersion: 2, mode, expectedCursor, document }), config, raw => {
      const parsed = parseWorkspaceRestoreResult(raw);
      return !parsed.ok || parsed.value.mode === mode ? parsed
        : { ok: false, error: [{ code: 'restore_mode_mismatch', path: ['mode'], message: 'The restore result is for another mode.' }] };
    }, parseFoundationError);
  },

  restorePoints(config: ApiConfig): Promise<ApiResult<RestorePoints>> {
    return apiRequest('/api/v2/restore-points', {}, config, parseRestorePoints, parseFoundationError);
  },

  rollBack(target: RollbackTarget, config: ApiConfig): Promise<ApiResult<RollbackResult>> {
    return apiRequest('/api/v2/rollback', jsonBody({ contractVersion: 2, target }), config, parseRollbackResult, parseFoundationError);
  },
};
