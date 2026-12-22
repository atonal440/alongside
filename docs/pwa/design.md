---
tags: [pwa, design]
---

# PWA visual design and keyboard model

The PWA follows the Android app's Material 3 Expressive design (`docs/android/m3-expressive.md`, `app/.../ui/theme/Theme.kt`), adapted for mouse and keyboard. It is hand-built CSS in `pwa/src/index.css` on the same tokens as Android, with no component library. Google's Material Web (`@material/web`) was considered and rejected: it has been in maintenance mode since 2024, with no new components planned and no Expressive support, and the pill-in-pill shapes and morphing here are custom anyway.

## Rules (the Android baseline)

One job per lever:

- **Containment groups.** Hierarchy is screen, sections, tasks, task details, controls. Each level is a rounded container inside the one above.
- **Size and type rank.** Bricolage Grotesque for titles; Figtree for everything else. Section labels step down in size, with no all-caps.
- **Color marks state.** Peach is the one primary action on a screen; lavender marks focus; lime marks completion; red tints mark blocked or urgent.
- **Shape is a consistent corner scale.** 8, 14, 20, 28 and 36px plus the pill (`--r-*` tokens). The check circle morphs through a rounder square on press and a pop on completion, then settles back to a filled lime circle.
- **Motion is feedback.** `--spring*` tokens give a small overshoot for movement and size; color uses a plain ease. `prefers-reduced-motion` turns it all off.

Tokens (colors, type scale, shapes, motion) live at the top of `index.css`. Below them, and in `layouts.css`, a color or text size is always a token, and `test/styles.test.ts` checks that. Spacing is still plain pixels.

`domain/theme.ts` sets the palette colors from Settings > Appearance over the defaults in `index.css`. A few colors mean the same thing in every palette, so themes leave them alone: `--on-lime` (the tick on a finished task), `--online` and the `--project-*` dots.

 Fonts are `pwa/public/fonts/` (copies of the Android font files) and are precached by the service worker.

## Layout

- One top bar (menu, capture, sync state), then a single content area. The tasks screen has three dense layouts; see [[task-layouts]]. Their CSS is `pwa/src/layouts.css`.
- Density comes from one-line rows with small chips. A task's details are a pane beside the outline from 1000px and a sheet everywhere else.
- **Below 900px** columns swipe sideways and the timeline's list moves under the day.
- Android's swipeable step carousel becomes a vertical **step list** (`components/task/StepList.tsx`): the current step owns the check, later steps are dashed and locked, and the parent task has no check of its own until every step is done. The primary button reads "Step N done".

## Mouse

Rows highlight on hover, check circles preview their lime fill, and buttons press into a squarer shape. Every action button shows its key as a small chip (hidden on touch-only devices).

## Keyboard

Bare keys are handled by `hooks/useShortcuts.ts`, which ignores events while typing, with a modifier held, or while the help sheet is open. Press `?` for the sheet (`components/common/ShortcutHelp.tsx`).

| Keys | Action |
|---|---|
| `g t` / `g o` | Go to Tasks / Routines |
| `v` / `m` | Next layout / menu |
| `c` / `/` | Add a task / filter tasks |
| `j` / `k` | Next / previous task |
| `o` | Open details |
| `x` | Done (the current step, if the task has steps) |
| `f` | Focus or unfocus |
| `d` / `e` | Defer / edit |
| `r` | Remind me |
| `Esc` | Close the dialog, menu or details |
