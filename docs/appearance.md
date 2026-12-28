# Appearance: palettes, weekday cycle, launcher icon

Alongside ships seven color palettes, each with a light and a dark set. By default the PWA and the Android app
follow the phone's light/dark setting and use a different palette each weekday ("weekly cycle"). Both apps let
you pick light, dark or system, and either the weekly cycle or one fixed palette. The Android app can also use the
phone's own colors (see "System colors" below). These choices are saved per
device; they do not sync.

| Day | Palette |
| --- | --- |
| Mon | Sky & sun |
| Tue | Tide & coral |
| Wed | Moss & marigold |
| Thu | Slate & citrus |
| Fri | Dusk plum & butter |
| Sat | Paper & vermilion |
| Sun | Lavender & peach (the original) |

## Where the palettes live

- `shared/palettes.json` is the single source of truth: every palette's colors for light and dark, the launcher icon
  colors, and `DEFAULT_WEEK`. Palette values are fully spelled out (including derived ones like `surfaceHigh`), so
  nothing is computed at runtime.
- `npm run themes:generate` (`scripts/generate-themes.mjs`) generates both `shared/theme.ts` (PWA/shared) and
  `app/.../ui/theme/Palettes.kt` (Android `AlongsideColors`). Edit `shared/palettes.json` and run the generator; never
  hand-edit the generated files.
- `npm run themes:check` and `pwa/test/domain/theme.test.ts` fail if either generated file drifts from
  `shared/palettes.json`.
- `scrim` is `#RRGGBBAA` in the PWA and an ARGB `Color` in Kotlin; the PWA-only `danger` color has no Android twin.

## PWA

`pwa/src/domain/theme.ts` loads the saved choices (`localStorage` key `alongside_theme`, repaired against the
defaults if anything is missing or unknown), picks the palette for the date, and writes the CSS custom
properties (`--ink`, `--peach`, `--lime` and so on) on `<html>`, plus `color-scheme`, the `theme-color` meta tag
and the favicon. `startThemeUpdates()` runs at startup and again on a setting change, a system light/dark change,
when the tab becomes visible, and at local midnight. `index.css` still carries the original values as the
fallback before the script runs. The Appearance card is in Settings (`SettingsView.tsx`).

The first paint replays the last applied variables (`alongside_theme_applied`, an inline script in `index.html`) so a reload does not flash the defaults.

The installed-app icon (`pwa/public/icon.svg`) is the lavender one; browsers read the manifest icon once, so
only the favicon follows the day.

The mark is wide at the feet and narrow at the tip, so centering its bounding box still looks low. The icons shift it
up 5.5 units on the 108-unit canvas instead, which puts the tip and both feet the same distance from the edge of a round
icon. `icon.svg`, the favicon in `theme.ts` and the `ic_launcher_*` drawables (`translateY`, 5.5 × the 0.85 scale) all
use that shift; change them together. The in-app `AlongsideMark` is cropped too tightly for it, so it shifts 2.5 units,
which makes its top and bottom gaps equal.

## Android

- `appearance/ThemePrefs.kt` holds the choices (SharedPreferences `alongside_theme`) and `paletteFor(day)`.
  `MainActivity` combines them with `isSystemInDarkTheme()` and today's date (`rememberToday()`, refreshed every
  minute) to choose the palette passed to `AlongsideTheme`.
- Settings has an Appearance section (`ui/screens/AppearanceSection.kt`).
- `ThemePrefs.palette(context, day)` is the palette to draw in: the phone's colors when chosen, else `paletteFor(day)`.
- The in-app mark (`AlongsideMark`) is drawn in the current palette's icon colors.
- The home-screen widgets use the same palette and mode (`widget/WidgetTheme.kt`, `WidgetColors`). Following the phone
  gives each color a light and a dark value, so the system flips them with no redraw; choosing Light or Dark pins
  them. They redraw when the Appearance choices change (`ThemeStore.update`) and at midnight, boot and clock changes
  (`IconRefreshReceiver`), so the weekly cycle reaches them even with "Match launcher icon" off. The Today ring's
  ink is the palette's light ink, since it sits on the lime card in both modes.

### System colors

"System colors" (Android 12 and later) uses the tonal palette Android derives from the wallpaper, or from the color picked
in the phone's settings (Material You). `ui/theme/SystemPalette.kt` maps those system color resources onto Alongside's
color roles. Urgent and planned keep the built-in red and blue, and project colors are unchanged, since those carry
meaning. In each system color the number fixes the lightness, so `SystemPaletteTest` checks contrast once for all wallpapers.

The widgets use the color resources themselves rather than their values, so a new wallpaper recolors them even when the
app isn't running. Following the phone's light/dark mode needs a resource that changes with it: `system_*` in
`res/values-v31/system_colors.xml` and `res/values-night-v31/system_colors.xml`, which the test keeps in step with the Kotlin.
In the app, a new wallpaper restarts the activity, which reads the colors again.

The launcher icon stays lavender with this choice, and "Match launcher icon" is hidden: an icon is a fixed image in the
app, so it can't take arbitrary colors. Launchers with themed icons turned on tint our monochrome layer instead.

### Launcher icon

The manifest declares one `activity-alias` per palette (`.icon.Lavender`, `.icon.Moss`, ...), each with its own
adaptive icon (`mipmap-anydpi-v26/ic_launcher_<id>.xml`). `MainActivity` itself is not a launcher entry any more.
`appearance/LauncherIcon.kt` enables the alias for the day's icon palette and disables the rest (the new one first,
so a launcher entry always exists). It runs when the app opens, from a midnight alarm (`IconRefreshReceiver`) and after
reboots, updates, and clock or time zone changes. "Match launcher icon" is off by default, which keeps the lavender icon; turning it on opts in to the daily switching.

The aliases open `LauncherActivity`, not `MainActivity`. When an alias is disabled, Android removes every task that was
started through it, even the one on screen, and `DONT_KILL_APP` does not prevent that: the app vanishes as if it had
crashed. `LauncherActivity` shows nothing, sits outside the app's task (empty `taskAffinity`), starts `MainActivity` in
a new task and finishes, so the task the app runs in never belongs to an alias. Tapping the icon later brings that task
back as it was, and Back on the first screen only puts it in the background (`leaveOpenOnBack`), since Android stops doing
that by itself for a task the home screen didn't start. `MainActivity` moves itself out of a task that an alias started, which an update from an older version leaves behind.

Sharp edges: launchers refresh after a few seconds to minutes; some launchers drop a home-screen shortcut when
the enabled alias changes (the first update after this change also replaces the old `MainActivity` launcher
entry, so the home-screen icon may need to be dragged back from the app drawer); the splash screen and Recents show
`MainActivity`'s own icon, the lavender one, whatever the launcher shows; the themed monochrome icon
takes the wallpaper's tint, not the palette's.
