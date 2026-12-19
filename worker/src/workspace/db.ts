import * as v from 'valibot';
import type { BaseIssue, BaseSchema, InferOutput } from 'valibot';
import { parseSchema, type ValidationError } from '@shared/parse';
import type { SqlDriver, SqlValue } from './sqlDriver';

export type SyncSchema<T> = BaseSchema<unknown, T, BaseIssue<unknown>>;

/** Thrown when a row read from SQLite fails its Valibot boundary schema. */
export class StoredRowValidationError extends Error {
  constructor(
    readonly label: string,
    readonly issues: ValidationError[],
  ) {
    // Paths and codes only: issue messages can echo the stored value, and this message can reach clients.
    super(`Stored row failed validation (${label}): ${issues.map(issue => `${issue.path.join('.') || '(row)'} [${issue.code}]`).join(', ')}`);
    this.name = 'StoredRowValidationError';
  }
}

export function decodeRow<TSchema extends SyncSchema<unknown>>(
  schema: TSchema,
  label: string,
  raw: unknown,
): InferOutput<TSchema> {
  const parsed = parseSchema(schema, raw);
  if (!parsed.ok) throw new StoredRowValidationError(label, parsed.error);
  return parsed.value;
}

export function queryRows<TSchema extends SyncSchema<unknown>>(
  driver: SqlDriver,
  schema: TSchema,
  label: string,
  sql: string,
  ...params: readonly SqlValue[]
): InferOutput<TSchema>[] {
  return driver.exec(sql, ...params).map(row => decodeRow(schema, label, row));
}

export function queryFirst<TSchema extends SyncSchema<unknown>>(
  driver: SqlDriver,
  schema: TSchema,
  label: string,
  sql: string,
  ...params: readonly SqlValue[]
): InferOutput<TSchema> | null {
  const row = driver.first(sql, ...params);
  return row === null ? null : decodeRow(schema, label, row);
}

export function queryOne<TSchema extends SyncSchema<unknown>>(
  driver: SqlDriver,
  schema: TSchema,
  label: string,
  sql: string,
  ...params: readonly SqlValue[]
): InferOutput<TSchema> {
  const row = driver.first(sql, ...params);
  if (row === null) throw new Error(`Expected row (${label}), but query returned none.`);
  return decodeRow(schema, label, row);
}

export function queryExists(
  driver: SqlDriver,
  sql: string,
  ...params: readonly SqlValue[]
): boolean {
  return driver.first(sql, ...params) !== null;
}

// Common scalar-row projections shared across workspace readers and stores.
export const SqlFlagSchema = v.union([v.literal(0), v.literal(1)]);
export const CountRowSchema = v.strictObject({ n: v.pipe(v.number(), v.safeInteger(), v.minValue(0)) });
export const ExistsFlagRowSchema = v.strictObject({ n: SqlFlagSchema });
export const StructuralRevisionRowSchema = v.strictObject({ structural_revision: v.pipe(v.number(), v.safeInteger(), v.minValue(0)) });
export const RevisionRowSchema = v.strictObject({ revision: v.pipe(v.number(), v.safeInteger(), v.minValue(0)) });
export const IdRowSchema = v.strictObject({ id: v.string() });
export const SyncMetadataRowSchema = v.strictObject({
  epoch: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  watermark: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
export const SyncCursorRowSchema = v.strictObject({
  epoch: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  watermark: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  retention_floor: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
