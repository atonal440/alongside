import { useEffect, useRef } from 'react';
import { useAppState } from './useAppState';
import { flushPendingOps } from '../api/sync';
import { refreshFromCanonical, type RefreshResult } from '../sync/refresh';
import { loadView } from '../sync/view';
import { consumeUpgradeRequired } from '../api/client';
import { registerSyncCallback } from '../context/actions';

// The stored workspace with the queue replayed, for a cycle that must not pull.
async function localView(source: string): Promise<RefreshResult> {
  const view = await loadView(source);
  return { online: true, tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties };
}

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
        const flush = await flushPendingOps(config);
        const result = flush.halted && !flush.unrecorded ? await localView(config.apiBase) : await refreshFromCanonical(config);

        if (result.online && result.tasks) {
          // A refused op left the queue, so the view must drop its optimistic effect even when canonical did not move.
          if (!result.unchanged || !hydratedRef.current || flush.flushed > 0 || flush.rejected.length > 0) {
            hydratedRef.current = true;
            dispatch({
              type: 'SET_DATA',
              tasks: result.tasks,
              projects: result.projects ?? [],
              links: result.links ?? [],
              duties: result.duties ?? [],
            });
          }
          dispatch({ type: 'SET_SYNC_STATUS', status: flush.halted ? 'offline' : 'online' });
        } else {
          dispatch({ type: 'SET_SYNC_STATUS', status: 'offline' });
        }

        if (consumeUpgradeRequired()) {
          dispatch({ type: 'SET_TOAST', message: 'A newer version of Alongside is required. Reload the app to update; your changes are kept.' });
        }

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
