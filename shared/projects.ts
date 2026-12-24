import { deadlineBoundary } from './readiness';
import type { Project, Task } from './schema';
import { localParts, parseTemporalPointText } from './temporal';

type Node = Pick<Project, 'id' | 'parent_id'>;

/** What orders projects under one parent, tags and saved filters. */
type Sibling = Pick<Project, 'position' | 'created_at'> & { id: string };

/** Siblings in display order: by position, then unpositioned ones oldest first. */
export function compareSiblings(a: Sibling, b: Sibling): number {
  // Two nulls are equal; subtracting infinities would give NaN.
  if (a.position !== b.position) return a.position === null ? 1 : b.position === null ? -1 : a.position - b.position;
  return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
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
  /** Open tasks with neither a due date nor a deadline. A step of an open task doesn't count: it seldom has its own. */
  undated: number;
  /** The earliest day, today or later, that an open task is due or has its deadline. */
  next_date: string | null;
  /** When any of the tasks last changed. */
  last_activity: string | null;
}

/** The calendar day of a task's own deadline: a timed one in its own time zone. Null when unset or unreadable. */
export function deadlineDay(task: Pick<Task, 'deadline'>): string | null {
  const point = task.deadline === null ? null : parseTemporalPointText(task.deadline);
  if (!point?.ok) return null;
  return point.value.kind === 'date' ? point.value.date : localParts(Date.parse(point.value.at), point.value.timezone).date;
}

/** The days a task's own due date and deadline fall on, and whether its due day, due time or deadline has passed. Ancestors' dates don't count. */
export function ownDates(task: Task, { now, dayOf }: FactsClock): { days: string[]; passed: boolean } {
  const days: string[] = [];
  let passed = false;
  if (task.due_date !== null) {
    // An all-day date is stored as noon UTC, which is already the next day in the easternmost zones.
    const day = task.due_all_day === false ? dayOf(task.due_date) : task.due_date.slice(0, 10);
    days.push(day);
    passed = task.due_all_day === false ? task.due_date <= now : day < dayOf(now);
  }
  if (task.deadline !== null) {
    const day = deadlineDay(task);
    if (day !== null) days.push(day);
    const boundary = deadlineBoundary(task);
    passed ||= boundary !== null && boundary <= now;
  }
  return { days, passed };
}

/** What a project shows about itself, computed from the tasks in it. Each task counts by its own dates only. */
export function projectFacts(tasks: readonly Task[], clock: FactsClock): ProjectFacts {
  const today = clock.dayOf(clock.now);
  const open = new Set<string>(tasks.filter(task => task.status === 'pending').map(task => task.id));
  const facts: ProjectFacts = { open: 0, done: 0, overdue: 0, undated: 0, next_date: null, last_activity: null };
  for (const task of tasks) {
    if (facts.last_activity === null || task.updated_at > facts.last_activity) facts.last_activity = task.updated_at;
    if (task.status !== 'pending') { facts.done++; continue; }
    facts.open++;
    const { days, passed } = ownDates(task, clock);
    if (passed) facts.overdue++;
    if (days.length === 0 && !open.has(task.parent_id ?? '')) facts.undated++;
    for (const day of days) if (day >= today && (facts.next_date === null || day < facts.next_date)) facts.next_date = day;
  }
  return facts;
}
