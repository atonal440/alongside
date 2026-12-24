import 'fake-indexeddb/auto';
import { beforeEach, expect, test } from 'vitest';
import type { CalendarView } from '@shared/calendar';
import { idbClearCalendar, idbGetCalendar, idbPutCalendar } from '../../src/idb/calendar';
import { closeDb } from '../../src/idb/db';
import { calendarView } from '../helpers/calendar';
import { resetIdb } from '../helpers/idb';

beforeEach(async () => { closeDb(); await resetIdb(); });

test('keeps one calendar per server, and clears them all', async () => {
  await idbPutCalendar('https://a.example', calendarView());
  expect(await idbGetCalendar('https://a.example')).toEqual(calendarView());
  expect(await idbGetCalendar('https://b.example')).toBeNull();
  await idbClearCalendar();
  expect(await idbGetCalendar('https://a.example')).toBeNull();
});

test('ignores a stored calendar it cannot read', async () => {
  await idbPutCalendar('https://a.example', { ...calendarView(), state: 'from the future' } as unknown as CalendarView);
  expect(await idbGetCalendar('https://a.example')).toBeNull();
});
