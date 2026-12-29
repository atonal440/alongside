import { err, ok, type Result } from '@shared/result';
import type { MinuteInstant, Timezone } from '@shared/parse';
import {
  isSeriesExhausted,
  latestOccurrenceAtOrBefore,
  nextOccurrenceAfter,
  occurrencesBetween,
} from '@shared/parse/recurrence';
import type { IsoDateTime, StoredText } from '@shared/parse/primitives';
import type { TaskId } from '@shared/parse/ids';
import { appearsAt, noticeDays, setDue, stepDue, stepsOf } from '@shared/domain/dutySet';
import { EMPTY_PLANNING_FIELDS } from '@shared/wire/rows';
import { type DutySeries } from '../duty';
import type { AppError } from '../errors';
import { emptyPlan, type Op, type Plan, type TaskRow } from '../Op';

export interface MaterializeCtx {
  /** The current UTC instant: the upper bound for due occurrences and the spawn timestamp. */
  now: IsoDateTime;
  /** session_log of the duty's most recently completed instance, carried into the next kickoff note. */
  priorSessionLog: StoredText | null;
  mintTaskId: () => TaskId;
  /** The workspace's zone, where the days of an all-day routine begin. */
  homeZone: Timezone | null;
  /** When the instances are really made, to the millisecond; `now` is the minute being caught up to. */
  stamp: IsoDateTime;
  /** Bounds the instances one run creates under `catch_up: 'all'`. */
  maxPerRun: number;
}

/** One instance of the duty's template: its task, identified by (duty, occurrence), then the steps under it, which only name their parent. */
export function instanceFromTemplate(series: DutySeries, occurrenceAt: MinuteInstant, ctx: Pick<MaterializeCtx, 'mintTaskId' | 'priorSessionLog' | 'stamp'>): [TaskRow, ...TaskRow[]] {
  const duty = series.row;
  const task: TaskRow = {
    id: ctx.mintTaskId(), title: duty.title, notes: duty.notes, status: 'pending',
    ...setDue(duty, occurrenceAt), recurrence: null,
    created_at: ctx.stamp, updated_at: ctx.stamp,
    defer_until: null, defer_kind: 'none', task_type: duty.task_type, project_id: duty.project_id,
    kickoff_note: ctx.priorSessionLog ?? duty.kickoff_note, session_log: null, focused_until: null,
    duty_id: duty.id, occurrence_at: occurrenceAt,
    available_from: null, deadline: null, parent_id: null, position: null,
    priority: duty.priority, estimate_minutes: duty.estimate_minutes, tag_ids: duty.tag_ids,
  };
  return [task, ...stepsOf(duty).map((step, index): TaskRow => {
    const due = stepDue(duty, occurrenceAt, step);
    return {
      ...task, id: ctx.mintTaskId(), title: step.title as TaskRow['title'], notes: step.notes as TaskRow['notes'], due_date: due, due_all_day: due === null ? null : true,
      task_type: 'action', kickoff_note: null, duty_id: null, occurrence_at: null, parent_id: task.id as TaskRow['parent_id'], position: index + 1,
      ...EMPTY_PLANNING_FIELDS, estimate_minutes: step.estimateMinutes,
    };
  })];
}

/** The latest an occurrence can be and still have its notice begin by `now`, with a spare day for the length of days in its zone. */
const noticeHorizon = (duty: DutySeries['row'], now: IsoDateTime): IsoDateTime =>
  `${new Date(Date.parse(now) + (noticeDays(duty) + 2) * 86_400_000).toISOString().slice(0, 16)}:00Z` as IsoDateTime;

/**
 * Brings one active duty up to `now`. `next` materializes only the newest due occurrence and jumps
 * the cursor to it, leaving older open instances untouched; `all` materializes the backlog oldest
 * first, at most `maxPerRun` per call, so the cursor only advances past what was created. A series
 * Occurrences still to come whose notice has begun are each made, whichever the policy: they are not a backlog. A series
 * with nothing left becomes ended. Inserts precede the cursor update so one atomic batch carries both.
 */
export function materializeDutyPlan(series: DutySeries, ctx: MaterializeCtx): Result<Plan, AppError> {
  const duty = series.row;
  if (duty.status !== 'active') return ok(emptyPlan());
  const { parts, dtstart, timezone, cursor } = series;

  let spawn: IsoDateTime[];
  try {
    const latest = latestOccurrenceAtOrBefore(parts, dtstart, timezone, ctx.now);
    const missed = latest !== null && (cursor === null || Date.parse(latest) > Date.parse(cursor));
    const from = missed && duty.catch_up === 'next' ? latest : cursor;
    const early = noticeDays(duty) === 0 ? [] : occurrencesBetween(parts, dtstart, timezone, from, noticeHorizon(duty, ctx.now), ctx.maxPerRun)
      .filter(at => Date.parse(at) > Date.parse(ctx.now) && Date.parse(appearsAt(duty, at, ctx.homeZone)) <= Date.parse(ctx.now));
    if (!missed && early.length === 0) {
      if (!isSeriesExhausted(parts, dtstart, timezone, cursor)) return ok(emptyPlan());
      return ok({ assertions: [{ kind: 'duty.exists', id: duty.id }], ops: [
        { kind: 'duty.end_if_active', id: duty.id, updatedAt: ctx.now },
      ] });
    }
    const past = !missed ? [] : duty.catch_up === 'all' ? occurrencesBetween(parts, dtstart, timezone, cursor, ctx.now, ctx.maxPerRun) : [latest];
    // A backlog that fills the run leaves the early ones to the next, because the cursor only moves past what was made.
    spawn = past.length === ctx.maxPerRun ? past : [...past, ...early].slice(0, ctx.maxPerRun);
  } catch (cause) {
    return err({ kind: 'invariant_violation', message: `Duty ${duty.id} could not be expanded: ${cause instanceof Error ? cause.message : 'series search failed'}` });
  }
  const newCursor = spawn[spawn.length - 1];
  if (newCursor === undefined) return ok(emptyPlan());

  let next: IsoDateTime | null;
  try {
    next = nextOccurrenceAfter(parts, dtstart, timezone, newCursor);
  } catch (cause) {
    return err({ kind: 'invariant_violation', message: `Duty ${duty.id} next occurrence failed: ${cause instanceof Error ? cause.message : 'series search failed'}` });
  }
  const ops: Op[] = spawn.flatMap((occurrenceAt): Op[] => {
    const [task, ...steps] = instanceFromTemplate(series, occurrenceAt as MinuteInstant, ctx);
    return [{ kind: 'task.insert', row: task }, ...steps.map(row => ({ kind: 'task.insert_step' as const, row }))];
  });
  ops.push({ kind: 'duty.update_cursor', id: duty.id, lastSpawnedAt: newCursor, nextOccurrenceAt: next, updatedAt: ctx.now });
  if (next === null) ops.push({ kind: 'duty.end_if_active', id: duty.id, updatedAt: ctx.now });
  return ok({ ops, assertions: [{ kind: 'duty.exists', id: duty.id }] });
}
