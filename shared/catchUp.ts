/**
 * What an assistant needs before it can say anything useful: what changed since it last looked, where
 * each project stands, and what the graph shows about tasks that are stuck. Pure and small on purpose:
 * it returns titles, IDs and counts, never whole rows, so a check that finds nothing costs almost nothing.
 *
 * Signals are facts, not advice. What to do about one is up to the caller.
 */
import { archivedBy, createReadinessIndex, effectiveDates, isDeferred, isFocused, readinessIndexed, readinessScoreIndexed, type ReadinessIndex } from './readiness';
import { compareSiblings, projectPath, type FactsClock } from './projects';
import type { Project, Task, TaskLink } from './types';
import type { ChangesResult } from './wire/commands';

type ChangeDiff = ChangesResult['changes'][number];

/** One recorded command, as `get_history` returns it (newest first or not). */
export interface CommandRecord {
  at: string;
  actor: 'user' | 'llm' | 'import' | 'system';
  reason: string | null;
  changes: readonly ChangeDiff[];
}

export type SignalKind =
  | 'put_off_past_deadline'
  | 'overdue'
  | 'deadline_soon'
  | 'steps_all_done'
  | 'blocked_by_put_off'
  | 'focused_repeatedly'
  | 'put_off_repeatedly'
  | 'returns_together'
  | 'plan_without_steps'
  | 'untouched';

export interface Signal {
  signal: SignalKind;
  /** The tasks it is about. */
  tasks: { id: string; title: string }[];
  /** The day that matters: the deadline, the due day or the day of return. */
  date?: string;
  /** How many times, or how many days, depending on the signal. */
  times?: number;
  days?: number;
}

export interface CatchUpChange {
  entity: 'task' | 'project' | 'duty';
  id: string;
  title: string;
  /** Who did it. `routine` is a task a routine created. */
  by: CommandRecord['actor'] | 'routine';
  at: string;
  /** In order, e.g. ["added", "put off until 2026-01-05"]. */
  did: string[];
  reason?: string;
}

export interface ProjectState {
  id: string;
  path: string;
  open: number;
  ready: number;
  waiting: number;
  put_off: number;
  last_activity: string | null;
}

/** Only what is set, so an unjudged task stays one short line. */
export interface ReadyTask {
  id: string;
  title: string;
  date?: string;
  priority?: Task['priority'];
  estimate_minutes?: number;
}

export interface CatchUp {
  since: string;
  /** Send this back as `since` next time. */
  cursor: string;
  /** True when nothing changed since then. The rest is still filled in. */
  quiet: boolean;
  changes: CatchUpChange[];
  /** Present when older changes since then were left out. */
  changes_omitted?: number;
  counts: { open: number; ready: number; waiting: number; put_off: number; focused: number };
  focused: { id: string; title: string }[];
  /** The ready tasks that score highest on readiness, at most `MAX_READY`; `counts.ready` has the full number. */
  ready: ReadyTask[];
  /** Projects with open tasks, and `null` for tasks outside any project. */
  projects: (ProjectState | (Omit<ProjectState, 'id' | 'path'> & { id: null; path: null }))[];
  signals: Signal[];
  signals_omitted?: number;
}

export interface CatchUpInput {
  tasks: readonly Task[];
  links: readonly TaskLink[];
  projects: readonly Project[];
  /** Every command to consider: those since `since` become changes, and all of them feed the repeat counts. */
  history: readonly CommandRecord[];
  since: string;
  /** Only this project's tasks (and its subprojects'), when given. */
  covers?: ReadonlySet<string>;
}

export const MAX_CHANGES = 40;
export const MAX_SIGNALS = 12;
export const MAX_READY = 10;
const REPEATS = 3;
const REPEAT_WINDOW_DAYS = 30;
const DEADLINE_SOON_DAYS = 7;
const UNTOUCHED_DAYS = 21;
const RETURNING_TOGETHER = 4;

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS);
const name = (task: Task) => ({ id: task.id as string, title: task.title });

/** The day an all-day or timed due date means to the reader. An all-day date is stored at noon UTC and is that calendar day everywhere. */
const dueDay = (task: Task, clock: FactsClock) =>
  task.due_date === null ? null : task.due_all_day ? task.due_date.slice(0, 10) : clock.dayOf(task.due_date);

