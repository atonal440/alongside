# pwa/src/hooks/useCalendar.ts

**`useCalendar()`** — Called once in `AppShell`, after `useHistory`. Shows the calendar stored on this device, then reads the
server's, again every five minutes while the app is on screen, and when it comes back on screen or online. Each new view is
stored for next time. A failed read keeps what was shown. If the app was opened with `?calendar=`, which is how a Google
sign-in comes back, it opens Settings with the outcome and cleans the address.
