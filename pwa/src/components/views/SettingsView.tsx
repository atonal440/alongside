import { useEffect, useState } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { THEME_PALETTES } from '@shared/theme';
import { DEFAULT_THEME, THEME_CHANGED_EVENT, loadThemePrefs, paletteById, paletteFor, saveThemePrefs, type ThemeMode, type ThemePrefs } from '../../domain/theme';
import { disablePush, enablePush, readPushState, testPush, type PushState } from '../../domain/pushEnrollment';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MODES: { value: ThemeMode; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

function Swatches({ id }: { id: string }) {
  const p = paletteById(id);
  return (
    <span className="swatches" aria-hidden="true">
      <i style={{ background: p.light.nav }} /><i style={{ background: p.light.lavender }} /><i style={{ background: p.light.accent }} />
    </span>
  );
}

/** Light/dark/system, and either one palette or a different one for each weekday. Saved on this device and applied at once. */
function AppearanceCard() {
  const [prefs, setPrefs] = useState<ThemePrefs>(() => loadThemePrefs());
  // Another tab can change the theme; keep this card in step so its next change doesn't write stale values back.
  useEffect(() => {
    const reload = () => setPrefs(loadThemePrefs());
    window.addEventListener(THEME_CHANGED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(THEME_CHANGED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, []);
  const change = (patch: Partial<ThemePrefs>) => {
    const next = { ...loadThemePrefs(), ...patch };
    setPrefs(next);
    saveThemePrefs(next);
  };
  const today = paletteFor(prefs, new Date());
  const todayIndex = (new Date().getDay() + 6) % 7;
  return (
    <div className="settings-card" aria-labelledby="appearance-title">
      <h2 id="appearance-title">Appearance</h2>
      <div className="appearance-seg" role="radiogroup" aria-label="Mode">
        {MODES.map(m => (
          <button key={m.value} role="radio" aria-checked={prefs.mode === m.value} className={prefs.mode === m.value ? 'on' : ''} onClick={() => change({ mode: m.value })}>{m.label}</button>
        ))}
      </div>
      <p className="settings-help">System follows this device's light or dark setting.</p>

      <div className="appearance-seg" role="radiogroup" aria-label="Color scheme">
        <button role="radio" aria-checked={prefs.scheme === 'cycle'} className={prefs.scheme === 'cycle' ? 'on' : ''} onClick={() => change({ scheme: 'cycle' })}>Weekly cycle</button>
        <button role="radio" aria-checked={prefs.scheme === 'fixed'} className={prefs.scheme === 'fixed' ? 'on' : ''} onClick={() => change({ scheme: 'fixed' })}>One palette</button>
      </div>
      <p className="settings-help">Using {today.name} right now.{prefs.scheme === 'cycle' ? ' The palette changes at midnight.' : ''}</p>

      {prefs.scheme === 'cycle' ? (
        <div className="appearance-week">
          {DAY_NAMES.map((day, i) => (
            <label key={day} className={i === todayIndex ? 'appearance-day today' : 'appearance-day'}>
              <span className="appearance-day-name">{day}{i === todayIndex ? <em>Today</em> : null}</span>
              <Swatches id={prefs.week[i] ?? DEFAULT_THEME.fixed} />
              <select value={prefs.week[i]} onChange={e => change({ week: prefs.week.map((id, j) => (j === i ? e.target.value : id)) })}>
                {THEME_PALETTES.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          ))}
        </div>
      ) : (
        <div className="appearance-palettes" role="radiogroup" aria-label="Palette">
          {THEME_PALETTES.map(p => (
            <button key={p.id} role="radio" aria-checked={prefs.fixed === p.id} className={prefs.fixed === p.id ? 'appearance-palette on' : 'appearance-palette'} onClick={() => change({ fixed: p.id })}>
              <Swatches id={p.id} />{p.name}
            </button>
          ))}
        </div>
      )}
      <p className="settings-help">Appearance is saved on this device only.</p>
    </div>
  );
}

/** Settings for this device: how it looks, and whether it shows reminder notifications. */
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

      <AppearanceCard />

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
