import * as v from 'valibot';
import { FilterIdSchema, RevisionSchema, nonEmptyStringSchema } from '../parse';
import { TaskQuerySchema } from '../taskQuery';
import { FILTER_TITLE_MAX, RowPositionSchema } from './rows';

/** Commands for saved filters. `commands.ts` adds them to the envelope. */

export const FilterValuesSchema = v.strictObject({
  title: nonEmptyStringSchema(FILTER_TITLE_MAX),
  /** Sort key, ascending; null sorts after positioned filters, oldest first. */
  position: RowPositionSchema,
  query: TaskQuerySchema,
});
/** Creates a filter (`expectedRevision` null) or replaces everything in one. */
export const FilterSetCommandSchema = v.strictObject({
  kind: v.literal('filter.set'), id: FilterIdSchema, expectedRevision: v.nullable(RevisionSchema), values: FilterValuesSchema,
});
export const FilterDeleteCommandSchema = v.strictObject({ kind: v.literal('filter.delete'), id: FilterIdSchema, expectedRevision: RevisionSchema });
export const FILTER_COMMAND_SCHEMAS = [FilterSetCommandSchema, FilterDeleteCommandSchema] as const;
