import type { Env } from './index';
import { DoWorkspaceBackend, resolveWorkspaceStub } from './workspace/doBackend';
import { unwrapRpc } from './workspace/rpc';

/**
 * Cron backstop: materializes due duties, dispatches any missed reminders, and runs bounded
 * retention pruning (including expired OAuth rows) inside WorkspaceDO, then refreshes the calendar copy. Never throws.
 */
export async function handleScheduled(env: Env): Promise<void> {
  if (env.MAINTENANCE_READ_ONLY === 'true') {
    console.log('scheduled housekeeping skipped: MAINTENANCE_READ_ONLY=true');
    return;
  }
  try {
    const summary = await new DoWorkspaceBackend(resolveWorkspaceStub(env)).materializeDueDuties();
    if (summary.duties > 0 || summary.failed > 0) {
      console.log(`duties: ${summary.instances} instance(s) for ${summary.duties} duty(ies), ${summary.failed} failed`);
    }
  } catch (cause) {
    console.error('scheduled housekeeping failed', cause);
  }
  // On its own, so that trouble with Google never holds back routines and reminders.
  try {
    unwrapRpc(await resolveWorkspaceStub(env).rpcCalendar({ op: 'refresh' }));
  } catch (cause) {
    console.error('calendar refresh failed', cause);
  }
}
