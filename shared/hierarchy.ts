/** Longest permitted parent chain, counting the task itself. */
export const MAX_TASK_DEPTH = 32;
/** Longest permitted chain of projects, counting the project itself. */
export const MAX_PROJECT_DEPTH = 5;

interface TreeRow { id: string; parent_id?: string | null }
interface TaskTreeRow extends TreeRow { project_id: string | null }
export interface HierarchyProblem { index: number; message: string }

interface TreeRules<Row extends TreeRow> {
  noun: string;
  maxDepth: number;
  /** A reason this row cannot sit under this parent, or null. */
  mismatch?: (row: Row, parent: Row) => string | null;
}

/**
 * Whole-set checks for a tree, used where rows arrive in bulk (import, restore): every parent
 * exists and accepts the child, and no chain loops or runs deeper than the limit.
 * One problem per offending row, in row order.
 */
function treeProblems<Row extends TreeRow>(rows: readonly Row[], { noun, maxDepth, mismatch }: TreeRules<Row>): HierarchyProblem[] {
  const byId = new Map(rows.map(row => [row.id, row] as const));
  const tooDeep = `${noun[0]!.toUpperCase()}${noun.slice(1)}s nest at most ${maxDepth} levels deep.`;
  const problems: HierarchyProblem[] = [];
  rows.forEach((row, index) => {
    const parentId = row.parent_id ?? null;
    if (parentId === null) return;
    const parent = byId.get(parentId);
    if (parentId === row.id) return void problems.push({ index, message: `A ${noun} cannot be its own parent.` });
    if (!parent) return void problems.push({ index, message: `parent_id ${parentId} is not a ${noun} in this document.` });
    const refused = mismatch?.(row, parent) ?? null;
    if (refused !== null) return void problems.push({ index, message: refused });
    let depth = 1;
    for (let at: Row | undefined = parent; at !== undefined; at = at.parent_id ? byId.get(at.parent_id) : undefined) {
      depth++;
      if (at.id === row.id) return void problems.push({ index, message: `The parent chain loops back to this ${noun}.` });
      if (depth > maxDepth + 1) return void problems.push({ index, message: tooDeep });
    }
    if (depth > maxDepth) problems.push({ index, message: tooDeep });
  });
  return problems;
}

/** Tree checks for tasks; a subtask must also share its parent's project. */
export function hierarchyProblems(rows: readonly TaskTreeRow[]): HierarchyProblem[] {
  return treeProblems(rows, {
    noun: 'task',
    maxDepth: MAX_TASK_DEPTH,
    mismatch: (row, parent) => (parent.project_id ?? null) === (row.project_id ?? null) ? null : 'A subtask must be in the same project as its parent.',
  });
}

/** Tree checks for projects. */
export function projectHierarchyProblems(rows: readonly TreeRow[]): HierarchyProblem[] {
  return treeProblems(rows, { noun: 'project', maxDepth: MAX_PROJECT_DEPTH });
}

/** The task or project and everything under it, at every level. Loop-safe; an unknown ID is a set of itself. */
export function subtreeIds(rows: readonly { id: string; parent_id: string | null }[], id: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parent_id === null) continue;
    const siblings = childrenOf.get(row.parent_id);
    if (siblings) siblings.push(row.id);
    else childrenOf.set(row.parent_id, [row.id]);
  }
  const found = new Set([id]);
  // A set visits members added while it is being walked.
  for (const at of found) for (const child of childrenOf.get(at) ?? []) found.add(child);
  return found;
}
