# Google Calendar (`worker/src/calendar/`)

Alongside can show the owner's Google Calendar events beside their tasks. It only reads: nothing here can change a
calendar. The events are a copy that the Worker refreshes, not tasks. See [the shared shapes](../shared/calendar.md) and
[the plan](../plans/day-planner.md) for what comes next.

## Setting it up

The Worker needs its own Google client. It is free, and it keeps your calendar between you, Google and your Worker.

1. In the web app, open Settings and copy the redirect address from the Google Calendar card. It is your Worker's address followed by
   `/google/callback`.
2. In the [Google Cloud console](https://console.cloud.google.com/), make a new project with the account whose calendar
   you want. Use a new one, because the audience in step 4 is chosen once for each project.
3. Under **APIs & Services > Library**, enable the **Google Calendar API**.
4. Open **Google Auth Platform**, press **Get started**, and choose the **Personal** audience if it is offered. If it is
   not, choose **External**, then **Publish app** so that it is in production: while it is in testing, Google ends the
   sign-in after seven days. You will see a warning that the app is not verified, which is expected for your own app.
5. Under **Clients**, create a client of type **Web application** and paste the address from step 1 under **Authorized
   redirect URIs**.
6. In `worker/`, run `npx wrangler secret put GOOGLE_CLIENT_ID` and then `npx wrangler secret put GOOGLE_CLIENT_SECRET`,
   and paste each value when asked. Never put them in the repository, which is public.
7. Reload the web app and press **Connect Google Calendar** in Settings. Leave both permissions ticked.

If the calendar list stays empty with a message about a refused request, step 3 is usually what is missing.

The Android app needs no setup of its own: the connection belongs to the Worker.

## Signing in

`POST /api/v2/calendar/connect` gives the address of Google's sign-in page, with PKCE and a random `state`. Only a hash of
the state is stored; it works once, for ten minutes. Google sends the browser to `GET /google/callback`, which is the one
route here without the owner token, so the state is what ties it to a sign-in the owner started. It then returns to the
app with `?calendar=connected`, `declined`, `missing_permission` or `failed`.

The scopes are `calendar.calendarlist.readonly` and `calendar.events.readonly`. The refresh token is stored in the
workspace; access tokens stay in memory. Neither is ever sent to an app or an assistant, or put in a backup.

## Refreshing

Each refresh reads the calendar list and then every shown calendar from 7 days back to 35 days ahead, whole, and replaces
the copy. That is a few small requests, and leaves no sync state to go wrong. It happens:

- every 15 minutes, from the cron
- when an app reads the calendar and the copy is more than two minutes old
- after connecting or changing which calendars are shown

One refresh runs at a time. If one calendar fails, it keeps the events it had and the others are still updated;
`refreshedAt` only moves when all were read. Google's `invalid_grant`, or `unauthorized_client` for a sign-in made with an earlier client ID, counts as signed out
(`state: "reconnect"`).
Anything else is tried again next time, and `problem` says what went wrong. A connection whose client ID or secret was
removed from the Worker also reads as `reconnect`, so it can still be disconnected. In maintenance mode nothing is refreshed.

## What is kept

Three tables (migration 010): `google_connection`, `google_sign_ins` and `calendar_sources`, which holds each calendar's
events as one JSON value. For an event that is its title, place, times, link, kind, and whether it takes up the time.
Descriptions and guests are not requested, apart from the owner's own answer. Cancelled events are left out. Declined ones are
kept but never sent, so that a declined meeting's copy on another calendar is left out too.

None of it enters the task sync, the history or a backup, so restoring a backup does not touch the connection. Connecting a
different Google account starts over, with assistants off again. Hiding a
calendar deletes its events. Disconnecting deletes everything and asks Google to end the access; `revoked: false` means
Google did not confirm, and the access can be removed at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Assistants

`find` with `entity: "event"` returns events only after the owner turns on "Let connected assistants see these events" in
Settings. Until then the result is empty and `unavailable` says why. Titles and places can be written by whoever sent an
invitation, so the result carries a note to treat them as information, not instructions.
