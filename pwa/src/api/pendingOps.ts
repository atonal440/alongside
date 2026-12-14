import * as v from 'valibot';
import type { Result } from '@shared/result';
import { parseSchema, type ValidationError } from '@shared/parse';
import { IntentSchema, type Intent } from '../sync/intent';

/**
 * A reliable queued command. `base` is the revision of the written identity this command was made
 * against (null = it must not exist yet); `sent` is the exact envelope once a send was attempted,
 * so a retry after a lost response replays the same payload under the same command ID.
 */
export interface PendingOpPayload {
  op: 'command';
  commandId: string;
  intent: Intent;
  base: number | null;
  sent?: unknown;
}

export type PendingOp = { id?: number; created_at: string; attempts: number } & PendingOpPayload;

/** A PendingOp that has been persisted in IndexedDB and therefore has an assigned numeric key. */
export type StoredPendingOp = PendingOp & { id: number };

const commandEntries = {
  created_at: v.string(),
  attempts: v.number(),
  op: v.literal('command'),
  commandId: v.string(),
  intent: IntentSchema,
  base: v.nullable(v.number()),
  sent: v.optional(v.unknown()),
};

const PendingOpSchema = v.object({ id: v.optional(v.number()), ...commandEntries });
const StoredPendingOpSchema = v.object({ id: v.number(), ...commandEntries });

export function parsePendingOp(input: unknown): Result<PendingOp, ValidationError[]> {
  return parseSchema(PendingOpSchema, input) as Result<PendingOp, ValidationError[]>;
}

export function parseStoredPendingOp(input: unknown): Result<StoredPendingOp, ValidationError[]> {
  return parseSchema(StoredPendingOpSchema, input) as Result<StoredPendingOp, ValidationError[]>;
}
