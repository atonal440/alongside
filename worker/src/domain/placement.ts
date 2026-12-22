import type { Revision } from '@shared/parse';
import { MAX_PROJECT_DEPTH, MAX_TASK_DEPTH } from '@shared/hierarchy';
import type { EntitySnapshot } from '@shared/wire/versions';
import { CommandError } from './errors';
import type { PreCheck } from './Op';

export type TreeSnapshot = Extract<EntitySnapshot, { entity: 'task' | 'project' }>;
/** The parent a command names, pinned to the revision the caller saw. */
export interface ParentPin { id: string; expectedRevision: Revision }
/** Where a task or project is going, as read for one command. */
export interface Placement {
  parent: TreeSnapshot;
  /** The parent's own ancestors, nearest first; stops early at the moved row, which is a loop. */
  ancestors: readonly TreeSnapshot[];
  /** Levels below the moved row; 0 for a row without children. */
  height: number;
}

const RULES = {
  task: { noun: 'task', maxDepth: MAX_TASK_DEPTH },
  project: { noun: 'project', maxDepth: MAX_PROJECT_DEPTH },
} as const;

/** Refuses a parent that is missing, stale, in a loop or too deep, and returns the checks that hold it in place. */
export function placementAssertions(child: TreeSnapshot, pin: ParentPin, placement: Placement | null, path: string[]): PreCheck[] {
  const { noun, maxDepth } = RULES[child.entity];
  const reject = (message: string, recoveryHint: string) => new CommandError({ code: 'invalid_transition', path, message, retryable: false, currentEntity: child, recoveryHint });
  if (pin.id === child.id) throw reject(`A ${noun} cannot be its own parent.`, 'Choose a different parent.');
  if (placement === null || placement.parent.entity !== child.entity || placement.parent.id !== pin.id) throw new Error('Selected parent snapshot mismatch.');
  const { parent, ancestors, height } = placement;
  if (parent.row === null || parent.version?.revision !== pin.expectedRevision) throw new CommandError({ code: 'revision_conflict', path,
    message: 'Selected parent is missing or changed.', retryable: false, currentEntity: parent, expectedRevision: pin.expectedRevision,
    recoveryHint: 'Retain the placement intent and inspect the selected parent before explicitly rebasing with a new command ID.',
  });
  if (parent.structuralRevision !== child.structuralRevision) throw new CommandError({ code: 'structural_conflict', path: ['commands', '0', 'expectedStructuralRevision'],
    message: 'Workspace changed between hierarchy reads.', retryable: false, currentEntity: parent, expectedStructuralRevision: child.structuralRevision,
    recoveryHint: 'Retain the placement intent and preview again after explicitly rebasing with a new command ID.',
  });
  const chain = [parent, ...ancestors];
  if (chain.some(above => above.id === child.id)) throw reject(`That placement would make the ${noun} its own ancestor.`, `Choose a parent outside this ${noun}'s own sub${noun}s.`);
  if (chain.length + 1 + height > maxDepth) throw reject(`${noun === 'task' ? 'Tasks' : 'Projects'} nest at most ${maxDepth} levels deep.`, 'Choose a shallower parent.');
  return parent.entity === 'task'
    ? [{ kind: 'entity.revision', key: { entity: 'task', id: parent.id }, expected: pin.expectedRevision }, { kind: 'task.exists', id: parent.id }]
    : [{ kind: 'entity.revision', key: { entity: 'project', id: parent.id }, expected: pin.expectedRevision }, { kind: 'project.exists', id: parent.id }];
}
