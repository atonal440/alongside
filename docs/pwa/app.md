# pwa/src/App.tsx

**`AppShell`** — The shell inside `AppProvider`: the top bar, then the active screen (`TasksView`, `RoutinesView`, `SettingsView`, or `EditView` while a task is being edited), plus the menu, the keyboard help and toasts. Starts sync and history, and owns the global keys (`g t`, `g o`, `v`, `m`, `c`, `?`). `RetainedOps` shows changes the server refused at the top of every screen.

**`App`** — Root export. Wraps `AppShell` in `AppProvider`.

See [[task-layouts]] for the tasks screen.
