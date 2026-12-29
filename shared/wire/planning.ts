import * as v from 'valibot';
import { MAX_TASK_DEPTH } from '../hierarchy';
import { CLIENT_PROTOCOL, MIN_SYNC_READ_PROTOCOL, MIN_WRITE_PROTOCOL } from './clientVersion';
import { SyncResetSchema } from './syncCursor';
import { EntitySnapshotSchema, LinkSnapshotSchema } from './versions';
import { EventInstantSchema, LocalDateSchema, LocalTimeSchema, MinuteInstantSchema, PositiveMinutesSchema, RevisionSchema, parseSchema } from '../parse';
import { TimezoneSchema } from '../parse/time';
import { RelativeOffsetSchema, TaskDateRoleSchema, TemporalPointSchema } from '../temporal';

export const CONTRACT_VERSION = 2;
export const DisambiguationSchema = v.picklist(['earlier', 'later', 'reject']);
export const WorkingHoursSchema = v.pipe(v.strictObject({
  weekday: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(7)),
  start: LocalTimeSchema, end: LocalTimeSchema,
}), v.check(value => value.end > value.start, 'Split overnight working hours at midnight.'));
export const PlanningSettingsSchema = v.strictObject({
  timezone: TimezoneSchema,
  workingHours: v.pipe(v.array(WorkingHoursSchema), v.maxLength(28)),
  bufferMinutes: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1_440)),
  revision: RevisionSchema,
});
export type PlanningSettings = v.InferOutput<typeof PlanningSettingsSchema>;
export const parsePlanningSettings = (input: unknown) => parseSchema(PlanningSettingsSchema, input);
export const CapabilitiesInputSchema = v.strictObject({ timezone: v.optional(TimezoneSchema) });
export const ResolveTimeInputSchema = v.variant('kind', [
  v.strictObject({ kind: v.literal('wall_time'), date: LocalDateSchema, time: LocalTimeSchema, timezone: v.optional(TimezoneSchema), disambiguation: v.optional(DisambiguationSchema) }),
  v.strictObject({ kind: v.literal('date_boundary'), date: LocalDateSchema, role: TaskDateRoleSchema, timezone: v.optional(TimezoneSchema) }),
  v.pipe(
    v.strictObject({ kind: v.literal('offset'), point: TemporalPointSchema, offset: RelativeOffsetSchema, dateAnchorTime: v.optional(LocalTimeSchema), disambiguation: v.optional(DisambiguationSchema) }),
    v.forward(v.check(input => (input.offset.kind === 'elapsed_minutes' && input.point.kind === 'date')
      ? input.dateAnchorTime !== undefined : input.dateAnchorTime === undefined,
    'dateAnchorTime is required only for elapsed offsets from a date and is forbidden otherwise.'), ['dateAnchorTime']),
  ),
]);
export type ResolveTimeInput = v.InferOutput<typeof ResolveTimeInputSchema>;
export const TimezoneSourceSchema = v.picklist(['request', 'workspace', 'fallback_utc']);
export type TimezoneSource = v.InferOutput<typeof TimezoneSourceSchema>;
export const ContractErrorSchema = v.strictObject({
  code: v.string(), path: v.array(v.string()), message: v.string(), retryable: v.boolean(), recoveryHint: v.string(),
});
/** Bump when the set of default-endpoint tools changes shape. */
export const TOOL_SURFACE_VERSION = 17;
/** Bump when command kinds or their schemas change. */
export const COMMAND_CATALOG_VERSION = 10;
export const CapabilitiesSchema = v.strictObject({
  contractVersion: v.literal(2), serverNow: EventInstantSchema, timezone: TimezoneSchema,
  timezoneSource: TimezoneSourceSchema, setupRequired: v.boolean(),
  features: v.strictObject({ temporalResolution: v.literal(true), reliableCommands: v.literal(true), hierarchy: v.literal(true), taskDates: v.literal(true), timeblocks: v.literal(false), reminders: v.literal(true), seriesMaterialization: v.literal(true), deltaSync: v.literal(true) }),
  clientProtocol: v.strictObject({ current: v.literal(CLIENT_PROTOCOL), minimumWrite: v.literal(MIN_WRITE_PROTOCOL), minimumSyncRead: v.literal(MIN_SYNC_READ_PROTOCOL) }),
  limits: v.strictObject({ atomicStatements: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER))), maxHierarchyDepth: v.literal(MAX_TASK_DEPTH), maxPreviewRows: v.literal(500), maxDurationMinutes: PositiveMinutesSchema }),
  delivery: v.strictObject({ inbox: v.literal('available'), backgroundEnabled: v.boolean() }),
  recurrencePolicy: v.strictObject({ gap: v.literal('skip'), fold: v.literal('earlier') }),
  toolSurface: v.strictObject({ version: v.literal(TOOL_SURFACE_VERSION), commandCatalog: v.literal(COMMAND_CATALOG_VERSION), adminEndpoint: v.literal('/mcp/admin') }),
});
export type Capabilities = v.InferOutput<typeof CapabilitiesSchema>;
export const parseCapabilities = (input: unknown) => parseSchema(CapabilitiesSchema, input);
export const TimeResolutionSchema = v.strictObject({
  contractVersion: v.literal(2), serverNow: EventInstantSchema, timezone: TimezoneSchema, timezoneSource: TimezoneSourceSchema,
  at: MinuteInstantSchema, comparison: v.picklist(['inclusive', 'exclusive']),
});
export type TimeResolution = v.InferOutput<typeof TimeResolutionSchema>;
export const parseTimeResolution = (input: unknown) => parseSchema(TimeResolutionSchema, input);

export const FoundationErrorSchema = v.strictObject({
  ...ContractErrorSchema.entries,
  retryable: v.boolean(),
  details: v.optional(v.array(v.strictObject({ code: v.string(), path: v.array(v.string()), message: v.string() }))),
  alternatives: v.optional(v.array(v.strictObject({ at: MinuteInstantSchema, date: LocalDateSchema, time: LocalTimeSchema }))),
  currentSettings: v.optional(v.nullable(PlanningSettingsSchema)),
  expectedRevision: v.optional(v.nullable(RevisionSchema)),
  currentEntity: v.optional(EntitySnapshotSchema),
  currentLink: v.optional(LinkSnapshotSchema),
  expectedStructuralRevision: v.optional(RevisionSchema),
  requiredStatements: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER))),
  syncReset: v.optional(SyncResetSchema),
});

export const FoundationErrorEnvelopeSchema = v.pipe(v.strictObject({ contractVersion: v.literal(2), error: FoundationErrorSchema }),
  v.check(value => (value.error.code === 'sync_reset_required') === (value.error.syncReset !== undefined), 'Sync reset errors require reset diagnostics.'));
export type FoundationErrorDetail = v.InferOutput<typeof FoundationErrorSchema>;
export const parseFoundationErrorEnvelope = (input: unknown) => parseSchema(FoundationErrorEnvelopeSchema, input);
