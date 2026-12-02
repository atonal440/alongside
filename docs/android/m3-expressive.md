---
tags: [android, design]
---

# Material 3 Expressive in the Android app

A working reference for design threads. It is written from Google's public Expressive material and
the Compose release notes, not from a copy of m3.material.io (which wasn't readable when this was
written). Before relying on a specific API, check it against the pinned versions in
`app/gradle/libs.versions.toml` (Compose BOM 2026.02.01 at the time of writing; material3 1.4.0 is
the latest stable, 1.5.0 is in release candidate).
Many expressive APIs need `@OptIn(ExperimentalMaterial3ExpressiveApi::class)`.

## What "expressive" means

- **Motion is spring physics.** Spatial motion (position, size, shape) uses springs that can
  overshoot slightly; effects motion (color, alpha) uses springs without overshoot. In Compose this is
  `MaterialTheme.motionScheme`, with `MotionScheme.expressive()` (bouncier) or `standard()`.
  Use `fastSpatialSpec()`, `defaultSpatialSpec()`, `slowSpatialSpec()` and the `...EffectsSpec()`
  counterparts instead of hand-tuned tweens.
- **Shape is a tool.** Wider range of corner radii, and shapes that morph on state changes
  (pressed, selected, checked). `MaterialShapes` provides a set of polygons (Pill, Cookie,
  Clover, Sunny and others); `RoundedPolygon.toShape()` makes one usable as a Compose `Shape`.
- **Color carries emphasis.** Use the primary / tertiary containers on the one or two things that
  matter on a screen, not everywhere. Larger color-filled areas are fine.
- **Type gets bolder.** Use heavier weights and bigger sizes for hierarchy; the emphasized type
  styles exist for this. Variable fonts (Figtree, Bricolage Grotesque here) suit it.
- **Size signals importance.** Bigger touch targets and containers for primary actions.
- **Hierarchy through containment.** Group with containers (surface container levels) instead of
  dividers.

## Compose mapping

| Idea | API |
| --- | --- |
| Theme with expressive defaults | `MaterialExpressiveTheme(colorScheme, motionScheme, shapes, typography)` |
| Motion tokens | `MaterialTheme.motionScheme` |
| Shape set and morphing | `MaterialShapes`, `toShape()`, `Shapes` |
| Button groups, toggle and split buttons | `ButtonGroup`, `ToggleButton`, `SplitButton` |
| Floating toolbar | `HorizontalFloatingToolbar`, `VerticalFloatingToolbar` |
| Progress | `LoadingIndicator`, wavy progress indicators |
| Lists | expressive list items (stable from material3 1.5.0-alpha23) |

Which of these are stable differs by version; confirm against the
[release notes](https://developer.android.com/jetpack/androidx/releases/compose-material3).

## How this app fits

- `ui/theme/Theme.kt` maps the Alongside palette (ink, lavender, peach, lime) into a Material
  color scheme but most components read `LocalColors` directly, so a Material theme change alone
  barely shows. Components have to adopt shapes and motion one at a time.
- `AlongsideTheme` wraps `MaterialExpressiveTheme` with `MotionScheme.expressive()` by default
  (`expressive = true`), and the app runs that way. `expressive = false` falls back to plain
  `MaterialTheme` with the same colors, type and shapes, for comparing against standard motion.
- The app has adopted it screen by screen: a floating navigation dock (`HorizontalFloatingToolbar`)
  with a press-morphing New task button, segmented list items for task rows, subtasks, details and
  routines, `MaterialShapes` badges, the pebble check morphing into a cookie on complete, wavy
  progress for today and subtasks, `ToggleButton` groups for segmented choices, and motion-scheme
  springs for screen transitions. New task is a full-screen capture canvas (see
  [overview](overview.md#quick-add-with-the-on-device-model-experiment)).

## Widgets (Glance)

Glance renders to RemoteViews. It supports color, corner radius, vector shapes and typography, but
not springs or live shape morphing. `widget/AlongsideWidgets.kt` carries the expressive visual
language onto the home screen: cool lavender ground with contained task cards, vector `Sunny` and
`Cookie` badges (`ic_widget_sunny`, `ic_widget_cookie`, `ic_widget_mark`), dark-ink footer dock
paired with a peach capture pill on `ReadyWidget`, responsive `FocusWidget` with a scalloped
completion button, and an electric-lime `TodayWidget` with a wavy circular progress ring rendered
with bundled Bricolage Grotesque / Figtree typefaces.

## Experiment loop

1. Open `ui/experiments/ExpressivePreviews.kt` in Android Studio (Split view). It has light and
   dark previews of the real Tasks, Detail, Projects and Routines screens, the New task canvas in
   its main states, and "Interactive controls" for feeling press and morph springs.
2. Change one variant at a time. Use the preview's Interactive mode to feel motion.
3. When a variant wins, move it into the real component and keep the preview as the record.
4. Screenshots for review can come from Studio's preview or a device; the cloud sandbox can't
   render Compose.
