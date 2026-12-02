---
tags: [pwa, design]
---

# PWA visual design and keyboard model

The PWA follows the Android app's Material 3 Expressive design (`docs/android/m3-expressive.md`, `app/.../ui/theme/Theme.kt`), adapted for mouse and keyboard. It is hand-built CSS in `pwa/src/index.css` on the same tokens as Android, with no component library. Google's Material Web (`@material/web`) was considered and rejected: it has been in maintenance mode since 2024, with no new components planned and no Expressive support, and the pill-in-pill shapes and morphing here are custom anyway.

## Rules (the Android baseline)

One job per lever:

- **Containment groups.** Hierarchy is screen, sections, tasks, task details, controls. Each level is a rounded container inside the one above.
- **Size and type rank.** Bricolage Grotesque for the screen title and the one hero task; Figtree for everything else. Section labels step down in size, with no all-caps.
- **Color marks state.** Peach is the one primary action on a screen; lavender marks focus; lime marks completion; red tints mark blocked or urgent.
- **Shape is a consistent corner scale.** 8, 14, 20, 28 and 36px plus the pill (`--r-*` tokens). The check circle morphs through a rounder square on press and a pop on completion, then settles back to a filled lime circle.
- **Motion is feedback.** `--spring*` tokens give a small overshoot for movement and size; color uses a plain ease. `prefers-reduced-motion` turns it all off.

Tokens (colors, light and dark via `prefers-color-scheme`, shapes, motion) live at the top of `index.css`. Fonts are `pwa/public/fonts/` (copies of the Android font files) and are precached by the service worker.

## Layout

- **Wide (default):** a dark navigation island on the left, content in the middle, and on Today a "Ready queue" / "Up next" panel on the right. All Tasks is a list beside a detail pane.
- **Below 960px** the queue panel hides; **below 680px** it becomes one column with a top nav, and the detail replaces the list.
- Android's swipeable step carousel becomes a vertical **step list** (`components/task/StepList.tsx`): the current step owns the check, later steps are dashed and locked, and the parent task has no check of its own until every step is done. The primary button reads "Step N done".

## Mouse

Rows and queue items highlight on hover, check circles preview their lime fill, and buttons press into a squarer shape. Every action button shows its key as a small chip (hidden on touch-only devices).

## Keyboard

Bare keys are handled by `hooks/useShortcuts.ts`, which ignores events while typing, with a modifier held, or while the help sheet is open. Press `?` for the sheet (`components/common/ShortcutHelp.tsx`).

| Keys | Action |
|---|---|
| `g t` / `g a` / `g r` | Go to Today / All tasks / Review |
| `j` / `k` | Next / previous task (Today queue, All tasks list) |
| `x` | Done (the current step, if the task has steps) |
| `f` | Focus or unfocus |
| `d` / `e` | Defer / edit |
| `o` | Open the task full-width (Today) |
| `/` or `c` | Search (Today) or filter and add (All tasks) |
| Ctrl/Cmd `K` | Search and commands |
| `Esc` | Close the help sheet; go back from a full-width task |

Action ids and their keys are listed in `utils/actionKeys.ts`.
