import * as v from 'valibot';
import { EventInstantSchema, parseSchema } from '../parse';

/** Cloudflare's point-in-time bookmark. */
const BookmarkSchema = v.pipe(v.string(), v.regex(/^[0-9a-z-]{8,200}$/i, 'Expected a restore point bookmark.'));
const MigrationIdsSchema = v.array(v.string());

export const RestorePointSchema = v.object({
  bookmark: BookmarkSchema,
  at: EventInstantSchema,
  /** What was about to happen when the point was kept. */
  reason: v.picklist(['migration', 'import', 'rollback']),
  /** The database changes that ran right after this point, for `migration`. */
  migrations: MigrationIdsSchema,
  /** Database changes the deployed version makes again as soon as this point is restored. */
  reapplies: MigrationIdsSchema,
  /** Database changes in this point that the deployed version does not know. */
  newer: MigrationIdsSchema,
});
export type RestorePoint = v.InferOutput<typeof RestorePointSchema>;

export const RestorePointsSchema = v.object({
  contractVersion: v.literal(2),
  /** False where the storage keeps no history, such as local development. */
  available: v.boolean(),
  /** The oldest time that can be restored, or null when none can. */
  earliest: v.nullable(EventInstantSchema),
  /** Newest first. */
  points: v.array(RestorePointSchema),
  /** Database changes the deployed version knows, with when each ran here. */
  migrations: v.array(v.object({ id: v.string(), at: EventInstantSchema })),
  /** Database changes in the workspace now that the deployed version does not know. */
  newer: MigrationIdsSchema,
});
export type RestorePoints = v.InferOutput<typeof RestorePointsSchema>;
export const parseRestorePoints = (input: unknown) => parseSchema(RestorePointsSchema, input);

export const RollbackTargetSchema = v.union([
  v.strictObject({ bookmark: BookmarkSchema }),
  v.strictObject({ at: EventInstantSchema }),
]);
export type RollbackTarget = v.InferOutput<typeof RollbackTargetSchema>;

export const RollbackInputSchema = v.strictObject({ contractVersion: v.literal(2), target: RollbackTargetSchema });
export const parseRollbackInput = (input: unknown) => parseSchema(RollbackInputSchema, input);

export const RollbackResultSchema = v.object({
  contractVersion: v.literal(2),
  rolledBack: v.literal(true),
  /** Restoring this bookmark undoes the rollback. It is also in the list of restore points. */
  undo: v.object({ bookmark: BookmarkSchema }),
});
export type RollbackResult = v.InferOutput<typeof RollbackResultSchema>;
export const parseRollbackResult = (input: unknown) => parseSchema(RollbackResultSchema, input);
