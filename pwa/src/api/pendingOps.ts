import * as v from 'valibot';
import type { Result } from '@shared/result';
import { CommandIdSchema, IsoDateTimeSchema, parseSchema, type ValidationError } from '@shared/parse';
import { IntentSchema } from '../sync/intent';

/**
 * A reliable queued command. `base` is the revision of the written identity this command was made
 * against (null = it must not exist yet); `sent` is the exact envelope once a send was attempted,
 * so a retry after a lost response replays the same payload under the same command ID.
 */
const commandEntries = {
  created_at: IsoDateTimeSchema,
  attempts: v.number(),
  op: v.literal('command'),
  commandId: CommandIdSchema,
  intent: IntentSchema,
  base: v.nullable(v.number()),
  sent: v.optional(v.unknown()),
};

const PendingOpSchema = v.object({ id: v.optional(v.number()), ...commandEntries });
const StoredPendingOpSchema = v.object({ id: v.number(), ...commandEntries });

export type PendingOp = v.InferOutput<typeof PendingOpSchema>;
/** What a caller queues. `created_at` is given only when re-queueing a change made earlier, so it keeps its place in time. */
export type PendingOpPayload = Omit<PendingOp, 'id' | 'created_at' | 'attempts'> & Partial<Pick<PendingOp, 'created_at'>>;

/** A PendingOp that has been persisted in IndexedDB and therefore has an assigned numeric key. */
export type StoredPendingOp = v.InferOutput<typeof StoredPendingOpSchema>;

export function parsePendingOp(input: unknown): Result<PendingOp, ValidationError[]> {
  return parseSchema(PendingOpSchema, input);
}

export function parseStoredPendingOp(input: unknown): Result<StoredPendingOp, ValidationError[]> {
  return parseSchema(StoredPendingOpSchema, input);
}
