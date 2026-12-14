# pwa/src/sw.ts

Minimal Workbox service worker built by `vite-plugin-pwa` using the `injectManifest` strategy.

- `precacheAndRoute(self.__WB_MANIFEST)` precaches the Vite build's static assets (`index.html`, JS bundles, CSS, icons) so the app shell loads offline.
- `registerRoute(({ request }) => request.mode === 'navigate', new NetworkFirst({ cacheName: 'alongside-html' }))` uses network-first navigation so deploys take effect immediately while preserving an offline fallback.
- API requests are **not** cached or replayed in the service worker; offline writes live in IndexedDB (`idb/pendingOps.ts`) and flush through the app sync engine (`api/sync.ts`).
- Web Push notification handlers have been retired (notifications are handled natively by the Android app).