/** What a change to a task did, in words a reader can use without the rows. */
function describeTask(before: Task | null, after: Task, clock: FactsClock): string[] {
  if (before === null) return ['added'];
  const did: string[] = [];
  if (before.status !== after.status) did.push(after.status === 'done' ? 'completed' : 'reopened');
  if (before.title !== after.title) did.push('renamed');
  if (before.defer_kind !== after.defer_kind || before.defer_until !== after.defer_until) {
    if (after.defer_kind === 'someday') did.push('put off to someday');
    else if (after.defer_kind === 'until') did.push(`put off until ${after.defer_until === null ? 'later' : clock.dayOf(after.defer_until)}`);
    else if (after.status === 'pending') did.push('brought back');
  }
  if (before.focused_until !== after.focused_until && after.focused_until !== null) did.push('focused');
  if (before.due_date !== after.due_date) did.push(after.due_date === null ? 'due date cleared' : `due ${dueDay(after, clock)}`);
  if (before.deadline !== after.deadline) did.push(after.deadline === null ? 'deadline cleared' : 'deadline set');
  if (before.priority !== after.priority) did.push(`priority ${after.priority}`);
  if (before.estimate_minutes !== after.estimate_minutes) did.push(after.estimate_minutes === null ? 'estimate cleared' : `estimate ${after.estimate_minutes} min`);
  if (before.project_id !== after.project_id) did.push('moved to another project');
  if (before.parent_id !== after.parent_id) did.push(after.parent_id === null ? 'made top level' : 'made a step');
  return did.length > 0 ? did : ['edited'];
}

function describe(diff: ChangeDiff, clock: FactsClock): Pick<CatchUpChange, 'entity' | 'id' | 'title' | 'did'> | null {
  if (diff.entity !== 'task' && diff.entity !== 'project' && diff.entity !== 'duty') return null;
  const { entity, id } = diff;
  if (!('row' in diff.after)) return { entity, id, title: diff.before?.row.title ?? id, did: ['deleted'] };
  const { title } = diff.after.row;
  if (diff.entity === 'task') return { entity, id, title, did: describeTask(diff.before?.row ?? null, (diff.after as { row: Task }).row, clock) };
  if (diff.before === null) return { entity, id, title, did: ['added'] };
  const [was, is] = [diff.before.row.status, diff.after.row.status];
  return { entity, id, title, did: [was === is ? 'edited' : is === 'active' ? 'reopened' : is] };
}

