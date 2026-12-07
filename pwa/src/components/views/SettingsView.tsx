import { useEffect, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { disablePush, enablePush, readPushState, testPush, type PushState } from '../../domain/pushEnrollment';

/** Settings for this device. For now: whether it shows reminder notifications. */
export function SettingsView() {
  const { state } = useAppState();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const configured = Boolean(state.apiBase && state.authToken);
  const [push, setPush] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!configured) return;
    let live = true;
    void readPushState(config).then(next => { if (live) setPush(next); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.apiBase, state.authToken]);

  async function run(step: () => Promise<PushState | void>) {
    setBusy(true);
    setNote(null);
    try {
      const next = await step();
      if (next) setPush(next);
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function sendTest(endpoint: string) {
    const result = await testPush(config, endpoint);
    if (result.result === 'sent') setNote('Sent. It should appear in a few seconds.');
    else if (result.result === 'gone' && push?.kind === 'on') { setNote('This browser stopped accepting notifications. Turn them on again.'); setPush({ kind: 'off', publicKey: push.publicKey }); }
    else setNote(`Not sent: ${result.error ?? 'the push service refused it'}.`);
  }

  return (
    <section className="settings-view">
      <div className="review-header">
        <div className="review-kicker">Settings</div>
        <p>Settings for this device.</p>
      </div>

      <div className="settings-card">
        <h2>Reminder notifications</h2>
        <p className="settings-help">
          Reminders always land in the inbox. Turn this on to also get a notification on this device when one comes due, even with the app closed.
          If this phone runs the Alongside Android app, leave this off here: the app shows its own reminders.
        </p>
        {!configured && <p className="settings-help">Connect to a worker first.</p>}
        {configured && push === null && <p className="settings-help">Checking...</p>}
        {push?.kind === 'unsupported' && <p className="settings-help">This browser cannot show push notifications. On iPhone, add Alongside to the home screen first.</p>}
        {push?.kind === 'unconfigured' && <p className="settings-help">Notifications are not set up on the worker yet (npm run push:keys).</p>}
        {push?.kind === 'denied' && <p className="settings-help">Notifications are blocked for this site. Allow them in the browser's site settings, then come back.</p>}
        {push?.kind === 'error' && <p className="settings-error">{push.message}</p>}
        {push?.kind === 'off' && (
          // The key was read beforehand so the permission prompt follows the tap directly (Safari needs that).
          <button className="btn-act" disabled={busy} onClick={() => run(() => enablePush(config, push.publicKey))}>Turn on notifications</button>
        )}
        {push?.kind === 'on' && (
          <div className="settings-actions">
            <span className="settings-status">On for this device</span>
            <button className="btn-act" disabled={busy} onClick={() => run(() => sendTest(push.endpoint))}>Send test</button>
            <button className="btn-cancel" disabled={busy} onClick={() => run(() => disablePush(config, push.publicKey))}>Turn off</button>
          </div>
        )}
        {note && <p className="settings-help" role="status">{note}</p>}
      </div>
    </section>
  );
}
