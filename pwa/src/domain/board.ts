import { parseDueDateTime, type ProjectId } from '@shared/parse';
import { subtreeIds } from '@shared/hierarchy';
import { archivedBy, createReadinessIndex, hasDoneAncestor, isAvailable, type ReadinessIndex } from '@shared/readiness';
import { runTaskQuery, type TaskQuery } from '@shared/taskQuery';
import type { CalendarEvent } from '@shared/calendar';
import type { Project, Tag, Task, TaskLink } from '../types';
import {
  datePointDay,
  isBlocked,
  isDeferred,
  isFocused,
  isSomeday,
  localDateOf,
  localTimeOf,
  sortTasksIndexed,
} from '../utils/design';
import { stepsOf } from '../utils/steps';
import { eventsOn } from './calendar';
import { isNarrowed, withProject } from './filters';
import { flattenTree, projectTree, type ProjectNode } from './projects';
import type { TaskUpdatePatch } from './taskMutations';
import type { ComingOccurrence, ReminderMark } from './timeline';

/**
 * The shared model behind the three task layouts (outline, columns, timeline). Each layout is a
 * different arrangement of the same `BoardItem`s, so bucketing, ordering and date moves live here,
 * pure and testable, and the components only draw.
 */

/** Where an open task sits in time. Order is the order layouts list them in. */
export const BUCKETS = ['overdue', 'today', 'week', 'later', 'undated', 'deferred', 'someday'] as const;
export type Bucket = (typeof BUCKETS)[number];

/** Days after today still counted as "this week". */
export const WEEK_DAYS = 6;

export interface BoardItem {
  task: Task;
  /** The task's direct steps, in order. Empty for a single-step task. */
  steps: Task[];
  /** Set when this is a step listed in its own right because it has its own date or is in focus. */
  parent?: Task;
  bucket: Bucket;
  /** The day it belongs on (`dayOf`), worked out once because time zone lookups are slow. */
  day: DayKey | null;
  focused: boolean;
  blocked: boolean;
}

export interface BoardFilter {
  /** What to list. Its projects are ignored while `projectId` is set. */
  query: TaskQuery;
  /** Narrows to this project and its subprojects. */
  projectId: string | null;
  projects: readonly Project[];
  tags: readonly Tag[];
}

/** A local calendar day as `YYYY-MM-DD`. */
export type DayKey = string;

export function todayKey(nowIso: string): DayKey {
  return localDateOf(nowIso);
}

