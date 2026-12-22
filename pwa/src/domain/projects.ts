import { MAX_PROJECT_DEPTH, subtreeIds } from '@shared/hierarchy';
import { compareSiblings, projectPath } from '@shared/projects';
import { archivedBy } from '@shared/readiness';
import { resolveReminder } from '@shared/reminders';
import type { Timezone } from '@shared/parse';
import type { Duty, Project, Reminder, Task, TaskLink } from '../types';

/** The project tree as the app shows it, and what archiving or deleting a project would do. Pure. */

export interface ProjectNode {
  project: Project;
  /** 0 for a project at the top of the list it was built from. */
  depth: number;
  children: ProjectNode[];
}

/** The given projects as a tree in display order. One whose parent is not among them is at the top. */
export function projectTree(projects: readonly Project[]): ProjectNode[] {
  const ids = new Set<string>(projects.map(p => p.id));
  const childrenOf = new Map<string | null, Project[]>();
  for (const project of projects) {
    const parent = project.parent_id !== null && ids.has(project.parent_id) ? project.parent_id : null;
    const siblings = childrenOf.get(parent);
    if (siblings) siblings.push(project);
    else childrenOf.set(parent, [project]);
  }
  const under = (parent: string | null, depth: number): ProjectNode[] =>
    [...(childrenOf.get(parent) ?? [])].sort(compareSiblings).map(project => ({ project, depth, children: under(project.id, depth + 1) }));
  return under(null, 0);
}

export function flattenTree(nodes: readonly ProjectNode[]): ProjectNode[] {
  return nodes.flatMap(node => [node, ...flattenTree(node.children)]);
}

/** Projects not hidden by archiving. */
export function openProjects(projects: readonly Project[]): Project[] {
  const hidden = archivedBy(projects);
  return projects.filter(p => !hidden.has(p.id));
}

/** A project's direct subprojects in display order; `null` gives the top level. */
export function subprojectsOf(projects: readonly Project[], id: string | null): Project[] {
  return projects.filter(p => p.parent_id === id).sort(compareSiblings);
}

/** "Home / Garden". */
export function pathTitle(projects: readonly Project[], id: string): string {
  return projectPath(projects, id).map(p => p.title).join(' / ');
}

/** Unfinished tasks in each project and everything under it. Steps count with their task, unless that is finished. */
export function openCounts(projects: readonly Project[], tasks: readonly Task[]): ReadonlyMap<string, number> {
  const own = new Map<string, number>();
  const open = new Set<string>(tasks.filter(t => t.status === 'pending').map(t => t.id));
  for (const task of tasks) {
    if (task.status === 'pending' && task.project_id !== null && !open.has(task.parent_id ?? '')) own.set(task.project_id, (own.get(task.project_id) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  const add = (node: ProjectNode): number => {
    const sum = node.children.reduce((total, child) => total + add(child), own.get(node.project.id) ?? 0);
    counts.set(node.project.id, sum);
    return sum;
  };
  projectTree(projects).forEach(add);
  return counts;
}

/** Where a project can go: open projects outside its own subtree that leave room for all of it. `null` is a new project. */
export function parentChoices(projects: readonly Project[], movingId: string | null): ProjectNode[] {
  const inside = movingId === null ? new Set<string>() : subtreeIds(projects, movingId);
  const depthOf = (id: string) => projectPath(projects, id).length;
  const height = movingId === null ? 1 : Math.max(...[...inside].map(depthOf)) - depthOf(movingId) + 1;
  return flattenTree(projectTree(openProjects(projects)))
    .filter(node => !inside.has(node.project.id) && node.depth + 1 + height <= MAX_PROJECT_DEPTH);
}

export interface Affected {
  /** Subprojects that go with it. */
  subprojects: number;
  /** Unfinished tasks in it and under it. */
  open: number;
  /** All tasks in it and under it. */
  tasks: number;
  /** Routines in it and under it that have not ended. */
  routines: number;
  activeRoutines: number;
  /** Reminders on its unfinished tasks that are still to ring. */
  reminders: number;
  /** Unfinished tasks elsewhere that wait on one of its unfinished tasks. */
  waiting: number;
}

interface Workspace {
  projects: readonly Project[];
  tasks: readonly Task[];
  links: readonly TaskLink[];
  duties: readonly Duty[];
  reminders: readonly Reminder[];
  planningZone: Timezone | null;
}

/**
 * What archiving or deleting a project touches, for the dialog to say. For archiving, parts already archived are left
 * out: they don't leave the lists again, and don't come back with the rest.
 */
export function affectedBy(id: string, change: 'archive' | 'delete', { projects, tasks, links, duties, reminders, planningZone }: Workspace, nowIso: string): Affected {
  const whole = subtreeIds(projects, id);
  const scope = change === 'archive' ? subtreeIds(openProjects(projects), id) : whole;
  const inside = (row: { project_id: string | null }) => row.project_id !== null && scope.has(row.project_id);
  const mine = tasks.filter(inside);
  const open = new Set<string>(mine.filter(t => t.status === 'pending').map(t => t.id));
  const openElsewhere = new Set<string>(tasks.filter(t => t.status === 'pending' && !(t.project_id !== null && whole.has(t.project_id))).map(t => t.id));
  const waiting = new Set(links.filter(l => l.link_type === 'blocks' && open.has(l.from_task_id) && openElsewhere.has(l.to_task_id)).map(l => l.to_task_id));
  const routines = duties.filter(d => inside(d) && d.status !== 'ended');
  const ringing = reminders.filter(r => {
    if (r.status !== 'active' || r.task_id === null || !open.has(r.task_id)) return false;
    const resolution = resolveReminder(r, tasks, planningZone);
    return resolution.state === 'scheduled' && resolution.dueAt > nowIso;
  });
  return {
    subprojects: scope.size - 1, open: open.size, tasks: mine.length, routines: routines.length,
    activeRoutines: routines.filter(d => d.status === 'active').length, reminders: ringing.length, waiting: waiting.size,
  };
}
