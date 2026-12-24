import * as v from 'valibot';
import { LocalDateSchema, parseSchema, type LocalDate } from './parse';

/**
 * Google Calendar events as Alongside keeps them: a read-only copy that the Worker refreshes. They are not tasks and
 * never enter the task sync, the history or a backup. See docs/shared/calendar.md.
 */

/** How far the copy reaches either side of now. */
export const CALENDAR_DAYS_BACK = 7;
export const CALENDAR_DAYS_AHEAD = 35;

const InstantSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/));
/** Only a link the browser may safely open. */
const LinkSchema = v.pipe(v.string(), v.maxLength(2000), v.startsWith('https://'));

/** `focus`: time set aside for work, so it is open for tasks. */
export const CALENDAR_EVENT_KINDS = ['event', 'focus', 'out_of_office', 'working_location', 'birthday'] as const;

const common = {
  id: v.pipe(v.string(), v.minLength(1)),
  /** The same for one meeting's copies on several calendars. */
  uid: v.pipe(v.string(), v.minLength(1)),
  title: v.string(),
  location: v.nullable(v.string()),
  url: v.nullable(LinkSchema),
  kind: v.picklist(CALENDAR_EVENT_KINDS),
  /** Takes up the time. Never true for an all-day event. */
  busy: v.boolean(),
  /** Not a firm yes: an unanswered invitation, a "maybe", or an event its owner marked tentative. */
  tentative: v.boolean(),
  /** The owner said no. Kept only so that `mergeEvents` can leave out the event's copies too; the apps never get one. */
  declined: v.optional(v.literal(true)),
};

/** `start` and `end` are UTC instants, or, when `allDay`, dates with `end` the day after the last. */
export const StoredCalendarEventSchema = v.variant('allDay', [
  v.object({ ...common, allDay: v.literal(false), start: InstantSchema, end: InstantSchema }),
  v.object({ ...common, allDay: v.literal(true), start: LocalDateSchema, end: LocalDateSchema }),
]);
export type StoredCalendarEvent = v.InferOutput<typeof StoredCalendarEventSchema>;

const calendarId = { calendarId: v.string() };
export const CalendarEventSchema = v.intersect([StoredCalendarEventSchema, v.object(calendarId)]);
export type CalendarEvent = StoredCalendarEvent & { calendarId: string };

export const CalendarSourceSchema = v.object({
  id: v.string(),
  name: v.string(),
  color: v.nullable(v.pipe(v.string(), v.regex(/^#[0-9a-f]{6}$/i))),
  primary: v.boolean(),
  /** Whether its events are copied and shown. */
  selected: v.boolean(),
});
export type CalendarSource = v.InferOutput<typeof CalendarSourceSchema>;

export const CALENDAR_STATES = ['not_set_up', 'not_connected', 'connected', 'reconnect'] as const;
export const CalendarViewSchema = v.object({
  /**
   * `not_set_up`: the Worker has no Google client. `reconnect`: the sign-in no longer works (`problem` says why), and the
   * events are the last ones seen.
   */
  state: v.picklist(CALENDAR_STATES),
  /** The callback address to enter in the Google client. */
  redirectUri: v.string(),
  /** When every shown calendar was last read in full. */
  refreshedAt: v.nullable(v.string()),
  /** What went wrong at the last refresh, in words, if it was not complete. */
  problem: v.nullable(v.string()),
  /** Whether assistants connected over MCP may read the events. */
  assistants: v.boolean(),
  calendars: v.array(CalendarSourceSchema),
  events: v.array(CalendarEventSchema),
});
export type CalendarView = v.InferOutput<typeof CalendarViewSchema>;
export const parseCalendarView = (input: unknown) => parseSchema(CalendarViewSchema, input);

const order = (a: StoredCalendarEvent, b: StoredCalendarEvent) =>
  a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

/** The events of the shown calendars, soonest first, with a meeting that is on several of them listed once: from the primary calendar if it is there. One declined there is left out everywhere. */
export function mergeEvents(sources: readonly (CalendarSource & { events: readonly StoredCalendarEvent[] })[]): CalendarEvent[] {
  const seen = new Set<string>();
  return [...sources]
    .filter(source => source.selected)
    .sort((a, b) => Number(b.primary) - Number(a.primary) || a.id.localeCompare(b.id))
    .flatMap(source => {
      const key = (event: StoredCalendarEvent) => `${event.uid}\n${event.start}`;
      // Only against other calendars: repeats of one series share a uid, and one may have been moved onto another.
      const fresh = source.events.filter(event => !seen.has(key(event)));
      for (const event of fresh) if (!event.declined || source.primary) seen.add(key(event));
      return fresh.filter(event => !event.declined).map(event => ({ ...event, calendarId: source.id }));
    })
    .sort(order);
}

/** The dates an event touches in a time zone, from its first to its last. `dateOf` gives the date an instant falls on. */
export function eventDates(event: StoredCalendarEvent, dateOf: (instant: string) => string): { first: string; last: string } {
  if (event.allDay) return { first: event.start, last: dayBefore(event.end, event.start) };
  // One that ends at midnight is over by the next day. One with no length is on the day it starts.
  const end = event.end > event.start ? new Date(Date.parse(event.end) - 1).toISOString() : event.start;
  return { first: dateOf(event.start), last: dateOf(end) };
}

/** The date before `end`, but never before `start`: Google takes an all-day event whose end is its start as one day. */
function dayBefore(end: LocalDate, start: LocalDate): string {
  const day = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return day < start ? start : day;
}
