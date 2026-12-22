import type { AppState } from '../../context/reducer';

export const SYNC_TEXT: Record<AppState['syncStatus'] | 'logged-out', string> = {
  offline: 'Worker unreachable - changes saved locally',
  syncing: 'Syncing...',
  online: 'Synced',
  idle: 'Ready to sync',
  'logged-out': 'Logged out',
};
