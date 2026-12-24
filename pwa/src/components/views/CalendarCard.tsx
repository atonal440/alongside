import { useState } from 'react';
import type { CalendarView } from '@shared/calendar';
import { changeCalendarSettings, connectCalendar, disconnectCalendar } from '../../context/calendar';
import { useAppState } from '../../hooks/useAppState';
import { localDateOf, localTimeOf } from '../../utils/design';

const SETUP_GUIDE = 'https://github.com/atonal440/alongside/blob/main/docs/worker/calendar.md';

function lastRead(refreshedAt: string): string {
  const today = localDateOf(refreshedAt) === localDateOf(new Date().toISOString());
  return `Last updated ${today ? '' : `${localDateOf(refreshedAt)} `}at ${localTimeOf(refreshedAt)}.`;
}

/** Google Calendar: connect, choose the calendars to show, and let assistants see them or not. */
export function CalendarCard() {
  const { state: { calendar, calendarNotice, apiBase, authToken }, dispatch } = useAppState();
  const [busy, setBusy] = useState(false);
  const config = { apiBase, authToken };

  async function during(work: Promise<void>) {
    setBusy(true);
    try { await work; } finally { setBusy(false); }
  }
  const connect = () => during(connectCalendar(dispatch, config, `${window.location.origin}${window.location.pathname}`, url => window.location.assign(url)));

  function body(view: CalendarView) {
    if (view.state === 'not_set_up') {
      return (
        <>
          <p className="settings-help">
            The server needs a Google client before it can connect. <a href={SETUP_GUIDE} target="_blank" rel="noopener noreferrer">The setup guide</a> has
            the steps. When Google asks for a redirect address, enter this one:
          </p>
          <code className="calendar-address">{view.redirectUri}</code>
        </>
      );
    }
    if (view.state === 'not_connected') {
      return (
        <>
          <p className="settings-help">Your events show on the timeline beside your tasks. Alongside can only read them, never change them.</p>
          <div className="settings-actions"><button className="btn-act" disabled={busy} onClick={() => void connect()}>Connect Google Calendar</button></div>
        </>
      );
    }
    const shown = view.calendars.filter(source => source.selected).map(source => source.id);
    return (
      <>
        {view.state === 'reconnect' && <p className="settings-error">The events have stopped updating.</p>}
        <p className="settings-help">{view.refreshedAt ? lastRead(view.refreshedAt) : 'Not read yet.'}{view.problem ? ` ${view.problem}` : ''}</p>
        <fieldset className="calendar-list" disabled={busy}>
          <legend>Calendars to show</legend>
          {view.calendars.map(({ id, name, color, selected }) => (
            <label key={id} className="check-row">
              <input
                type="checkbox"
                checked={selected}
                onChange={() => void during(changeCalendarSettings(dispatch, config, { calendars: selected ? shown.filter(other => other !== id) : [...shown, id] }))}
              />
              <i className="calendar-dot" style={color ? { background: color } : undefined} aria-hidden="true" />
              <span>{name}</span>
            </label>
          ))}
        </fieldset>
        <label className="check-row">
          <input type="checkbox" checked={view.assistants} disabled={busy} onChange={() => void during(changeCalendarSettings(dispatch, config, { assistants: !view.assistants }))} />
          <span>Let connected assistants, such as Claude, see these events</span>
        </label>
        <div className="settings-actions">
          {view.state === 'reconnect' && <button className="btn-act" disabled={busy} onClick={() => void connect()}>Connect again</button>}
          <button className="btn-cancel" disabled={busy} onClick={() => void during(disconnectCalendar(dispatch, config))}>Disconnect</button>
        </div>
      </>
    );
  }

  return (
    <div className="settings-card" aria-labelledby="calendar-title">
      <h2 id="calendar-title">Google Calendar</h2>
      <p className="settings-status" role="status" hidden={!calendarNotice}>{calendarNotice}</p>
      {calendar ? body(calendar) : <p className="settings-help">The server has not answered yet, or is too old to have a calendar.</p>}
    </div>
  );
}
