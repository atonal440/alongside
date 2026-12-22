import * as v from 'valibot';
import { DutyIdSchema, RevisionSchema, TaskIdSchema } from '../parse';

/**
 * Rows a command changes besides the one it names, each with the revision the sender expects. A client predicts the
 * revisions of what it has queued, so the worker must change exactly the rows the client listed or refuse the command.
 * A command without the list comes from a client that predates it, and is refused when there are rows to list.
 */
export const AffectedRowSchema = v.variant('entity', [
  v.strictObject({ entity: v.literal('task'), id: TaskIdSchema, expectedRevision: RevisionSchema }),
  v.strictObject({ entity: v.literal('duty'), id: DutyIdSchema, expectedRevision: RevisionSchema }),
]);
export type AffectedRow = v.InferOutput<typeof AffectedRowSchema>;
export const AffectedRowsSchema = v.pipe(v.array(AffectedRowSchema), v.maxLength(9_999),
  v.check(rows => new Set(rows.map(row => `${row.entity}:${row.id}`)).size === rows.length, 'Each affected row may be listed once.'));

/** The first row on which the sender's list and the real one disagree, or null when they match. */
export function affectedMismatch(
  expected: readonly AffectedRow[] | undefined,
  actual: readonly { entity: AffectedRow['entity']; id: string; revision: number }[],
): { entity: AffectedRow['entity']; id: string } | null {
  const listed = new Map((expected ?? []).map(row => [`${row.entity}:${row.id}`, row]));
  for (const row of actual) {
    const key = `${row.entity}:${row.id}`;
    if (listed.get(key)?.expectedRevision !== row.revision) return { entity: row.entity, id: row.id };
    listed.delete(key);
  }
  const extra = [...listed.values()][0];
  return extra === undefined ? null : { entity: extra.entity, id: extra.id };
}
