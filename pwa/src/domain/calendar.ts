import { eventDates, type CalendarEvent, type CalendarView } from '@shared/calendar';
import { localDateOf, localTimeOf } from '../utils/design';

/** Google Calendar events on the timeline, in the device's time zone. */

const DAY_MINUTES = 24 * 60;

/** A timed event cut to one day. */
export interface EventPart {
  event: CalendarEvent;
  startMin: number;
  endMin: number;
}

function minuteOf(instant: string): number {
  const at = new Date(instant);
  return at.getHours() * 60 + at.getMinutes();
}

/** What a day shows of the calendar. An event that takes up the whole day is listed with the all-day ones. */
export function eventsOn(events: readonly CalendarEvent[], day: string): { timed: EventPart[]; allDay: CalendarEvent[] } {
  const timed: EventPart[] = [];
  const allDay: CalendarEvent[] = [];
  for (const event of events) {
    const { first, last } = eventDates(event, localDateOf);
    if (day < first || day > last) continue;
    if (event.allDay) {
      allDay.push(event);
      continue;
    }
    const startMin = first === day ? minuteOf(event.start) : 0;
    // On its last day an event that ends at midnight has the minute 0 of the next day.
    const endMin = last === day ? minuteOf(event.end) || (event.end === event.start ? startMin : DAY_MINUTES) : DAY_MINUTES;
    if (startMin === 0 && endMin === DAY_MINUTES) allDay.push(event);
    // The clock can run backwards within an event on the night summer time ends.
    else timed.push({ event, startMin, endMin: Math.max(startMin, endMin) });
  }
  return { timed, allDay };
}

/** An event in one line: "Standup, 9:00 AM to 9:15 AM, Room 2, not confirmed". One that crosses midnight has its dates too. */
export function describeEvent(event: CalendarEvent, calendarName: string | undefined): string {
  const [from, to] = [localDateOf(event.start), localDateOf(event.end)];
  const when = (instant: string, day: string) => (from === to ? '' : `${day} `) + localTimeOf(instant);
  return [
    event.title,
    event.allDay ? 'all day' : `${when(event.start, from)} to ${when(event.end, to)}`,
    event.location,
    event.tentative ? 'not confirmed' : null,
    calendarName,
  ].filter(Boolean).join(', ');
}

/** What Google's sign-in page sent the browser back with, as `?calendar=`. See worker/src/calendar/routes.ts. */
const OUTCOMES: Record<string, string> = {
  connected: 'Google Calendar is connected.',
  declined: 'Google Calendar was not connected, because the sign-in was cancelled.',
  missing_permission: 'Google Calendar was not connected. Connect again and tick both calendar permissions on Google\'s page.',
  failed: 'Google Calendar could not be connected. Try again in a moment.',
};

/** The message for a `?calendar=` address, and the address without it. Null when it has none. */
export function calendarReturn(href: string): { message: string; url: string } | null {
  const url = new URL(href);
  const outcome = url.searchParams.get('calendar');
  if (outcome === null) return null;
  url.searchParams.delete('calendar');
  return { message: OUTCOMES[outcome] ?? OUTCOMES['failed']!, url: `${url.pathname}${url.search}${url.hash}` };
}

export const isCalendarConnected = (view: CalendarView | null): boolean => view?.state === 'connected' || view?.state === 'reconnect';
