import { subtreeIds } from '@shared/hierarchy';
import type { AffectedRow } from '@shared/wire/affected';
import type { Intent } from './intent';
import type { OverlayView } from './overlay';

type Rows = Pick<OverlayView, 'tasks' | 'duties'>;

/**
 * Lists the rows a change moves besides the one it names, with the revision each will have when it is sent. The worker
 * refuses the change if they are not the ones it finds, so edits queued behind it can rely on them. Called whenever a
 * change is queued, a retry included, so the list always describes the workspace the user is looking at.
 */
export function withAffected(intent: Intent, view: () => Rows, revisionOf: (identity: string) => number | null): Intent {
  if (intent.kind !== 'task.project' && intent.kind !== 'project.delete') return intent;
  const { tasks, duties } = view();
  const row = <E extends AffectedRow['entity']>(entity: E) => ({ id }: { id: Extract<AffectedRow, { entity: E }>['id'] }) =>
    ({ entity, id, expectedRevision: revisionOf(`${entity}:${id}`) ?? 0 }) as AffectedRow;
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  let affected: AffectedRow[];
  if (intent.kind === 'task.project') {
    const tree = subtreeIds(tasks, intent.id);
    affected = tasks.filter(task => task.id !== intent.id && tree.has(task.id)).sort(byId).map(row('task'));
  } else {
    affected = [
      ...tasks.filter(task => task.project_id === intent.id).sort(byId).map(row('task')),
      ...duties.filter(duty => duty.project_id === intent.id).sort(byId).map(row('duty')),
    ];
  }
  return { ...intent, affected };
}
