import type { Project, Task, TaskLink } from '../types';
import { localParts, parseTemporalPointText } from '@shared/temporal';
import {
  createReadinessIndex,
  isDeferred as sharedIsDeferred,
  isFocused as sharedIsFocused,
  hasActiveBlocker,
  readinessScore as sharedReadinessScore,
  readinessScoreIndexed,
  type ReadinessIndex,
} from '@shared/readiness';

const PROJECT_COLORS = ['#3A6280', '#4A7C5A', '#8B6BAE', '#9C8472', '#C0622A'];

// Cache Intl.DateTimeFormat per active local timezone (avoids per-render allocation while
// remaining accurate if the system timezone changes or TZ is overridden in tests).
let cachedTz: string | null = null;
let cachedDateFmt: Intl.DateTimeFormat | null = null;
let cachedTimeFmt: Intl.DateTimeFormat | null = null;

function localFormatters(): { date: Intl.DateTimeFormat; time: Intl.DateTimeFormat } {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz !== cachedTz || !cachedDateFmt || !cachedTimeFmt) {
    cachedTz = tz;
    cachedDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    cachedTimeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  }
  return { date: cachedDateFmt, time: cachedTimeFmt };
}

export function isFocused(task: Pick<Task, 'focused_until'>, nowIso = new Date().toISOString()): boolean {
  return sharedIsFocused(task, nowIso);
}

export function isDeferred(task: Pick<Task, 'defer_kind' | 'defer_until'>, nowIso = new Date().toISOString()): boolean {
  return sharedIsDeferred(task, nowIso);
}

export function isSomeday(task: Pick<Task, 'defer_kind'>): boolean {
  return task.defer_kind === 'someday';
}

export function projectTitle(task: Task, projects: Project[]): string {
  if (!task.project_id) return 'No project';
  return projects.find(p => p.id === task.project_id)?.title ?? 'No project';
}

export function projectColor(projectId: string | null | undefined): string {
  if (!projectId) return '#9C8472';
  let hash = 0;
  for (let i = 0; i < projectId.length; i += 1) {
    hash = (hash * 31 + projectId.charCodeAt(i)) >>> 0;
  }
  return PROJECT_COLORS[hash % PROJECT_COLORS.length] ?? '#9C8472';
}

// due_date is a UTC instant (Decision 4). Displaying it as a plain date means
// reading its date part back in the viewer's local zone so a noon-UTC all-day
// value renders on the calendar day it was meant to represent.
export function localDateOf(iso: string): string {
  return localFormatters().date.format(new Date(iso));
}

export function localTimeOf(iso: string): string {
  return localFormatters().time.format(new Date(iso));
}

export function dueDateLabel(task: Pick<Task, 'due_date' | 'due_all_day'>): string {
  if (!task.due_date) return '';
  const date = localDateOf(task.due_date);
  return task.due_all_day === false ? `${date} at ${localTimeOf(task.due_date)}` : date;
}

// A date-role point (deadline / available_from) is shown in the zone it was entered in.
export function datePointLabel(text: string): string {
  const point = parseTemporalPointText(text);
  if (!point.ok) return '';
  if (point.value.kind === 'date') return point.value.date;
  const { date, time } = localParts(Date.parse(point.value.at), point.value.timezone);
  return `${date} at ${time}`;
}

export function formatDue(task: Pick<Task, 'due_date' | 'due_all_day'>, nowIso: string): string {
  if (!task.due_date) return '';
  const dueToday = localDateOf(task.due_date) === localDateOf(nowIso);
  const overdue = task.due_date < nowIso;
  const allDay = task.due_all_day ?? true;
  if (dueToday && (allDay || !overdue)) {
    return allDay ? 'Due today' : `Due today at ${localTimeOf(task.due_date)}`;
  }
  if (overdue) return `Overdue ${dueDateLabel(task)}`;
  return `Due ${dueDateLabel(task)}`;
}

export function readinessScore(task: Task, links: TaskLink[] = [], tasks: Task[] = [], nowIso = new Date().toISOString()): number {
  return sharedReadinessScore(task, nowIso, links, tasks);
}

export function isBlocked(task: Task, links: TaskLink[] | ReadinessIndex, tasks: Task[] = []): boolean {
  if ('byId' in links) return hasActiveBlocker(task, links);
  if (tasks.length === 0) return links.some(l => l.link_type === 'blocks' && l.to_task_id === task.id);
  return hasActiveBlocker(task, links, tasks);
}

export function taskSort(a: Task, b: Task, links: TaskLink[], tasks: Task[] = [], nowIso = new Date().toISOString()): number {
  const index = createReadinessIndex(tasks, links);
  return readinessScoreIndexed(b, nowIso, index) - readinessScoreIndexed(a, nowIso, index)
    || (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99')
    || a.title.localeCompare(b.title);
}

/** Schwartzian sort using precomputed readiness scores from a single ReadinessIndex. */
export function sortTasksIndexed(
  list: readonly Task[],
  index: ReadinessIndex,
  nowIso: string,
  primaryCompare?: (a: Task, b: Task) => number,
): Task[] {
  const scores = new Map<string, number>();
  for (const t of list) scores.set(t.id, readinessScoreIndexed(t, nowIso, index));
  return [...list].sort((a, b) =>
    (primaryCompare ? primaryCompare(a, b) : 0)
    || (scores.get(b.id)! - scores.get(a.id)!)
    || (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99')
    || a.title.localeCompare(b.title));
}

export function firstNoteEntry(notes: string | null): string {
  if (!notes) return '';
  return notes.split(/\n{2,}/)[0]?.trim() ?? '';
}
