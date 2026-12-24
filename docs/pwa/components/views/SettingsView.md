# pwa/src/components/views/SettingsView.tsx

The Settings view (sidebar and compact nav "Settings"). It holds two cards: Appearance, for this device, and Google Calendar,
for the whole workspace.
(The Web Push reminders card is retired along with Web Push; the Android app shows its own reminders.)

## Appearance

- **Mode**: Light, Dark or System (System follows the device's light/dark setting).
- **Color scheme**: a weekly cycle (one palette per weekday, switching at midnight) or one fixed palette. The palettes
  come from `shared/theme.ts`, generated from `shared/palettes.json`.

Choices are saved in this browser only (`domain/theme.ts`, `saveThemePrefs`) and applied at once. The card reloads
its state on `THEME_CHANGED_EVENT` and `storage` events, so a change made in another tab is not overwritten by a stale
copy here.

## Google Calendar

`CalendarCard.tsx` shows what the connection needs next: the redirect address while the Worker has no Google client, a Connect
button, or the calendars to show, the switch for assistants, and Disconnect. Every change waits for the server's answer
(`context/calendar.ts`), so it never shows a setting that was not saved. `calendarNotice` in the app state carries the
outcome of a sign-in or a change until the view changes. See [the Worker side](../../../worker/calendar.md).
