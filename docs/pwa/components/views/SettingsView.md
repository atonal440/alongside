# pwa/src/components/views/SettingsView.tsx

The Settings view (sidebar and compact nav "Settings"): with two cards: Appearance, for this device, and Your data, for the whole workspace.
(The Web Push reminders card is retired along with Web Push; the Android app shows its own reminders.)

## Appearance

- **Mode**: Light, Dark or System (System follows the device's light/dark setting).
- **Color scheme**: a weekly cycle (one palette per weekday, switching at midnight) or one fixed palette. The palettes
  come from `shared/theme.ts`, generated from `shared/palettes.json`.

Choices are saved in this browser only (`domain/theme.ts`, `saveThemePrefs`) and applied at once. The card reloads
its state on `THEME_CHANGED_EVENT` and `storage` events, so a change made in another tab is not overwritten by a stale
copy here.

## Your data

`DataCard.tsx` downloads an export, restores one from a file, and goes [back in time](../../../worker/restore-points.md).
A download is saved as the server sent it, so a part this build does not know still reaches the file. A file is checked
by the server first, and the confirmation shows the counts on both sides. A lost answer can still mean it happened, so
the card syncs and reloads the list after every attempt.