/** The day `offset` days from `day`, by the calendar (not by 24-hour steps, so DST can't skip a day). */
export function shiftDay(day: DayKey, offset: number): DayKey {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
  const shifted = new Date(y, m - 1, d + offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`;
}

/** The day a task belongs on: its due day, or its hard deadline's when it has no due date. */
export function dayOf(task: Pick<Task, 'due_date' | 'deadline'>): DayKey | null {
  if (task.due_date) return localDateOf(task.due_date);
  return task.deadline ? datePointDay(task.deadline) : null;
}

function bucketOf(task: Task, day: DayKey | null, today: DayKey, index: ReadinessIndex, nowIso: string): Bucket {
  if (isSomeday(task)) return 'someday';
  // An open step of a finished task can't be worked on until that task is reopened.
  if (isDeferred(task, nowIso) || !isAvailable(task, nowIso, index) || hasDoneAncestor(task, index)) return 'deferred';
  if (day === null) return 'undated';
  if (day < today) return 'overdue';
  if (day === today) return 'today';
  return day <= shiftDay(today, WEEK_DAYS) ? 'week' : 'later';
}

const FAR = '9999-99-99';

/** Looking for something, rather than at everything or one project: matching steps are then listed by themselves. */
export const isSearching = (filter: BoardFilter): boolean => isNarrowed(filter.query);

const clockAt = (nowIso: string) => ({ now: nowIso, dayOf: localDateOf });

/** The filter's query with some fields changed, run over these tasks. */
function find(tasks: readonly Task[], links: readonly TaskLink[], nowIso: string, { query, projectId, projects, tags }: BoardFilter, part: Partial<TaskQuery>): Task[] {
  return runTaskQuery({ ...withProject(query, projectId), ...part }, { tasks, links, projects, tags }, clockAt(nowIso)).tasks;
}

/** The ids of the tasks the filter keeps, finished or not unless it says so itself, and also those an archived project hides. */
export function keptIds(tasks: readonly Task[], links: readonly TaskLink[], nowIso: string, filter: BoardFilter): ReadonlySet<string> {
  const opened = { ...filter, projects: filter.projects.map((project): Project => ({ ...project, status: 'active' })) };
  // The cheapest order, as it is not used.
  const run = (part: Partial<TaskQuery>) => find(tasks, links, nowIso, opened, { sort: 'updated', ...part });
  return new Set([...run({}), ...(filter.query.show ? [] : run({ show: ['done'] }))].map(task => task.id));
}

/** Leaves out what an archived project hides, unless that project is the one being looked at. */
function shown({ projectId, projects }: Pick<BoardFilter, 'projectId' | 'projects'>): (task: Pick<Task, 'project_id'>) => boolean {
  const archived = archivedBy(projects);
  if (projectId && archived.has(projectId)) return () => true;
  return task => task.project_id === null || !archived.has(task.project_id);
}

/**
 * Open tasks, bucketed and in reading order. Steps appear under their parent. One is listed as well
 * when it has its own date, deferral or focus, or it would be missing from where that puts it; when
 * its parent is finished, so nothing else shows it; and when a search or filter matches it.
 */
export function buildBoard(tasks: readonly Task[], links: readonly TaskLink[], nowIso: string, filter: BoardFilter): BoardItem[] {
  const index = createReadinessIndex(tasks, links);
  const searching = isSearching(filter);
  const today = todayKey(nowIso);
  const days = new Map(tasks.map(t => [t.id, dayOf(t)]));
  const day = (t: Task) => days.get(t.id) ?? null;
  const byDay = (a: Task, b: Task) =>
    (day(a) ?? FAR).localeCompare(day(b) ?? FAR) || (a.due_date ?? FAR).localeCompare(b.due_date ?? FAR);
  const standsAlone = (t: Task) => searching || day(t) !== null || isFocused(t, nowIso) || isDeferred(t, nowIso) || isSomeday(t) || hasDoneAncestor(t, index);
  const { sort } = filter.query;
  const open = find(tasks, links, nowIso, filter, { sort: sort ?? 'created' }).filter(t => t.status === 'pending' && (!t.parent_id || standsAlone(t)));
  return (sort ? open : sortTasksIndexed(open, index, nowIso, byDay)).map(task => {
    const parent = task.parent_id ? index.byId.get(task.parent_id) : undefined;
    return {
      task,
      steps: stepsOf(task, tasks),
      ...(parent ? { parent } : {}),
      bucket: bucketOf(task, day(task), today, index, nowIso),
      day: day(task),
      focused: isFocused(task, nowIso),
      blocked: isBlocked(task, index),
    };
  });
}

// ---------- grouping by project ----------

export interface ProjectSection {
  /** Null for tasks in no project. */
  projectId: ProjectId | null;
  title: string;
  items: BoardItem[];
}

export interface ProjectColumn extends Omit<ProjectSection, 'items'> {
  /** The project's own tasks, then one section for each project under it. */
  sections: ProjectSection[];
}

export const NO_PROJECT = 'No project';

/**
 * The items without steps that are drawn under one of the others. By date, a dated step is listed on its own as well;
 * by project it stays with its parent, unless that is finished or not among the items.
 */
function withoutNestedSteps(items: readonly BoardItem[], tasks: readonly Task[]): BoardItem[] {
  const listed = new Set<string>(items.map(item => item.task.id));
  const byId = new Map<string, Task>(tasks.map(t => [t.id, t]));
  return items.filter(({ task }) => {
    const seen = new Set<string>([task.id]);
    // Steps are not drawn under a finished one, so the climb ends there.
    for (let at = byId.get(task.parent_id ?? ''); at?.status === 'pending' && !seen.has(at.id); at = byId.get(at.parent_id ?? '')) {
      if (listed.has(at.id)) return false;
      seen.add(at.id);
    }
    return true;
  });
}

const isPutOff = (item: BoardItem) => item.bucket === 'deferred' || item.bucket === 'someday';

/**
 * The items as one column for each project directly under the chosen one (or at the top level), with a section for each
 * project below that. The chosen project's own tasks come first and tasks in no project last. Each item appears exactly
 * once, deferred ones at the end of their section; a step stays under its parent, except in a search. Empty projects are
 * included, so that a task can be dropped there.
 */
export function projectColumns(items: readonly BoardItem[], tasks: readonly Task[], filter: BoardFilter): ProjectColumn[] {
  const { projectId, projects } = filter;
  const inside = projectId ? subtreeIds(projects, projectId) : null;
  const shows = shown({ projectId, projects });
  // A filter can name an archived project, which then has items although it is hidden.
  const used = new Set<string | null>(items.map(item => item.task.project_id));
  const roots = projectTree(projects.filter(p => (!inside || inside.has(p.id)) && (used.has(p.id) || shows({ project_id: p.id }))));
  const drawn = new Set<string>(flattenTree(roots).map(node => node.project.id));
  const byProject = new Map<string | null, BoardItem[]>();
  for (const item of isSearching(filter) ? items : withoutNestedSteps(items, tasks)) {
    const id = item.task.project_id !== null && drawn.has(item.task.project_id) ? item.task.project_id : null;
    byProject.set(id, [...(byProject.get(id) ?? []), item]);
  }
  const itemsIn = (id: string | null) => (byProject.get(id) ?? []).sort((a, b) => Number(isPutOff(a)) - Number(isPutOff(b)));
  const section = ({ project }: ProjectNode, title: string): ProjectSection => ({ projectId: project.id, title, items: itemsIn(project.id) });
  const below = (nodes: readonly ProjectNode[], path: string): ProjectSection[] =>
    nodes.flatMap(node => [section(node, path + node.project.title), ...below(node.children, `${path}${node.project.title} / `)]);
  const column = (node: ProjectNode, nested: readonly ProjectNode[]): ProjectColumn =>
    ({ projectId: node.project.id, title: node.project.title, sections: [section(node, node.project.title), ...below(nested, '')] });

  const chosen = projectId ? roots.find(node => node.project.id === projectId) : undefined;
  const columns = chosen ? [column(chosen, []), ...chosen.children.map(node => column(node, node.children))] : roots.map(node => column(node, node.children));
  const loose = itemsIn(null);
  // Inside a project there are none, short of a broken tree; then they still have to show.
  if (!chosen || loose.length > 0) columns.push({ projectId: null, title: NO_PROJECT, sections: [{ projectId: null, title: NO_PROJECT, items: loose }] });
  return columns;
}

/** The same as one list of sections, without the empty ones, each titled with its path. */
export function projectSections(items: readonly BoardItem[], tasks: readonly Task[], filter: BoardFilter): ProjectSection[] {
  return projectColumns(items, tasks, filter)
    .flatMap(column => column.sections.map((section, i) => (i === 0 ? section : { ...section, title: `${column.title} / ${section.title}` })))
    .filter(section => section.items.length > 0);
}

const DONE_LIMIT = 200;

/**
 * Finished tasks, most recently finished first unless the filter is sorted; steps only when searching. When the filter
 * says what to show, they are part of what it finds, or none. Layouts list them flat, so their bucket is never read.
 */
export function buildDone(tasks: readonly Task[], links: readonly TaskLink[], nowIso: string, filter: BoardFilter): BoardItem[] {
  const { show, sort } = filter.query;
  if (show && !show.includes('done')) return [];
  const searching = isSearching(filter);
  return find(tasks, links, nowIso, filter, { show: ['done'], sort: sort ?? 'updated' })
    .filter(t => !t.parent_id || searching)
    .slice(0, DONE_LIMIT)
    .map(task => ({ task, steps: stepsOf(task, tasks), bucket: 'undated', day: null, focused: false, blocked: false }));
}

export function stepProgress(steps: readonly Task[]): { done: number; total: number } {
  return { done: steps.filter(s => s.status === 'done').length, total: steps.length };
}

// ---------- due chips ----------

export interface DueChip {
  text: string;
  /** Past its day, or already past its time today. */
  late: boolean;
}

// Calendar days are formatted as UTC midnights, so these cached formatters stay right if the system zone changes.
const DAY_FORMATS = {
  weekday: new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }),
  weekdayDate: new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }),
  monthDate: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
};
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

const dayMs = (day: DayKey) => Date.parse(`${day}T00:00:00Z`);

export function formatDay(day: DayKey, style: keyof typeof DAY_FORMATS): string {
  return DAY_FORMATS[style].format(dayMs(day));
}

/** A minute of the day (0 to 1440) as a clock time. */
export function formatMinute(minute: number): string {
  return CLOCK.format(minute * 60_000);
}

/** A day that isn't past as "Today", "Tomorrow", "Thu" or "Dec 30". */
export function dayName(day: DayKey, today: DayKey): string {
  if (day === today) return 'Today';
  if (day === shiftDay(today, 1)) return 'Tomorrow';
  return formatDay(day, day <= shiftDay(today, WEEK_DAYS) ? 'weekday' : 'monthDate');
}

/** "Today 14:00", "Tomorrow", "Thu", "Dec 30", or "3d late". Null when the task has no due date. */
export function dueChip(task: Pick<Task, 'due_date' | 'due_all_day'>, nowIso: string): DueChip | null {
  if (!task.due_date) return null;
  const day = localDateOf(task.due_date);
  const today = todayKey(nowIso);
  const timed = task.due_all_day === false;
  const clock = timed ? ` ${localTimeOf(task.due_date)}` : '';
  if (day < today) {
    const days = Math.round((dayMs(today) - dayMs(day)) / 86_400_000);
    return { text: `${days}d late`, late: true };
  }
  return { text: `${dayName(day, today)}${clock}`, late: day === today && timed && task.due_date < nowIso };
}

// ---------- moving a task to another day ----------

/**
 * The patch that moves a task to `day`, keeping its time of day when it has one; `null` clears the date.
 * Putting a deferred or someday task somewhere is a decision to bring it back, so it also ends the deferral.
 */
export function dueMove(task: Pick<Task, 'due_date' | 'due_all_day' | 'defer_kind'>, day: DayKey | null): TaskUpdatePatch | null {
  const undefer: TaskUpdatePatch = task.defer_kind === 'none' ? {} : { defer_kind: 'none', defer_until: null };
  if (day === null) return { due_date: null, due_all_day: null, ...undefer };
  const timed = task.due_date !== null && task.due_all_day === false;
  let target: string = day;
  if (timed) {
    const at = new Date(task.due_date!);
    const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
    at.setFullYear(y, m - 1, d);
    target = at.toISOString();
  }
  const parsed = parseDueDateTime(target);
  return parsed.ok ? { due_date: parsed.value, due_all_day: !timed, ...undefer } : null;
}

/** Why moving a task's due date to `day` could not put it there, as a message for the user. Null when it can. */
export function moveRefusal(task: Task, day: DayKey | null, tasks: readonly Task[], nowIso: string): string | null {
  if (!isAvailable(task, nowIso, tasks)) return `"${task.title}" hasn't opened yet, so it stays deferred.`;
  if (hasDoneAncestor(task, tasks)) return `"${task.title}" is a step of a finished task. Reopen that task first.`;
  if (day === null && !task.due_date && task.deadline) return `"${task.title}" is here because of its deadline.`;
  return null;
}

// ---------- timeline ----------

export const DEFAULT_EVENT_MINUTES = 30;
const DAY_MINUTES = 24 * 60;

/** What the timeline can hold: a task, a reminder about one, a routine's coming occurrence, or a Google Calendar event. */
export type TimelineEntry =
  | { kind: 'task'; item: BoardItem }
  | { kind: 'reminder'; mark: ReminderMark }
  | { kind: 'occurrence'; occurrence: ComingOccurrence }
  | { kind: 'calendar'; event: CalendarEvent };

interface Span {
  startMin: number;
  endMin: number;
}

export type TimelineEvent = TimelineEntry & Span & {
  /** Side-by-side column among events that overlap, and how many columns that cluster has. */
  lane: number;
  lanes: number;
};

export interface DayPlan {
  day: DayKey;
  /** Everything with a time of day, laid out on the timeline. */
  timeline: TimelineEvent[];
  /** Tasks due that day with no time. Today's list also carries everything overdue. */
  anytime: BoardItem[];
  /** Routines that will make an all-day task that day. */
  coming: ComingOccurrence[];
  /** Calendar events that take up the whole day. */
  allDay: CalendarEvent[];
  /** Tasks with no date at all. */
  undated: BoardItem[];
}

export function minuteOfDay(iso: string): number {
  const at = new Date(iso);
  return at.getHours() * 60 + at.getMinutes();
}

/** Assign overlapping events to side-by-side lanes. `events` must be sorted by start. */
function assignLanes(events: (TimelineEntry & Span)[]): TimelineEvent[] {
  const placed: TimelineEvent[] = [];
  let cluster: TimelineEvent[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = 0;
  const closeCluster = () => {
    const lanes = Math.max(1, ...cluster.map(e => e.lane + 1));
    for (const e of cluster) e.lanes = lanes;
    cluster = [];
    laneEnds = [];
  };
  for (const base of events) {
    if (cluster.length > 0 && base.startMin >= clusterEnd) closeCluster();
    let lane = laneEnds.findIndex(end => end <= base.startMin);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = base.endMin;
    const event: TimelineEvent = { ...base, lane, lanes: 1 };
    cluster.push(event);
    placed.push(event);
    clusterEnd = Math.max(clusterEnd, base.endMin);
  }
  closeCluster();
  return placed;
}

/** What a day shows besides tasks. */
export interface TimelineExtras {
  reminders: readonly ReminderMark[];
  occurrences: readonly ComingOccurrence[];
  events?: readonly CalendarEvent[];
}
const NO_EXTRAS: TimelineExtras = { reminders: [], occurrences: [] };

/** A shorter estimate still takes the default length, or its box would be too small to read. */
const spanFrom = (startMin: number, minutes: number | null = null): Span =>
  ({ startMin, endMin: Math.min(DAY_MINUTES, startMin + Math.max(DEFAULT_EVENT_MINUTES, minutes ?? 0)) });

/**
 * One day of the agenda. Deferred and someday tasks stay out: they aren't on the calendar yet. Their
 * reminders still show, because they still ring.
 */
export function planDay(items: readonly BoardItem[], day: DayKey, nowIso: string, extras: TimelineExtras = NO_EXTRAS): DayPlan {
  const isToday = day === todayKey(nowIso);
  const onDay: BoardItem[] = [];
  const anytime: BoardItem[] = [];
  for (const item of items) {
    const { task, bucket } = item;
    if (bucket === 'deferred' || bucket === 'someday' || bucket === 'undated') continue;
    if (item.day === day && task.due_date && task.due_all_day === false) onDay.push(item);
    else if (item.day === day || (isToday && bucket === 'overdue')) anytime.push(item);
  }
  const coming = extras.occurrences.filter(o => o.day === day);
  const calendar = eventsOn(extras.events ?? [], day);
  const events: (TimelineEntry & Span)[] = [
    ...calendar.timed.map(({ event, startMin, endMin }) => ({ kind: 'calendar' as const, event, ...spanFrom(startMin, endMin - startMin) })),
    ...onDay.map(item => ({ kind: 'task' as const, item, ...spanFrom(minuteOfDay(item.task.due_date!), item.task.estimate_minutes) })),
    ...coming.filter(o => !o.allDay).map(occurrence => ({ kind: 'occurrence' as const, occurrence, ...spanFrom(minuteOfDay(occurrence.at)) })),
    ...extras.reminders.filter(mark => localDateOf(mark.at) === day).map(mark => ({ kind: 'reminder' as const, mark, ...spanFrom(minuteOfDay(mark.at)) })),
  ];
  events.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  return {
    day,
    timeline: assignLanes(events),
    anytime,
    coming: coming.filter(o => o.allDay),
    allDay: calendar.allDay,
    undated: items.filter(item => item.bucket === 'undated'),
  };
}

/** The visible hours: at least 07:00 to 22:00, widened to fit any event outside it. */
export function hourRange(events: readonly TimelineEvent[]): { from: number; to: number } {
  let from = 7;
  let to = 22;
  for (const e of events) {
    from = Math.min(from, Math.floor(e.startMin / 60));
    to = Math.max(to, Math.ceil(e.endMin / 60));
  }
  return { from, to };
}

/** The seven days the agenda picks from, with how many tasks fall on each, counting those routines will make. */
export function agendaDays(items: readonly BoardItem[], nowIso: string, occurrences: readonly ComingOccurrence[] = []): { day: DayKey; count: number }[] {
  const today = todayKey(nowIso);
  return Array.from({ length: WEEK_DAYS + 1 }, (_, offset) => {
    const day = shiftDay(today, offset);
    const plan = planDay(items, day, nowIso, { reminders: [], occurrences });
    return { day, count: plan.timeline.length + plan.anytime.length + plan.coming.length };
  });
}
