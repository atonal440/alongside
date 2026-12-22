import type { Timezone } from '@shared/parse';
import type { Duty, Project, Reminder, SavedFilter, Tag, Task, TaskLink } from '../types';
import type { ApiConfig } from '../api/client';
import { idbClearLandedOps, idbGetLandedOps } from '../idb/landedOps';
import { isAbsorbed, opsAhead } from './ledger';
import { currentWorkspace, pullWorkspace } from './pull';
import { markReconciled } from '../api/sync';
import { overlayPendingOps } from './overlay';

export interface RefreshResult {
  online: boolean;
  /** True when canonical did not change and no pending/landed ops remain — UI can skip SET_DATA. */
  unchanged?: boolean;
  tasks?: Task[];
  projects?: Project[];
  links?: TaskLink[];
  duties?: Duty[];
  reminders?: Reminder[];
  tags?: Tag[];
  filters?: SavedFilter[];
  planningZone?: Timezone | null;
}

/**
 * The read path: bring the canonical store current and replay the pending-op queue on top.
 * Offline or failed pulls report offline and change nothing stored. Because queued ops are
 * replayed every time, an offline-created task or edit survives a refresh by construction.
 */
export async function refreshFromCanonical(config: ApiConfig): Promise<RefreshResult> {
  // Ledger entries are tidied one pull late: only those the canonical copy as it stood *before* this pull
  // already showed. A reader holding an older canonical read then still finds the entry it needs.
  const before = await currentWorkspace(config.apiBase);
  const tidy = (await idbGetLandedOps()).filter(entry => isAbsorbed(entry, before)).map(({ op }) => op.id);
  const outcome = await pullWorkspace(config, { fresh: true });
  if (outcome.kind === 'failed') return { online: false };
  markReconciled();
  try {
    await idbClearLandedOps(tidy);
    const ahead = await opsAhead(outcome.workspace);
    const unchanged = outcome.kind === 'unchanged' && ahead.length === 0 && tidy.length === 0;
    const view = overlayPendingOps(outcome.workspace, ahead);
    return { online: true, unchanged, tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties, reminders: view.reminders, tags: view.tags, filters: view.filters, planningZone: view.planningZone };
  } catch (error) {
    console.warn('[sync] could not build the canonical view', error);
    return { online: false };
  }
}
