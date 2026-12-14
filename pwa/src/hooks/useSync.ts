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

// Readiness, focus, defer and due labels depend on the clock, and the views recompute them only when the
// data changes. An unchanged pull may skip re-rendering, but at most for this long.
const VIEW_REFRESH_MS = 60_000;

export function useSync() {
  const { state, dispatch } = useAppState();
  const { apiBase, authToken } = state;
  const lastDataAtRef = useRef(0);

  useEffect(() => {
    lastDataAtRef.current = 0;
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
        // No pull while a send is unresolved: a command the server committed but whose reply was lost
        // would be absorbed into the canonical copy while still queued, and the revision predicted for
        // the next write would count it twice. The next cycle pulls once the queue has flushed. (If an
        // accepted op left no ledger entry, only a pull can show it, so pull anyway.)
        const result = flush.halted && !flush.unrecorded ? await localView(config.apiBase) : await refreshFromCanonical(config);

        if (result.online && result.tasks) {
          // A refused command leaves the queue without changing canonical, so its optimistic overlay
          // must still be replaced even when the pull itself was unchanged.
          const queueChanged = flush.flushed > 0 || flush.rejected.length > 0;
          const stale = Date.now() - lastDataAtRef.current >= VIEW_REFRESH_MS;
          if (!result.unchanged || queueChanged || stale) {
            lastDataAtRef.current = Date.now();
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
