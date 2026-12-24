import { parseFoundationErrorEnvelope } from '@shared/wire/planning';
import { parseWorkspaceSnapshot, parseWorkspaceDelta, type WorkspaceSnapshot, type WorkspaceDelta, type WorkspaceDeltaInput } from '@shared/wire/sync';
import { parseChangesResult, type ChangesResult, type CommandEnvelope } from '@shared/wire/commands';
import { parseEntitySnapshot, type EntityReadKey, type EntitySnapshot } from '@shared/wire/versions';
import { CalendarViewSchema, parseCalendarView, type CalendarView } from '@shared/calendar';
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

const CalendarConnectSchema = v.object({ url: v.pipe(v.string(), v.startsWith('https://accounts.google.com/')) });
const CalendarDisconnectSchema = v.object({
  ...CalendarViewSchema.entries,
  /** Whether Google confirmed that the access ended. */
  revoked: v.boolean(),
});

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

  calendar(config: ApiConfig): Promise<ApiResult<CalendarView>> {
    return apiRequest('/api/v2/calendar', {}, config, parseCalendarView, parseFoundationError);
  },

  /** `calendars`: the ids of every calendar to show. */
  calendarSettings(change: { calendars?: string[]; assistants?: boolean }, config: ApiConfig): Promise<ApiResult<CalendarView>> {
    return apiRequest('/api/v2/calendar/settings', jsonBody(change), config, parseCalendarView, parseFoundationError);
  },

  /** The address of Google's sign-in page, which comes back to `returnTo` with `?calendar=<outcome>`. */
  calendarConnect(returnTo: string, config: ApiConfig): Promise<ApiResult<{ url: string }>> {
    return apiRequest('/api/v2/calendar/connect', jsonBody({ returnTo }), config, raw => parseSchema(CalendarConnectSchema, raw), parseFoundationError);
  },

  calendarDisconnect(config: ApiConfig): Promise<ApiResult<CalendarView & { revoked: boolean }>> {
    return apiRequest('/api/v2/calendar/disconnect', { method: 'POST' }, config, raw => parseSchema(CalendarDisconnectSchema, raw), parseFoundationError);
  },
};
