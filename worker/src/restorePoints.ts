import { parseRollbackInput, type RestorePoints, type RollbackResult, type RollbackTarget } from '@shared/wire/restorePoints';
import { CommandError } from './domain/commands';
import { invalidInput } from './domain/temporalFoundation';
import type { Env } from './index';
import { readJson } from './parse/request';
import { ROLLBACK_JOURNAL_NAME, resolveWorkspaceStub } from './workspace/doBackend';
import { WORKSPACE_MIGRATIONS } from './workspace/migrations';
import type { RestoreState } from './workspace/restorePoints';
import { unwrapRpc } from './workspace/rpc';
import type { WorkspaceDO } from './workspace/WorkspaceDO';

const LIST_PATH = '/api/v2/restore-points';
const ROLLBACK_PATH = '/api/v2/rollback';

export const isRestorePointPath = (pathname: string): boolean => pathname === LIST_PATH || pathname === ROLLBACK_PATH;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Says what each point means for the version deployed now. This runs in the Worker because after a
 * deploy the Durable Object can keep running the previous version for a few minutes.
 */
export function describeRestoreState(state: RestoreState, known: readonly { id: string }[] = WORKSPACE_MIGRATIONS): RestorePoints {
  const ids = known.map(migration => migration.id);
  return {
    contractVersion: 2,
    available: state.available,
    earliest: state.earliest as RestorePoints['earliest'],
    points: state.points.map(({ schema_ids, ...point }) => ({
      ...point,
      at: point.at as RestorePoints['points'][number]['at'],
      reapplies: ids.filter(id => !schema_ids.includes(id)),
      newer: schema_ids.filter(id => !ids.includes(id)),
    })),
    migrations: state.applied
      .filter(row => ids.includes(row.id))
      .map(row => ({ id: row.id, at: row.applied_at as RestorePoints['migrations'][number]['at'] })),
    newer: state.applied.map(row => row.id).filter(id => !ids.includes(id)),
  };
}

type Stub = Pick<WorkspaceDO, 'rpcPrepareRollback' | 'rpcRestart' | 'rpcFinishRollback'>;
type Journal = Pick<WorkspaceDO, 'rpcReadRollbackJournal' | 'rpcWriteRollbackJournal'>;
/** Functions, because the restart breaks every stub made before it. */
export interface RollbackObjects { workspace: () => Stub; journal: () => Journal }

/** A journal entry this old no longer belongs to a request that is still running. */
const ABANDONED_MS = 60_000;

const rollbackObjects = (env: Env): RollbackObjects => ({
  workspace: () => resolveWorkspaceStub(env),
  journal: () => resolveWorkspaceStub(env, ROLLBACK_JOURNAL_NAME),
});

const failure = (code: string, message: string, recoveryHint: string, status: number): CommandError =>
  new CommandError({ code, path: [], message, retryable: status === 503, recoveryHint }, status);

/** Finishes a rollback whose request died between the restart and the last step. The cron calls this, and so does the next rollback. */
export async function finishAbandonedRollback({ workspace, journal }: RollbackObjects, now = Date.now()): Promise<void> {
  const carry = await journal().rpcReadRollbackJournal();
  if (carry === null) return;
  if (now - Date.parse(carry.startedAt) < ABANDONED_MS) throw failure('rollback_in_progress', 'Another rollback is still running.', 'Wait a minute, then look again.', 503);
  const finished = unwrapRpc(await workspace().rpcFinishRollback(carry));
  console.warn(`rollback: ${finished ? 'finished late' : 'dropped, the database had not gone back'}; undo bookmark ${carry.undo}`);
  await journal().rpcWriteRollbackJournal(null);
}

/** For the cron: never throws. */
export async function finishAbandonedRollbackQuietly(env: Env): Promise<void> {
  try {
    await finishAbandonedRollback(rollbackObjects(env));
  } catch (cause) {
    console.error('rollback: could not finish an earlier one', cause);
  }
}

const clearJournal = (journal: RollbackObjects['journal']): Promise<void> =>
  journal().rpcWriteRollbackJournal(null).catch((cause: unknown) => console.error('rollback: journal not cleared; finishing twice is harmless', cause));

/** Prepare, write the journal, restart, finish. See docs/worker/restore-points.md for what each failure leaves behind. */
export async function rollBack(objects: RollbackObjects, target: RollbackTarget, waitMs = 250): Promise<RollbackResult> {
  const { workspace, journal } = objects;
  await finishAbandonedRollback(objects);
  const carry = unwrapRpc(await workspace().rpcPrepareRollback(target));
  console.warn(`rollback: started; undo bookmark ${carry.undo}`);
  // If this fails there is no restart, and the workspace opens again by itself.
  await journal().rpcWriteRollbackJournal(carry);
  let restart = true;
  let refusal: unknown = failure('rollback_not_done', 'The workspace did not go back. Nothing was changed.', 'Try again.', 500);
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, waitMs * 2 ** (attempt - 1)));
    if (restart) {
      const answer = await workspace().rpcRestart(carry.marker).catch(() => null); // How a restart ends for its caller.
      // Not the last word: the platform can repeat a call that broke off, and then the restarted workspace refuses it.
      if (answer !== null && !answer.ok) {
        try { unwrapRpc(answer); } catch (cause) { refusal = cause; }
      }
    }
    let finished: boolean;
    try {
      finished = unwrapRpc(await workspace().rpcFinishRollback(carry));
    } catch (cause) {
      console.error('rollback: could not finish yet', cause);
      // Still waiting for its restart, so the call for it never arrived.
      restart = cause instanceof CommandError && cause.detail.code === 'rollback_in_progress';
      continue;
    }
    await clearJournal(journal);
    if (finished) return { contractVersion: 2, rolledBack: true, undo: { bookmark: carry.undo } };
    throw refusal;
  }
  throw failure('rollback_unfinished', 'The workspace did not answer after its restart, so it is not clear yet whether your data went back.',
    `Look again in 15 minutes: a rollback that did happen is finished by itself. The undo bookmark is ${carry.undo}.`, 500);
}

/** Owner only: `index.ts` lets nothing but AUTH_TOKEN reach /api. */
export async function handleRestorePointRequest(request: Request, url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  try {
    if (url.pathname === LIST_PATH) {
      if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
      return json(describeRestoreState(unwrapRpc(await resolveWorkspaceStub(env).rpcRestoreState())));
    }
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (env.MAINTENANCE_READ_ONLY === 'true') {
      throw new CommandError({ code: 'maintenance_read_only', path: [], message: 'The workspace is read-only for maintenance.', retryable: true, recoveryHint: 'Retry when maintenance is over.' }, 503);
    }
    const body = await readJson(request);
    if (!body.ok) throw new CommandError(invalidInput(body.error), 400);
    const input = parseRollbackInput(body.value);
    if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
    const work = rollBack(rollbackObjects(env), input.value.target);
    // Finish even if the phone that asked goes offline.
    ctx?.waitUntil(work.catch(() => undefined));
    return json(await work);
  } catch (error) {
    if (error instanceof CommandError) return json({ contractVersion: 2, error: error.detail }, error.status);
    throw error;
  }
}
