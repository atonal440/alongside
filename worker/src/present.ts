import { parseTemporalPointText } from '@shared/temporal';
import { tagIdsOf } from '@shared/tags';

const DATE_ROLE_FIELDS = new Set(['available_from', 'deadline']);

/**
 * Tool results show a task's date roles as TemporalPoint objects and its tags as a list, instead of the
 * canonical JSON text the row stores, so a caller never reads an escaped string. Applies to conversational tool output only: portable exports and the sync feed keep the
 * stored spelling so they round-trip byte for byte.
 */
export function presentRows(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(presentRows);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => {
    if (DATE_ROLE_FIELDS.has(key) && typeof field === 'string') {
      const point = parseTemporalPointText(field);
      return [key, point.ok ? point.value : field];
    }
    if (key === 'tag_ids' && typeof field === 'string') return [key, tagIdsOf({ tag_ids: field })];
    return [key, presentRows(field)];
  }));
}
