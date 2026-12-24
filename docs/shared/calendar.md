# shared/calendar.ts

The calendar events that the Worker sends to the apps, with their parser. Tests use made-up events: the repository is
public, so real calendar data must never enter it.

- **`CalendarView`** is the reply of `GET /api/v2/calendar`: the connection's `state`, when it was last read in full, the
  calendars, and the events of the shown ones. `parseCalendarView` checks it at the network and at the PWA's IndexedDB.
- **`CalendarEvent`** has UTC instants, or dates when `allDay`, with `end` the day after the last. `busy` is false for
  all-day events, events marked as free, and focus time, which is open for tasks. `tentative` covers an unanswered or
  "maybe" invitation.
- **`mergeEvents`** lists a meeting once when it is on several shown calendars, from the primary one if it is there.
- **`eventDates`** gives the days an event touches in a time zone. An event that ends at midnight is not on the next day.
- **`CALENDAR_DAYS_BACK`** and **`CALENDAR_DAYS_AHEAD`** say how far the copy reaches.

See [the Worker side](../worker/calendar.md).
