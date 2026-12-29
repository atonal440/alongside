import type { Env } from './index';
import { finishAbandonedRollbackQuietly } from './restorePoints';
import { DoWorkspaceBackend, resolveWorkspaceStub } from './workspace/doBackend';

/**
 * Cron backstop: materializes due duties, dispatches any missed reminders, and runs bounded
 * retention pruning (including expired OAuth rows) inside WorkspaceDO. Never throws.
 */
export async function handleScheduled(env: Env): Promise<void> {
  if (env.MAINTENANCE_READ_ONLY === 'true') {
    console.log('scheduled housekeeping skipped: MAINTENANCE_READ_ONLY=true');
    return;
  }
  await finishAbandonedRollbackQuietly(env);
  try {
    const summary = await new DoWorkspaceBackend(resolveWorkspaceStub(env)).materializeDueDuties();
    if (summary.duties > 0 || summary.failed > 0) {
      console.log(`duties: ${summary.instances} instance(s) for ${summary.duties} duty(ies), ${summary.failed} failed`);
    }
  } catch (cause) {
    console.error('scheduled housekeeping failed', cause);
  }
}
