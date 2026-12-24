import type { CalendarEvent, CalendarView } from '@shared/calendar';

/** A local time as the server writes instants, whatever zone the tests run in. */
export const at = (day: string, time: string) => new Date(`${day}T${time}:00`).toISOString().replace('.000Z', 'Z');

type Timed = Extract<CalendarEvent, { allDay: false }>;
type AllDay = Extract<CalendarEvent, { allDay: true }>;
const common = { location: null, url: null, kind: 'event' as const, busy: true, tentative: false, calendarId: 'c_home' };

export const timedEvent = (id: string, start: string, end: string, extra: Partial<Timed> = {}): CalendarEvent =>
  ({ ...common, id, uid: id, title: id, allDay: false, start, end, ...extra });
export const allDayEvent = (id: string, start: string, end: string, extra: Partial<Omit<AllDay, 'start' | 'end'>> = {}): CalendarEvent =>
  ({ ...common, busy: false, id, uid: id, title: id, allDay: true, start: start as AllDay['start'], end: end as AllDay['end'], ...extra });

export const calendarView = (extra: Partial<CalendarView> = {}): CalendarView => ({
  state: 'connected', redirectUri: 'http://test.example/google/callback', refreshedAt: '2026-12-22T10:00:00Z', problem: null, assistants: false,
  calendars: [
    { id: 'c_home', name: 'Home', color: '#336699', primary: true, selected: true },
    { id: 'c_club', name: 'Chess club', color: null, primary: false, selected: false },
  ],
  events: [], ...extra,
});
