import { MAX_TASK_DEPTH } from './hierarchy';
import type { Priority } from './parse';
import type { Project, Task, TaskLink } from './schema';
import { parseTemporalPointText, resolveDateBoundary } from './temporal';

export function isDeferred(task: Pick<Task, 'defer_kind' | 'defer_until'>, nowIso: string): boolean {
  if (task.defer_kind === 'someday') return true;
  if (task.defer_kind === 'until') {
    return !!task.defer_until && task.defer_until > nowIso;
  }
  return false;
}

type ProjectNode = Pick<Project, 'id' | 'parent_id' | 'status'>;

/**
 * Projects hidden by archiving, each with the nearest archived project that hides it: itself or one above it.
 * Computed on every read, never stored, so reopening brings back exactly what was there. Loop-safe.
 */
export function archivedBy(projects: readonly ProjectNode[]): ReadonlyMap<string, string> {
  const byId = new Map<string, ProjectNode>(projects.map(project => [project.id, project]));
  const found = new Map<string, string>();
  for (const project of projects) {
    const seen = new Set<string>();
    for (let at: ProjectNode | undefined = project; at !== undefined && !seen.has(at.id); at = byId.get(at.parent_id ?? '')) {
      seen.add(at.id);
      if (at.status !== 'archived') continue;
      found.set(project.id, at.id);
      break;
    }
  }
  return found;
}

