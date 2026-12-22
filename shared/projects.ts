import { deadlineBoundary } from './readiness';
import type { Project, Task } from './schema';
import { localParts, parseTemporalPointText } from './temporal';

type Node = Pick<Project, 'id' | 'parent_id'>;

/** Siblings in display order: by position, then unpositioned ones oldest first. */
export function compareSiblings(a: Pick<Project, 'position' | 'created_at' | 'id'>, b: Pick<Project, 'position' | 'created_at' | 'id'>): number {
  // Two nulls are equal; subtracting infinities would give NaN.
  if (a.position !== b.position) return a.position === null ? 1 : b.position === null ? -1 : a.position - b.position;
  return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}

/** The project and everything under it. Loop-safe; an unknown ID is a set of itself. */
export function projectSubtree(projects: readonly Node[], id: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const project of projects) {
    if (project.parent_id === null) continue;
    const siblings = childrenOf.get(project.parent_id);
    if (siblings) siblings.push(project.id);
    else childrenOf.set(project.parent_id, [project.id]);
  }
  const found = new Set([id]);
  // A set visits members added while it is being walked.
  for (const at of found) for (const child of childrenOf.get(at) ?? []) found.add(child);
  return found;
}

/** The project's ancestors from the top down, ending with itself. Loop-safe; a missing parent ends the chain. */
export function projectPath<Row extends Node>(projects: readonly Row[], id: string): Row[] {
  const byId = new Map<string, Row>(projects.map(project => [project.id, project]));
  const path: Row[] = [];
  const seen = new Set<string>();
  for (let at = byId.get(id); at !== undefined && !seen.has(at.id); at = at.parent_id === null ? undefined : byId.get(at.parent_id)) {
    seen.add(at.id);
    path.unshift(at);
  }
  return path;
}

export interface FactsClock {
  now: string;
  /** The calendar day (YYYY-MM-DD) an instant falls on for the reader. */
  dayOf: (instant: string) => string;
}

export interface ProjectFacts {
  open: number;
  done: number;
  /** Open tasks whose due day, due time or deadline has passed. */
  overdue: number;
  /** Open tasks with neither a due date nor a deadline. */
  undated: number;
  /** The earliest day, today or later, that an open task is due or has its deadline. */
  next_date: string | null;
  /** When any of the tasks last changed. */
  last_activity: string | null;
}

function datesOf(task: Task, { now, dayOf }: FactsClock): { days: string[]; passed: boolean } {
  const days: string[] = [];
  let passed = false;
  if (task.due_date !== null) {
    // An all-day date is stored as noon UTC, which is already the next day in the easternmost zones.
    const day = task.due_all_day === false ? dayOf(task.due_date) : task.due_date.slice(0, 10);
    days.push(day);
    passed = task.due_all_day === false ? task.due_date <= now : day < dayOf(now);
  }
  if (task.deadline !== null) {
    const point = parseTemporalPointText(task.deadline);
    if (point.ok) days.push(point.value.kind === 'date' ? point.value.date : localParts(Date.parse(point.value.at), point.value.timezone).date);
    const boundary = deadlineBoundary(task);
    passed ||= boundary !== null && boundary <= now;
  }
  return { days, passed };
}

/** What a project shows about itself, computed from the tasks in it. Each task counts by its own dates only. */
export function projectFacts(tasks: readonly Task[], clock: FactsClock): ProjectFacts {
  const today = clock.dayOf(clock.now);
  const facts: ProjectFacts = { open: 0, done: 0, overdue: 0, undated: 0, next_date: null, last_activity: null };
  for (const task of tasks) {
    if (facts.last_activity === null || task.updated_at > facts.last_activity) facts.last_activity = task.updated_at;
    if (task.status !== 'pending') { facts.done++; continue; }
    facts.open++;
    const { days, passed } = datesOf(task, clock);
    if (passed) facts.overdue++;
    if (days.length === 0) facts.undated++;
    for (const day of days) if (day >= today && (facts.next_date === null || day < facts.next_date)) facts.next_date = day;
  }
  return facts;
}
