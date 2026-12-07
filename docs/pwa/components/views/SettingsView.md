# pwa/src/components/views/SettingsView.tsx

The Settings view (sidebar and compact nav "Settings"): settings for this device. For now it holds one card, reminder
notifications (Web Push; [reminders](../../../worker/reminders.md), stage 3).

## Reminder notifications

`domain/pushEnrollment.ts` reads this browser's state against the worker (`api/push.ts`):

- **unsupported**: no service worker, `PushManager` or `Notification` (on iPhone, only an installed home-screen app has them).
- **unconfigured**: the worker has no VAPID keys yet (`npm run push:keys`).
- **denied**: notifications are blocked for the site; the browser's site settings must allow them.
- **off**: no subscription, or one made with an older server key (it cannot receive pushes signed with the new one).
- **on**: subscribed with the current key. "Send test" asks the worker for a test notification now; "Turn off" removes
  the subscription on the worker and in the browser.

"Turn on notifications" asks for permission, subscribes with the worker's public key (replacing a subscription made with
an old key) and enrolls it with a label such as "Android Chrome". A phone that runs the Android app should leave this off:
the app shows its own reminders (plan decision 1).