/** Changes after `since`, newest first, with everything one actor did to one thing on a line of its own. */
function changesSince(input: CatchUpInput, clock: FactsClock, inScope: (diff: ChangeDiff) => boolean): CatchUpChange[] {
  const merged = new Map<string, CatchUpChange>();
  const recent = input.history.filter(record => record.at > input.since).sort((a, b) => a.at.localeCompare(b.at));
  for (const record of recent) for (const diff of record.changes) {
    if (!inScope(diff)) continue;
    const change = describe(diff, clock);
    if (change === null) continue;
    const key = `${record.actor}:${change.entity}:${change.id}`;
    const earlier = merged.get(key);
    // Later news about the same thing replaces an equal kind of news: only the last "put off until" counts.
    const kindOf = (did: string) => did.replace(/ (until|to) .*| \d.*/, '');
    const kept = earlier?.did.filter(did => !change.did.some(next => kindOf(next) === kindOf(did))) ?? [];
    const reason = record.reason ?? earlier?.reason;
    merged.set(key, { ...change, by: record.actor, at: record.at, did: [...kept, ...change.did], ...(reason ? { reason } : {}) });
  }
  // A routine's tasks are made by the calendar, not by a command, so no record mentions them.
  for (const task of input.tasks) {
    if (task.duty_id === null || task.created_at <= input.since) continue;
    if (input.covers !== undefined && (task.project_id === null || !input.covers.has(task.project_id))) continue;
    merged.set(`routine:${task.id}`, { entity: 'task', id: task.id, title: task.title, by: 'routine', at: task.created_at, did: ['added'] });
  }
  return [...merged.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

type Place = 'ready' | 'waiting' | 'put_off';

/** Put off itself, or a step of something put off. */
function putOff(task: Task, index: ReadinessIndex, now: string): boolean {
  const seen = new Set<string>();
  for (let at: Task | undefined = task; at !== undefined && !seen.has(at.id); at = at.parent_id === null ? undefined : index.byId.get(at.parent_id)) {
    if (isDeferred(at, now)) return true;
    seen.add(at.id);
  }
  return false;
}

/** Put off, or put off further. Bringing a task back sooner is the opposite. */
const movedLater = (before: Task, after: Task) =>
  after.defer_kind === 'someday' ? before.defer_kind !== 'someday'
    : after.defer_kind === 'until' && before.defer_kind !== 'someday' && (before.defer_kind === 'none' || (after.defer_until ?? '') > (before.defer_until ?? ''));

function findSignals(open: readonly Task[], input: CatchUpInput, index: ReadinessIndex, places: ReadonlyMap<string, Place>, clock: FactsClock): Signal[] {
  const { now } = clock;
  const today = clock.dayOf(now);
  const found: Signal[] = [];
  const openIds = new Set<string>(open.map(task => task.id));

  // How often each task was put off or picked, from the commands themselves: a row only holds the last one.
  const from = new Date(Date.parse(now) - REPEAT_WINDOW_DAYS * DAY_MS).toISOString();
  const offs = new Map<string, number>();
  const picks = new Map<string, number>();
  for (const record of input.history) for (const diff of record.at >= from ? record.changes : []) {
    if (diff.entity !== 'task' || !openIds.has(diff.id) || diff.before === null || !('row' in diff.after)) continue;
    const [before, after] = [diff.before.row, diff.after.row];
    if (movedLater(before, after)) offs.set(diff.id, (offs.get(diff.id) ?? 0) + 1);
    if (after.focused_until !== null && after.focused_until !== before.focused_until) picks.set(diff.id, (picks.get(diff.id) ?? 0) + 1);
  }

  const parents = new Set(input.tasks.map(task => task.parent_id));
  const returning = new Map<string, Task[]>();
  for (const task of open) {
    const place = places.get(task.id)!;
    const { deadline } = effectiveDates(task, index);
    const ownDeadline = deadline !== null && deadline.sourceId === task.id ? deadline.at : null;
    if (ownDeadline !== null) {
      const date = clock.dayOf(new Date(Date.parse(ownDeadline) - 1).toISOString());
      if (ownDeadline <= now) found.push({ signal: 'overdue', tasks: [name(task)], date });
      else if (task.defer_kind === 'someday' || (task.defer_kind === 'until' && task.defer_until !== null && task.defer_until >= ownDeadline)) found.push({ signal: 'put_off_past_deadline', tasks: [name(task)], date });
      else if (Date.parse(ownDeadline) - Date.parse(now) <= DEADLINE_SOON_DAYS * DAY_MS) found.push({ signal: 'deadline_soon', tasks: [name(task)], date });
    }
    const due = dueDay(task, clock);
    // Putting a task off is an answer to its due date, so a passed one is news only while the task is in view.
    if (due !== null && due < today && place !== 'put_off' && (ownDeadline === null || ownDeadline > now)) found.push({ signal: 'overdue', tasks: [name(task)], date: due });

    if (parents.has(task.id) && (index.openSubtasks.get(task.id) ?? 0) === 0) found.push({ signal: 'steps_all_done', tasks: [name(task)] });
    if (place === 'waiting') {
      const blockers = (index.blocksTo.get(task.id) ?? []).map(id => index.byId.get(id)).filter((blocker): blocker is Task => blocker?.status === 'pending');
      const stuck = blockers.find(blocker => putOff(blocker, index, now));
      if (stuck) found.push({ signal: 'blocked_by_put_off', tasks: [name(task), name(stuck)] });
    }
    const [off, picked] = [offs.get(task.id) ?? 0, picks.get(task.id) ?? 0];
    if (picked >= REPEATS) found.push({ signal: 'focused_repeatedly', tasks: [name(task)], times: picked });
    else if (off >= REPEATS) found.push({ signal: 'put_off_repeatedly', tasks: [name(task)], times: off });

    // A step waits with its parent, so only what comes back on its own counts.
    if (task.defer_kind === 'until' && task.defer_until !== null && task.defer_until > now && (task.parent_id === null || !putOff(index.byId.get(task.parent_id) ?? { ...task, defer_kind: 'none', parent_id: null }, index, now))) {
      const day = clock.dayOf(task.defer_until);
      returning.set(day, [...(returning.get(day) ?? []), task]);
    }
    if (place === 'ready') {
      if (task.task_type === 'plan' && !parents.has(task.id)) found.push({ signal: 'plan_without_steps', tasks: [name(task)] });
      const days = daysBetween(task.updated_at, now);
      if (days >= UNTOUCHED_DAYS && picked < REPEATS) found.push({ signal: 'untouched', tasks: [name(task)], days });
    }
  }
  for (const [date, tasks] of returning) if (tasks.length >= RETURNING_TOGETHER) found.push({ signal: 'returns_together', tasks: tasks.map(name), date });
  return found.sort((a, b) => SIGNAL_ORDER.indexOf(a.signal) - SIGNAL_ORDER.indexOf(b.signal)
    || (a.date ?? '').localeCompare(b.date ?? '') || (b.times ?? b.days ?? 0) - (a.times ?? a.days ?? 0) || a.tasks[0]!.id.localeCompare(b.tasks[0]!.id));
}

const SIGNAL_ORDER: readonly SignalKind[] = ['put_off_past_deadline', 'overdue', 'deadline_soon', 'steps_all_done', 'blocked_by_put_off',
  'focused_repeatedly', 'put_off_repeatedly', 'returns_together', 'plan_without_steps', 'untouched'];

export function catchUp(input: CatchUpInput, clock: FactsClock): CatchUp {
  const { now } = clock;
  const { covers } = input;
  const index = createReadinessIndex(input.tasks, input.links, input.projects);
  const hidden = archivedBy(input.projects);
  const inside = (id: string | null) => covers === undefined || (id !== null && covers.has(id));
  const open = input.tasks.filter(task => task.status === 'pending' && inside(task.project_id)
    && (task.project_id === null || !hidden.has(task.project_id)));

  const places = new Map<string, Place>(open.map(task => {
    if (putOff(task, index, now)) return [task.id, 'put_off'];
    const { ready, reasons } = readinessIndexed(task, index, now);
    // A start date that has not come is the same answer as putting it off.
    return [task.id, ready ? 'ready' : reasons.some(reason => reason.code === 'not_yet_available') ? 'put_off' : 'waiting'];
  }));
  const tally = (tasks: readonly Task[]) => {
    const count = (place: Place) => tasks.filter(task => places.get(task.id) === place).length;
    return { open: tasks.length, ready: count('ready'), waiting: count('waiting'), put_off: count('put_off') };
  };

  const inScope = (diff: ChangeDiff): boolean => {
    if (covers === undefined) return true;
    if (diff.entity === 'project') return covers.has(diff.id);
    if (diff.entity !== 'task' && diff.entity !== 'duty') return false;
    const row = 'row' in diff.after ? diff.after.row : diff.before?.row;
    return inside(row?.project_id ?? null) || inside(diff.before?.row.project_id ?? null);
  };
  const changes = changesSince(input, clock, inScope);
  const signals = findSignals(open, input, index, places, clock);

  const byProject = new Map<string | null, Task[]>();
  for (const task of open) byProject.set(task.project_id, [...(byProject.get(task.project_id) ?? []), task]);
  const state = (id: string | null) => {
    const tasks = byProject.get(id) ?? [];
    return { ...tally(tasks), last_activity: tasks.reduce<string | null>((last, task) => last === null || task.updated_at > last ? task.updated_at : last, null) };
  };
  const projects = [...input.projects].sort(compareSiblings).filter(project => byProject.has(project.id))
    .map(project => ({ id: project.id as string, path: projectPath(input.projects, project.id).map(({ title }) => title).join(' / '), ...state(project.id) }));

  const readyTasks = open.filter(task => places.get(task.id) === 'ready')
    .map(task => ({ task, score: readinessScoreIndexed(task, now, index) }))
    .sort((a, b) => b.score - a.score || a.task.created_at.localeCompare(b.task.created_at) || a.task.id.localeCompare(b.task.id))
    .slice(0, MAX_READY)
    .map(({ task }) => {
      const { deadline } = effectiveDates(task, index);
      const days = [dueDay(task, clock), deadline && clock.dayOf(new Date(Date.parse(deadline.at) - 1).toISOString())].filter(day => day !== null).sort();
      return { ...name(task), ...(days.length === 0 ? {} : { date: days[0]! }), ...(task.priority === 'none' ? {} : { priority: task.priority }),
        ...(task.estimate_minutes === null ? {} : { estimate_minutes: task.estimate_minutes }) };
    });
  const focused = open.filter(task => isFocused(task, now)).map(name);
  return {
    since: input.since,
    cursor: input.history.reduce((last, record) => record.at > last ? record.at : last, changes[0]?.at ?? input.since),
    quiet: changes.length === 0,
    changes: changes.slice(0, MAX_CHANGES),
    ...(changes.length > MAX_CHANGES ? { changes_omitted: changes.length - MAX_CHANGES } : {}),
    counts: { ...tally(open), focused: focused.length },
    focused,
    ready: readyTasks,
    projects: [...projects, ...(byProject.has(null) ? [{ id: null, path: null, ...state(null) }] : [])],
    signals: signals.slice(0, MAX_SIGNALS),
    ...(signals.length > MAX_SIGNALS ? { signals_omitted: signals.length - MAX_SIGNALS } : {}),
  };
}
