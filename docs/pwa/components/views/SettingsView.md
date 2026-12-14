# pwa/src/components/views/SettingsView.tsx

The Settings view (sidebar and compact nav "Settings"): settings for this device. It holds one card, Appearance.
(The Web Push reminders card is retired along with Web Push; the Android app shows its own reminders.)

## Appearance

- **Mode**: Light, Dark or System (System follows the device's light/dark setting).
- **Color scheme**: a weekly cycle (one palette per weekday, switching at midnight) or one fixed palette. The palettes
  come from `shared/theme.ts`, generated from `shared/palettes.json`.

Choices are saved in this browser only (`domain/theme.ts`, `saveThemePrefs`) and applied at once. The card reloads
its state on `THEME_CHANGED_EVENT` and `storage` events, so a change made in another tab is not overwritten by a stale
copy here.
