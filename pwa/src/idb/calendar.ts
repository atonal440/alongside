import { parseCalendarView, type CalendarView } from '@shared/calendar';
import { idbTx } from './db';

/** The last calendar the server sent, so events show at once and offline. One record per server. */

export async function idbPutCalendar(apiBase: string, view: CalendarView): Promise<void> {
  await idbTx('calendar_cache', 'readwrite', store => store.put({ id: apiBase, view }));
}

/** Null when there is none, or when another version wrote one this build can't read. The next read replaces it. */
export async function idbGetCalendar(apiBase: string): Promise<CalendarView | null> {
  const record = await idbTx<unknown>('calendar_cache', 'readonly', store => store.get(apiBase));
  if (record === undefined) return null;
  const parsed = parseCalendarView((record as { view?: unknown } | null)?.view);
  return parsed.ok ? parsed.value : null;
}

export async function idbClearCalendar(): Promise<void> {
  await idbTx('calendar_cache', 'readwrite', store => store.clear());
}
