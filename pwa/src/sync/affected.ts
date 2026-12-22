import * as v from 'valibot';
import { subtreeIds } from '@shared/hierarchy';
import { tagIdsOf } from '@shared/tags';
import { AffectedRowsSchema, type AffectedRow } from '@shared/wire/affected';
import type { CanonicalWorkspace } from './canonical';
import { intentTags, withTagReplaced, type Intent } from './intent';
import type { OverlayView } from './overlay';

type Rows = Pick<OverlayView, 'tasks' | 'duties'>;

/**
 * Lists the rows a change moves besides the one it names, with the revision each will have when it is sent. The worker
 * refuses the change if they are not the ones it finds, so edits queued behind it can rely on them. Called whenever a
 * change is queued, a retry included, so the list always describes the workspace the user is looking at.
 */
export function withAffected(intent: Intent, view: () => Rows, revisionOf: (identity: string) => number | null): Intent {
  if (intent.kind !== 'task.project' && intent.kind !== 'project.delete' && intent.kind !== 'tag.delete') return intent;
  const { tasks, duties } = view();
  const rows = (entity: AffectedRow['entity'], members: readonly { id: string }[]) =>
    members.map(({ id }) => ({ entity, id, expectedRevision: revisionOf(`${entity}:${id}`) ?? 0 })).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (intent.kind === 'tag.delete') {
    const carries = (row: { tag_ids: string }) => tagIdsOf(row).includes(intent.id);
    return { ...intent, affected: v.parse(AffectedRowsSchema, [...rows('task', tasks.filter(carries)), ...rows('duty', duties.filter(carries))]) };
  }
  const tree = intent.kind === 'task.project' ? subtreeIds(tasks, intent.id) : null;
  const affected = tree
    ? rows('task', tasks.filter(task => task.id !== intent.id && tree.has(task.id)))
    : [...rows('task', tasks.filter(task => task.project_id === intent.id)), ...rows('duty', duties.filter(duty => duty.project_id === intent.id))];
  return { ...intent, affected: v.parse(AffectedRowsSchema, affected) };
}

/**
 * Leaves out tags that the server has said are deleted. That can happen on another device after a change that puts one
 * on something was made; a retry must then not name it again, or a new routine could never be saved. A tag that is
 * merely unknown here stays: it may be waiting to be made, or be another device's and not pulled yet. Null when that
 * leaves nothing to change.
 */
export function withoutDeletedTags(intent: Intent, { entities }: Pick<CanonicalWorkspace, 'entities'>): Intent | null {
  const left = intentTags(intent).filter(id => entities.get(`tag:${id}`)?.row === null).reduce((rest, id) => withTagReplaced(rest, id, null), intent);
  return left.kind === 'task.tags' && left.add.length + left.remove.length === 0 ? null : left;
}