const minuteIso = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}:00Z`;

/** The instant a stored date-role column resolves to, or null when unset or unreadable. */
function roleBoundaryMs(text: string | null, role: 'available_from' | 'deadline'): number | null {
  if (text === null) return null;
  const point = parseTemporalPointText(text);
  const boundary = point.ok ? resolveDateBoundary(point.value, role) : null;
  return boundary?.ok ? Date.parse(boundary.value.at) : null;
}

/** UTC instant (minute ISO text) at which the hard deadline passes, or null when none is set. */
export function deadlineBoundary(task: Pick<Task, 'deadline'>): string | null {
  const ms = roleBoundaryMs(task.deadline, 'deadline');
  return ms === null ? null : minuteIso(ms);
}

/** A task and its ancestors, nearest first, ending at the top-level task. Loop-safe and depth-bounded. */
function chainOf(task: Task, byId: ReadonlyMap<string, Task>): Task[] {
  const chain = [task];
  const seen = new Set([task.id]);
  for (
    let at = task.parent_id ? byId.get(task.parent_id) : undefined;
    at !== undefined && !seen.has(at.id) && chain.length <= MAX_TASK_DEPTH + 1;
    at = at.parent_id ? byId.get(at.parent_id) : undefined
  ) {
    chain.push(at);
    seen.add(at.id);
  }
  return chain;
}

export interface EffectiveBoundary {
  /** UTC instant (minute ISO text) the boundary resolves to. */
  at: string;
  /** The task, itself or an ancestor, whose own date role sets it. */
  sourceId: string;
}
export interface EffectiveDates {
  /** The latest opening among the task and its ancestors. */
  availableFrom: EffectiveBoundary | null;
  /** The earliest hard deadline among the task and its ancestors. */
  deadline: EffectiveBoundary | null;
  /** True when availability does not open strictly before the deadline: infeasible, not corrupt. */
  windowEmpty: boolean;
}

interface EffectiveInternal {
  effective: EffectiveDates;
  opensMs: number | null;
  closesMs: number | null;
}

/**
 * Pre-indexed workspace view for O(1) amortized readiness, effective-date, and score queries
 * across an entire task list (eliminates O(N^2) Map rebuilds and linear link/subtask scans).
 */
export interface ReadinessIndex {
  readonly byId: ReadonlyMap<string, Task>;
  readonly blocksTo: ReadonlyMap<string, readonly string[]>;
  readonly openSubtasks: ReadonlyMap<string, number>;
  readonly effectiveCache: Map<string, EffectiveInternal>;
  readonly archivedBy: ReadonlyMap<string, string>;
}

/** Without `projects`, tasks in archived projects are judged as if theirs were open. */
export function createReadinessIndex(tasks: readonly Task[], links: readonly TaskLink[] = [], projects: readonly Project[] = []): ReadinessIndex {
  const byId = new Map<string, Task>();
  const openSubtasks = new Map<string, number>();
  for (const task of tasks) {
    byId.set(task.id, task);
    if (task.parent_id && task.status === 'pending') {
      openSubtasks.set(task.parent_id, (openSubtasks.get(task.parent_id) ?? 0) + 1);
    }
  }
  const blocksTo = new Map<string, string[]>();
  for (const link of links) {
    if (link.link_type !== 'blocks') continue;
    let list = blocksTo.get(link.to_task_id);
    if (!list) {
      list = [];
      blocksTo.set(link.to_task_id, list);
    }
    list.push(link.from_task_id);
  }
  return { byId, blocksTo, openSubtasks, effectiveCache: new Map(), archivedBy: archivedBy(projects) };
}

function effectiveInternal(task: Task, byId: ReadonlyMap<string, Task>, cache?: Map<string, EffectiveInternal>): EffectiveInternal {
  if (cache) {
    const cached = cache.get(task.id);
    if (cached) return cached;
  }
  let opensMs: number | null = null;
  let opensSource: string | null = null;
  let closesMs: number | null = null;
  let closesSource: string | null = null;
  const chain = task.parent_id ? chainOf(task, byId) : [task];
  for (const member of chain) {
    const opens = roleBoundaryMs(member.available_from, 'available_from');
    if (opens !== null && (opensMs === null || opens > opensMs)) {
      opensMs = opens;
      opensSource = member.id;
    }
    const closes = roleBoundaryMs(member.deadline, 'deadline');
    if (closes !== null && (closesMs === null || closes < closesMs)) {
      closesMs = closes;
      closesSource = member.id;
    }
  }
  const availableFrom = opensMs !== null && opensSource !== null ? { at: minuteIso(opensMs), sourceId: opensSource } : null;
  const deadline = closesMs !== null && closesSource !== null ? { at: minuteIso(closesMs), sourceId: closesSource } : null;
  const windowEmpty = opensMs !== null && closesMs !== null && opensMs >= closesMs;
  const result: EffectiveInternal = { effective: { availableFrom, deadline, windowEmpty }, opensMs, closesMs };
  cache?.set(task.id, result);
  return result;
}

/**
 * Hard date roles after inheritance: a subtask cannot start before any ancestor opens or finish
 * after any ancestor's deadline. Targets (due_date) are never inherited. Ties go to the nearest
 * task so the source is the one the user most plausibly set.
 */
export function effectiveDates(task: Task, tasks: readonly Task[] | ReadinessIndex): EffectiveDates {
  if ('byId' in tasks) return effectiveInternal(task, tasks.byId, tasks.effectiveCache).effective;
  const byId = task.parent_id ? new Map(tasks.map(candidate => [candidate.id, candidate])) : new Map<string, Task>();
  return effectiveInternal(task, byId).effective;
}

/**
 * False while available_from is still in the future. A missing or unreadable value never blocks.
 * Pass the workspace's tasks (or a ReadinessIndex) to include ancestors' openings.
 */
export function isAvailable(
  task: Pick<Task, 'available_from'> & Partial<Task>,
  nowIso: string,
  tasks?: readonly Task[] | ReadinessIndex,
): boolean {
  let opens: number | null;
  if (tasks !== undefined && task.id !== undefined) {
    if ('byId' in tasks) {
      opens = effectiveInternal(task as Task, tasks.byId, tasks.effectiveCache).opensMs;
    } else {
      const byId = task.parent_id ? new Map(tasks.map(candidate => [candidate.id, candidate])) : new Map<string, Task>();
      opens = effectiveInternal(task as Task, byId).opensMs;
    }
  } else {
    opens = roleBoundaryMs(task.available_from, 'available_from');
  }
  return opens === null || opens <= Date.parse(nowIso);
}

/** Unfinished prerequisites of a task, each with the ancestor whose prerequisite it is (absent for the task's own). */
function openPrerequisitesIndexed(chain: readonly Task[], index: ReadinessIndex): { taskId: string; via?: string }[] {
  const found: { taskId: string; via?: string }[] = [];
  for (let depth = 0; depth < chain.length; depth += 1) {
    const member = chain[depth]!;
    const blockers = index.blocksTo.get(member.id);
    if (!blockers) continue;
    for (const blockerId of blockers) {
      const blocker = index.byId.get(blockerId);
      if (blocker && blocker.status !== 'done') {
        found.push(depth === 0 ? { taskId: blocker.id } : { taskId: blocker.id, via: member.id });
      }
    }
  }
  return found;
}

/** True when any ancestor of the task is finished. */
export function hasDoneAncestor(task: Task, tasks: readonly Task[] | ReadinessIndex): boolean {
  if (!task.parent_id) return false;
  const byId = 'byId' in tasks ? tasks.byId : new Map(tasks.map(candidate => [candidate.id, candidate]));
  const chain = chainOf(task, byId);
  for (let i = 1; i < chain.length; i += 1) {
    if (chain[i]!.status === 'done') return true;
  }
  return false;
}

/** True when the task, or an ancestor whose prerequisites apply to it, waits on an unfinished task. */
export function hasActiveBlocker(
  task: Pick<Task, 'id'> & Partial<Task>,
  links: readonly TaskLink[] | ReadinessIndex,
  tasks: readonly Task[] = [],
): boolean {
  const index = 'byId' in links ? links : createReadinessIndex(tasks, links);
  const self = index.byId.get(task.id) ?? (task as Task);
  return openPrerequisitesIndexed(chainOf(self, index.byId), index).length > 0;
}

export type ReadinessReason =
  | { code: 'not_pending' }
  | { code: 'deferred'; until: string | null }
  | { code: 'not_yet_available'; opensAt: string; sourceId: string }
  | { code: 'blocked_by'; taskId: string; via?: string }
  | { code: 'ancestor_done'; taskId: string }
  | { code: 'project_archived'; projectId: string };
export type ReadinessWarning =
  | { code: 'empty_window'; availableFrom: EffectiveBoundary; deadline: EffectiveBoundary }
  | { code: 'deadline_passed'; at: string; sourceId: string }
  | { code: 'open_subtasks'; count: number };
export interface Readiness {
  ready: boolean;
  /** Why the task cannot be started now; empty exactly when ready. */
  reasons: ReadinessReason[];
  /** Things worth knowing that do not gate readiness. */
  warnings: ReadinessWarning[];
  effective: EffectiveDates;
}

export function readinessIndexed(task: Task, index: ReadinessIndex, nowIso: string): Readiness {
  const chain = task.parent_id ? chainOf(task, index.byId) : [task];
  const { effective, opensMs, closesMs } = effectiveInternal(task, index.byId, index.effectiveCache);
  const nowMs = Date.parse(nowIso);
  const reasons: ReadinessReason[] = [];
  if (task.status !== 'pending') reasons.push({ code: 'not_pending' });
  if (isDeferred(task, nowIso)) reasons.push({ code: 'deferred', until: task.defer_kind === 'until' ? task.defer_until : null });
  if (effective.availableFrom && opensMs !== null && opensMs > nowMs) {
    reasons.push({ code: 'not_yet_available', opensAt: effective.availableFrom.at, sourceId: effective.availableFrom.sourceId });
  }
  for (const blocker of openPrerequisitesIndexed(chain, index)) reasons.push({ code: 'blocked_by', ...blocker });
  for (let i = 1; i < chain.length; i += 1) {
    const ancestor = chain[i]!;
    if (ancestor.status === 'done') reasons.push({ code: 'ancestor_done', taskId: ancestor.id });
  }
  const archived = task.project_id === null ? undefined : index.archivedBy.get(task.project_id);
  if (archived !== undefined) reasons.push({ code: 'project_archived', projectId: archived });
  const warnings: ReadinessWarning[] = [];
  if (effective.windowEmpty && effective.availableFrom && effective.deadline) {
    warnings.push({ code: 'empty_window', availableFrom: effective.availableFrom, deadline: effective.deadline });
  }
  if (task.status === 'pending' && effective.deadline && closesMs !== null && closesMs < nowMs) {
    warnings.push({ code: 'deadline_passed', at: effective.deadline.at, sourceId: effective.deadline.sourceId });
  }
  const open = index.openSubtasks.get(task.id) ?? 0;
  if (open > 0) warnings.push({ code: 'open_subtasks', count: open });
  return { ready: reasons.length === 0, reasons, warnings, effective };
}

/**
 * Whether a task can be started now, with a reason for every gate that is closed: status,
 * deferral, inherited availability, unfinished prerequisites (its own and its ancestors'), a
 * finished ancestor and an archived project. Focus and priority never gate it.
 */
export function readiness(task: Task, links: readonly TaskLink[], tasks: readonly Task[], nowIso: string, projects: readonly Project[] = []): Readiness {
  return readinessIndexed(task, createReadinessIndex(tasks, links, projects), nowIso);
}

export function isReady(task: Task, links: readonly TaskLink[], tasks: readonly Task[], nowIso: string, projects: readonly Project[] = []): boolean {
  return readiness(task, links, tasks, nowIso, projects).ready;
}

export function isReadyIndexed(task: Task, index: ReadinessIndex, nowIso: string): boolean {
  return readinessIndexed(task, index, nowIso).ready;
}

export function isFocused(task: Pick<Task, 'focused_until'>, nowIso: string): boolean {
  return !!task.focused_until && task.focused_until > nowIso;
}

/** What a judged priority adds to the ready order. Never enough to pass a closed gate, which scores 5. */
const PRIORITY_POINTS: Record<Priority, number> = { none: 0, low: -3, normal: 2, high: 6, urgent: 11 };

export function readinessScoreIndexed(task: Task, nowIso: string, index: ReadinessIndex): number {
  if (task.status === 'done') return 0;
  if (task.project_id !== null && index.archivedBy.has(task.project_id)) return 5;
  const nowMs = Date.parse(nowIso);
  const chain = task.parent_id ? chainOf(task, index.byId) : [task];
  for (let i = 1; i < chain.length; i += 1) {
    if (chain[i]!.status === 'done') return 5;
  }
  if (openPrerequisitesIndexed(chain, index).length > 0) return 5;
  const { opensMs, closesMs } = effectiveInternal(task, index.byId, index.effectiveCache);
  if (opensMs !== null && opensMs > nowMs) return 5;

  let score = 10;
  if (task.kickoff_note) score += 20;
  if (task.session_log) score += 15;
  if (isFocused(task, nowIso)) score += 12;
  if (nowMs - Date.parse(task.updated_at) < 14 * 86_400_000) score += 8;

  score += PRIORITY_POINTS[task.priority];

  const dueMs = task.due_date ? Date.parse(task.due_date) : null;
  let pressure = 0;
  if (dueMs !== null) {
    if (dueMs < nowMs) pressure = 10;
    else if (dueMs < nowMs + 86_400_000) pressure = 7;
    else if (dueMs <= nowMs + 7 * 86_400_000) pressure = 3;
  }
  if (closesMs !== null) {
    if (closesMs < nowMs) pressure = Math.max(pressure, 12);
    else if (closesMs < nowMs + 86_400_000) pressure = Math.max(pressure, 9);
    else if (closesMs <= nowMs + 7 * 86_400_000) pressure = Math.max(pressure, 4);
  }
  return score + pressure;
}

export function readinessScore(
  task: Task,
  nowIso: string,
  links: readonly TaskLink[] = [],
  tasks: readonly Task[] = [],
  projects: readonly Project[] = [],
): number {
  return readinessScoreIndexed(task, nowIso, createReadinessIndex(tasks, links, projects));
}
