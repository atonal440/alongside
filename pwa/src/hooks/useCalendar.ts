import { useEffect } from 'react';
import { refreshCalendar } from '../context/calendar';
import { calendarReturn } from '../domain/calendar';
import { idbClearCalendar, idbGetCalendar, idbPutCalendar } from '../idb/calendar';
import { useAppState } from './useAppState';
import { useNavigate } from './useNavigate';

const REFRESH_MS = 5 * 60_000;

/**
 * Keeps the calendar events current: the copy on this device first, then the server's, again every few minutes while
 * the app is on screen. Also finishes a Google sign-in by opening Settings with its outcome. Runs after `useHistory`,
 * which rewrites the history entry.
 */
export function useCalendar() {
  const { state: { apiBase, authToken, calendar }, dispatch } = useAppState();
  const { goTo } = useNavigate();

  useEffect(() => {
    if (!apiBase || !authToken) return;
    const config = { apiBase, authToken };
    let stopped = false;
    const refresh = () => {
      if (!stopped && !document.hidden) refreshCalendar(dispatch, config).catch(cause => console.warn('Calendar refresh failed:', cause));
    };
    idbGetCalendar(apiBase)
      .then(view => { if (view && !stopped) dispatch({ type: 'SET_CALENDAR', apiBase, view }); })
      .catch(cause => console.warn('Stored calendar could not be read:', cause))
      .finally(refresh);
    const interval = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      stopped = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [apiBase, authToken, dispatch]);

  useEffect(() => {
    // Logging out clears the store too, but an answer that arrives during it would be stored after that.
    if (!apiBase) idbClearCalendar().catch(cause => console.warn('Stored calendar could not be cleared:', cause));
    else if (calendar) idbPutCalendar(apiBase, calendar).catch(cause => console.warn('Calendar could not be stored:', cause));
  }, [apiBase, calendar]);

  useEffect(() => {
    const back = calendarReturn(window.location.href);
    if (!back) return;
    window.history.replaceState(window.history.state, '', back.url);
    goTo('settings');
    dispatch({ type: 'SET_CALENDAR_NOTICE', notice: back.message });
    // Once, for the address the app was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
