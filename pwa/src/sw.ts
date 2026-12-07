import { precacheAndRoute } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { NetworkFirst, CacheFirst } from 'workbox-strategies';

// Workbox injects the precache manifest list at build time
declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

// SyncEvent is a background sync API — not yet in standard TS lib
interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}

// Injected by vite-plugin-pwa at build time
precacheAndRoute(self.__WB_MANIFEST);

// Network-first for HTML navigation
registerRoute(
  ({ request }: { request: Request }) => request.mode === 'navigate',
  new NetworkFirst({ cacheName: 'alongside-html' }),
);

// Cache-first for static assets
registerRoute(
  ({ request }: { request: Request }) => ['script', 'style', 'image'].includes(request.destination),
  new CacheFirst({ cacheName: 'alongside-assets' }),
);

// Background sync: post message to all clients, main app handles the actual sync
self.addEventListener('sync', ((event: SyncEvent) => {
  if (event.tag === 'sync-tasks') {
    event.waitUntil(
      self.clients.matchAll().then((clients: readonly Client[]) =>
        clients.forEach((c: Client) => c.postMessage({ type: 'sync-requested' })),
      ),
    );
  }
}) as EventListener);

// ── Reminder notifications (docs/worker/reminders.md, stage 3) ──────────────────
// The worker sends a push for each reminder firing. Done and Snooze post straight to the worker
// with the per-notification token the push carried: the service worker has no bearer token.

interface ReminderPush {
  v: 1;
  kind: 'reminder' | 'test';
  title: string;
  body: string | null;
  tag: string;
  firingId?: number;
  reminderId?: string;
  taskId?: string | null;
  action?: { url: string; token: string };
  /** The body as the worker sent it, kept when a retry note is added. */
  originalBody?: string | null;
}

type NotificationAction = { action: string; title: string };

function readPush(event: PushEvent): ReminderPush | null {
  try {
    const data = event.data?.json() as ReminderPush | undefined;
    return data && typeof data.title === 'string' ? data : null;
  } catch {
    return null;
  }
}

function showReminder(push: ReminderPush): Promise<void> {
  const actions: NotificationAction[] = push.kind === 'reminder' && push.action
    ? [{ action: 'done', title: 'Done' }, { action: 'snooze', title: 'Snooze 10 min' }]
    : [];
  // `actions` and `renotify` are supported by Chromium but missing from TypeScript's lib types.
  const options = { body: push.body ?? undefined, tag: push.tag, data: push, actions, renotify: true } as NotificationOptions;
  return self.registration.showNotification(push.title, options);
}

function tellClientsToSync(): Promise<void> {
  return self.clients.matchAll({ type: 'window' }).then(clients => clients.forEach(client => client.postMessage({ type: 'sync-requested' })));
}

self.addEventListener('push', ((event: PushEvent) => {
  // A push must always show something; an unreadable one gets a plain notice.
  const push = readPush(event) ?? { v: 1, kind: 'test', title: 'Alongside', body: 'A reminder came due. Open Alongside to see it.', tag: 'alongside-unreadable' };
  event.waitUntil(showReminder(push));
}) as EventListener);

function withNote(push: ReminderPush, note: string): ReminderPush {
  const original = push.originalBody !== undefined ? push.originalBody : push.body;
  return { ...push, originalBody: original, body: original ? `${original}\n${note}` : note };
}

self.addEventListener('notificationclick', ((event: NotificationEvent) => {
  const push = event.notification.data as ReminderPush | undefined;
  event.notification.close();
  if ((event.action === 'done' || event.action === 'snooze') && push?.action && push.firingId !== undefined) {
    event.waitUntil(
      fetch(push.action.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firingId: push.firingId, action: event.action, token: push.action.token }),
      })
        .then(async response => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const answer = await response.json().catch(() => null) as { result?: string } | null;
          await tellClientsToSync();
          // The reminder changed since this notification (handled elsewhere, moved or cancelled).
          if (answer?.result === 'unchanged') {
            await self.registration.showNotification(push.title, {
              body: 'Nothing changed: this reminder was already updated elsewhere. Open Alongside to see it.',
              tag: push.tag,
            });
          }
        })
        // Offline or refused: put the notification back so the button can be tried again.
        .catch(() => showReminder(withNote(push, 'Could not reach Alongside. Try again.'))),
    );
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      const open = clients.find(client => 'focus' in client) as WindowClient | undefined;
      return open ? open.focus().then(() => undefined) : self.clients.openWindow('/').then(() => undefined);
    }),
  );
}) as EventListener);
