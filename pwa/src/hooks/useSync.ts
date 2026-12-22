import { useEffect, useRef } from 'react';
import { useAppState } from './useAppState';
import { runSyncCycle } from '../sync/cycle';
import { consumeUpgradeRequired } from '../api/client';
import { registerSyncCallback } from '../context/actions';

export function useSync() {
  const { state, dispatch } = useAppState();
  const { apiBase, authToken } = state;
  const hydratedRef = useRef(false);

  useEffect(() => {
    hydratedRef.current = false;
    if (!apiBase || !authToken) {
      registerSyncCallback(null);
      dispatch({ type: 'SET_SYNC_STATUS', status: 'idle' });
      return;
    }

    const config = { apiBase, authToken };

    async function doSync() {
      dispatch({ type: 'SET_SYNC_STATUS', status: 'syncing' });
      try {
        const { flush, result } = await runSyncCycle(config);

        if (result.online && result.tasks) {
          // A refused command leaves the queue without changing canonical, so its optimistic overlay
          // must still be replaced even when the pull itself was unchanged.
          const queueChanged = flush.flushed > 0 || flush.rejected.length > 0;
          // Views that label tasks by time re-render on their own clock (`useNow`), so an unchanged pull needs no dispatch.
          if (!result.unchanged || queueChanged || !hydratedRef.current) {
            hydratedRef.current = true;
            dispatch({
              type: 'SET_DATA',
              tasks: result.tasks,
              projects: result.projects ?? [],
              links: result.links ?? [],
              duties: result.duties ?? [],
              reminders: result.reminders ?? [],
              tags: result.tags ?? [],
              filters: result.filters ?? [],
              planningZone: result.planningZone ?? null,
            });
          }
          dispatch({ type: 'SET_SYNC_STATUS', status: flush.halted ? 'offline' : 'online' });
        } else {
          dispatch({ type: 'SET_SYNC_STATUS', status: 'offline' });
        }

        if (consumeUpgradeRequired()) {
          dispatch({ type: 'SET_TOAST', message: 'A newer version of Alongside is required. Reload the app to update; your changes are kept.' });
        }

        // Toast rejection messages after the resync so server truth is already restored when the user reads them.
        if (flush.rejected.length > 0) {
          dispatch({ type: 'SET_TOAST', message: flush.rejected.join(' · ') });
        }
      } catch (err) {
        console.warn('Sync error:', err);
        dispatch({ type: 'SET_SYNC_STATUS', status: 'offline' });
      }
    }

    registerSyncCallback(doSync);
    void doSync();

    // Pause background polling while the tab is hidden; catch up immediately on focus or reconnect.
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void doSync();
    }, 30_000);
    const handleVisibility = () => {
      if (!document.hidden) void doSync();
    };
    const handleOnline = () => { void doSync(); };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      registerSyncCallback(null);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [apiBase, authToken, dispatch]);
}
