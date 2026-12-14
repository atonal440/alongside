import { ok, type Result } from '@shared/result';
import { MAX_TASK_DEPTH } from '@shared/hierarchy';
import { parseEventInstant, parseSchema, parseTimezone, type Timezone, type ValidationError } from '@shared/parse';
import { resolveDateBoundary, resolveOffset, resolveWallTime, type TimeError } from '@shared/temporal';
import { CLIENT_PROTOCOL, MIN_SYNC_READ_PROTOCOL, MIN_WRITE_PROTOCOL } from '@shared/wire/clientVersion';
import { COMMAND_CATALOG_VERSION, TOOL_SURFACE_VERSION, CapabilitiesSchema, type Capabilities, type PlanningSettings, type ResolveTimeInput, type TimeResolution, type TimezoneSource } from '@shared/wire/planning';

export interface FoundationError {
  code: string; path: string[]; message: string; retryable: false; recoveryHint: string;
  details?: ValidationError[];
  alternatives?: TimeError['alternatives'];
}
export function invalidInput(errors: ValidationError[]): FoundationError {
  return { code: 'invalid_input', path: errors[0]?.path ?? [], message: errors.map(error => error.message).join('; '), retryable: false, recoveryHint: 'Correct the reported input fields.', details: errors };
}
export function interpretedZone(request: Timezone | undefined, settings: PlanningSettings | null): { timezone: Timezone; timezoneSource: TimezoneSource } {
  if (request !== undefined) return { timezone: request, timezoneSource: 'request' };
  if (settings) return { timezone: settings.timezone, timezoneSource: 'workspace' };
  const utc = parseTimezone('UTC');
  if (!utc.ok) throw new Error('UTC must be supported.');
  return { timezone: utc.value, timezoneSource: 'fallback_utc' };
}
export interface CapabilityOptions {
  atomicStatements?: number | null;
  backgroundEnabled?: boolean;
}
export function getCapabilities(requestZone: Timezone | undefined, settings: PlanningSettings | null, now: string, options?: CapabilityOptions): Capabilities {
  const parsed = parseSchema(CapabilitiesSchema, {
    contractVersion: 2, serverNow: now, ...interpretedZone(requestZone, settings), setupRequired: settings === null,
    features: { temporalResolution: true, reliableCommands: true, hierarchy: true, taskDates: true, timeblocks: false, reminders: true, seriesMaterialization: true, deltaSync: true },
    clientProtocol: { current: CLIENT_PROTOCOL, minimumWrite: MIN_WRITE_PROTOCOL, minimumSyncRead: MIN_SYNC_READ_PROTOCOL },
    limits: { atomicStatements: options?.atomicStatements === undefined ? null : options.atomicStatements, maxHierarchyDepth: MAX_TASK_DEPTH, maxPreviewRows: 500, maxDurationMinutes: 525_600 },
    delivery: {
      inbox: 'available',
      backgroundEnabled: options?.backgroundEnabled !== false,
    },
    recurrencePolicy: { gap: 'skip', fold: 'earlier' },
    toolSurface: { version: TOOL_SURFACE_VERSION, commandCatalog: COMMAND_CATALOG_VERSION, adminEndpoint: '/mcp/admin' },
  });
  if (!parsed.ok) throw new Error('Invalid server capability configuration.');
  return parsed.value;
}
export function resolveTime(input: ResolveTimeInput, settings: PlanningSettings | null, now: string): Result<TimeResolution, FoundationError> {
  const zone = interpretedZone(input.kind === 'offset' ? input.point.timezone : input.timezone, settings);
  const event = parseEventInstant(now);
  if (!event.ok) throw new Error('Invalid server clock.');
  let resolution;
  switch (input.kind) {
    case 'wall_time': {
      const result = resolveWallTime(input.date, input.time, zone.timezone, input.disambiguation);
      resolution = result.ok ? ok({ at: result.value, comparison: 'inclusive' as const }) : result;
      break;
    }
    case 'date_boundary':
      resolution = resolveDateBoundary({ kind: 'date', date: input.date, timezone: zone.timezone }, input.role);
      break;
    case 'offset': {
      const result = resolveOffset(input.point, input.offset, input.dateAnchorTime, input.disambiguation);
      resolution = result.ok ? ok({ at: result.value, comparison: 'inclusive' as const }) : result;
      break;
    }
  }
  return resolution.ok ? ok({ contractVersion: 2, serverNow: event.value, ...zone, ...resolution.value }) : resolution;
}
