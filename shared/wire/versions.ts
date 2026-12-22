import * as v from 'valibot';
import { DutyIdSchema, FilterIdSchema, ReminderIdSchema, TagIdSchema, EventInstantSchema, LinkTypeSchema, ProjectIdSchema, RevisionSchema, TaskIdSchema, parseSchema } from '../parse';
import { DutyRowSchema, FilterRowSchema, ProjectRowSchema, ReminderRowSchema, TagRowSchema, TaskRowSchema, TaskLinkRowSchema } from './rows';

export const EntityKeySchema = v.variant('entity', [
  v.strictObject({ entity: v.literal('task'), id: TaskIdSchema }),
  v.strictObject({ entity: v.literal('project'), id: ProjectIdSchema }),
  v.strictObject({ entity: v.literal('duty'), id: DutyIdSchema }),
  v.strictObject({ entity: v.literal('reminder'), id: ReminderIdSchema }),
  v.strictObject({ entity: v.literal('tag'), id: TagIdSchema }),
  v.strictObject({ entity: v.literal('filter'), id: FilterIdSchema }),
  v.strictObject({ entity: v.literal('link'), from: TaskIdSchema, to: TaskIdSchema, linkType: LinkTypeSchema }),
]);
export type EntityKey = v.InferOutput<typeof EntityKeySchema>;
// JSON tuple encoding is shared with SQLite json_array, not delimiter joining.
export function entityStorageKey(key: EntityKey): string {
  return key.entity === 'link' ? JSON.stringify([key.from, key.to, key.linkType]) : key.id;
}
export const EntityVersionSchema = v.strictObject({ revision: RevisionSchema, deletedAt: v.nullable(EventInstantSchema) });
export type EntityVersion = v.InferOutput<typeof EntityVersionSchema>;
export const EntityVersionResponseSchema = v.strictObject({
  contractVersion: v.literal(2), key: EntityKeySchema,
  structuralRevision: RevisionSchema, version: v.nullable(EntityVersionSchema),
});
export type EntityVersionResponse = v.InferOutput<typeof EntityVersionResponseSchema>;
export const parseEntityKey = (input: unknown) => parseSchema(EntityKeySchema, input);
export const parseEntityVersionResponse = (input: unknown) => parseSchema(EntityVersionResponseSchema, input);

export const EntityReadKeySchema = v.variant('entity', [
  v.strictObject({ entity: v.literal('task'), id: TaskIdSchema }),
  v.strictObject({ entity: v.literal('project'), id: ProjectIdSchema }),
  v.strictObject({ entity: v.literal('duty'), id: DutyIdSchema }),
  v.strictObject({ entity: v.literal('reminder'), id: ReminderIdSchema }),
  v.strictObject({ entity: v.literal('tag'), id: TagIdSchema }),
  v.strictObject({ entity: v.literal('filter'), id: FilterIdSchema }),
]);
export type EntityReadKey = v.InferOutput<typeof EntityReadKeySchema>;
const snapshotEntries = { contractVersion: v.literal(2), structuralRevision: RevisionSchema, version: v.nullable(EntityVersionSchema) };
export const EntitySnapshotSchema = v.pipe(v.variant('entity', [
  v.strictObject({ ...snapshotEntries, entity: v.literal('task'), id: TaskIdSchema, row: v.nullable(TaskRowSchema) }),
  v.strictObject({ ...snapshotEntries, entity: v.literal('project'), id: ProjectIdSchema, row: v.nullable(ProjectRowSchema) }),
  v.strictObject({ ...snapshotEntries, entity: v.literal('duty'), id: DutyIdSchema, row: v.nullable(DutyRowSchema) }),
  v.strictObject({ ...snapshotEntries, entity: v.literal('reminder'), id: ReminderIdSchema, row: v.nullable(ReminderRowSchema) }),
  v.strictObject({ ...snapshotEntries, entity: v.literal('tag'), id: TagIdSchema, row: v.nullable(TagRowSchema) }),
  v.strictObject({ ...snapshotEntries, entity: v.literal('filter'), id: FilterIdSchema, row: v.nullable(FilterRowSchema) }),
]), v.check(value => value.row === null
  ? value.version === null || value.version.deletedAt !== null
  : value.row.id === value.id && value.version !== null && value.version.deletedAt === null,
'Entity content must match its identity and live/deleted version.'));
export type EntitySnapshot = v.InferOutput<typeof EntitySnapshotSchema>;
export const parseEntityReadKey = (input: unknown) => parseSchema(EntityReadKeySchema, input);
export const parseEntitySnapshot = (input: unknown) => parseSchema(EntitySnapshotSchema, input);

export const LinkKeySchema = v.strictObject({ entity: v.literal('link'), from: TaskIdSchema, to: TaskIdSchema, linkType: LinkTypeSchema });
export type LinkKey = v.InferOutput<typeof LinkKeySchema>;
export const parseLinkKey = (input: unknown) => parseSchema(LinkKeySchema, input);
export const LinkSnapshotSchema = v.pipe(v.strictObject({
  contractVersion: v.literal(2), key: LinkKeySchema, row: v.nullable(TaskLinkRowSchema),
  structuralRevision: RevisionSchema, version: v.nullable(EntityVersionSchema),
}), v.check(value => value.row === null ? value.version === null || value.version.deletedAt !== null
  : value.row.from_task_id === value.key.from && value.row.to_task_id === value.key.to && value.row.link_type === value.key.linkType
    && value.version !== null && value.version.deletedAt === null,
'Link content must agree with its key and live/deleted version.'));
export type LinkSnapshot = v.InferOutput<typeof LinkSnapshotSchema>;
export const parseLinkSnapshot = (input: unknown) => parseSchema(LinkSnapshotSchema, input);
