# pwa/src/sw.ts

Workbox-powered service worker. Built via `vite-plugin-pwa` using the `injectManifest` strategy, which gives full control over the SW logic while still using Workbox for precaching.

## Behavior

- **Precaching** — All Vite build artifacts are precached at install time via the injected `WB_MANIFEST` placeholder.
- **Cache-first strategy** — Static assets (JS, CSS, images) are served from cache and updated in the background.
- **Network-first strategy** — API requests (`/api/*`) always try the network first, falling back to cache when offline.
- **Background sync** — Listens for `SYNC_PENDING_OPS` messages from the PWA and triggers `flushPendingOps` to flush the IndexedDB queue when connectivity is restored.

- **Reminder notifications** — a `push` event shows the reminder (title, body, tag `reminderId@dueAt`) with Done and Snooze 10 min buttons. A button posts to the worker's `/api/v2/push/actions` with the token the push carried (the service worker has no bearer token), then asks open windows to sync. If that fails (offline), the notification comes back (with one "Try again" note) so the button can be tried again; if the worker answers `unchanged` (the reminder was already handled or moved elsewhere), a notification says so. A push that cannot be read still shows a plain notice, as browsers require. Tapping the notification body focuses an open window or opens the app. See `docs/worker/reminders.md`.

No named exports — the service worker file is a standalone script registered by `App.tsx`.
