# pwa/src/components/views/SettingsView.tsx

The Settings view (sidebar and compact nav "Settings"): settings for this device. For now it holds one card, reminder
notifications (Web Push; [reminders](../../../worker/reminders.md), stage 3).

## Reminder notifications

`domain/pushEnrollment.ts` reads this browser's state against the worker (`api/push.ts`):

- **unsupported**: no service worker, `PushManager` or `Notification` (on iPhone, only an installed home-screen app has them).
- **unconfigured**: the worker has no VAPID keys yet (`npm run push:keys`).
- **denied**: notifications are blocked for the site; the browser's site settings must allow them.
- **off**: no subscription, one made with an older server key (it cannot receive pushes signed with the new one), or
  one the server turned off (its push service answered 404/410; checked with `POST /api/v2/push/status`).
- **on**: subscribed with the current key and enrolled on the server. "Send test" asks the worker for a test notification now; "Turn off" removes
  the subscription on the worker and in the browser.

"Turn on notifications" uses the key read when the view opened, so the permission prompt follows the tap directly
(Safari requires that). It always makes a fresh browser subscription, so a dead or old-key one is replaced rather than
enrolled again, removes the old endpoint from the worker, and enrolls the new one with a label such as "Android Chrome".
Every response is parsed in `api/push.ts` (`test/api/push.test.ts`). A phone that runs the Android app should leave this off:
the app shows its own reminders (plan decision 1).
