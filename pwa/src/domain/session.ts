import type { Dispatch } from 'react';
import { idbClearPendingOps } from '../idb/pendingOps';
import { idbClearLandedOps } from '../idb/landedOps';
import { idbClearRetainedOps } from '../idb/retainedOps';
import { idbClearCanonical } from '../idb/canonical';
import { idbClearCalendar } from '../idb/calendar';
import { resetPullCache } from '../sync/pull';
import type { AppAction } from '../context/reducer';
import { pushNav } from '../hooks/useHistory';

async function clearLocalAppData(): Promise<void> {
  await Promise.all([
    idbClearPendingOps(),
    idbClearLandedOps(),
    idbClearRetainedOps(),
    idbClearCalendar(),
    idbClearCanonical().finally(resetPullCache),
  ]);
}

function clearCredentials(): void {
  localStorage.removeItem('alongside_api');
  localStorage.removeItem('alongside_token');
  localStorage.removeItem('alongside_session');
  localStorage.setItem('alongside_logged_out', 'true');
}

/** Wipe this device's copy of the workspace and the saved credentials. A failed wipe cancels the log out. */
export async function logOut(dispatch: Dispatch<AppAction>): Promise<void> {
  try {
    await clearLocalAppData();
  } catch {
    dispatch({ type: 'SET_TOAST', message: 'Could not clear local data. Log out was cancelled.' });
    return;
  }
  clearCredentials();
  dispatch({ type: 'LOG_OUT' });
  pushNav({ view: 'tasks', projectId: null, filterId: null, detailId: null, editId: null });
}
