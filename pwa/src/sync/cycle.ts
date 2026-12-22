import type { ApiConfig } from '../api/client';
import { flushPendingOps, type FlushSummary } from '../api/sync';
import { refreshFromCanonical, type RefreshResult } from './refresh';
import { loadView } from './view';

/**
 * One sync cycle: send the queue, then bring the canonical copy current.
 *
 * No pull while a send is unresolved: a command the server committed but whose reply was lost
 * would be absorbed into the canonical copy while still queued, and the revision predicted for
 * the next write would count it twice. The next cycle pulls once the queue has flushed. (If an
 * accepted op left no ledger entry, only a pull can show it, so pull anyway.)
 */
export async function runSyncCycle(config: ApiConfig): Promise<{ flush: FlushSummary; result: RefreshResult }> {
  const flush = await flushPendingOps(config);
  if (!flush.halted || flush.unrecorded) return { flush, result: await refreshFromCanonical(config) };
  const view = await loadView(config.apiBase);
  return { flush, result: { online: true, tasks: view.tasks, projects: view.projects, links: view.links, duties: view.duties, reminders: view.reminders, tags: view.tags, planningZone: view.planningZone } };
}
