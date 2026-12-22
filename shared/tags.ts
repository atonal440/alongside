import type { TagId } from './parse';

/** Tag names are compared without regard to case, surrounding space or how an accent is encoded: "Phone" and "phone " are one tag. */
export const tagTitleKey = (title: string): string => title.normalize('NFC').trim().toLowerCase();

/** The ids in a row's `tag_ids`, which the row schema has already validated. */
export const tagIdsOf = (row: { tag_ids: string }): TagId[] => (row.tag_ids === '[]' ? [] : JSON.parse(row.tag_ids) as TagId[]);

/** Positioned tags first, then by name. */
export function compareTags(a: { id: string; title: string; position: number | null }, b: { id: string; title: string; position: number | null }): number {
  return (a.position === null ? 1 : 0) - (b.position === null ? 1 : 0) || (a.position ?? 0) - (b.position ?? 0)
    || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
