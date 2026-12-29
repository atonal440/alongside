import * as v from 'valibot';
import { unsafeBrand } from '@shared/brand';
import { parseSchema, TimezoneSchema, type Timezone } from '@shared/parse';
import { parseIsoDateTime, parseIsoDateTimeMinute, type IsoDateTime } from '@shared/parse/primitives';
import { appearsAt } from '@shared/domain/dutySet';
import { DUTY_DAYS_MAX } from '@shared/dutyTemplate';
import { RowTextSchema } from '@shared/wire/rows';
import { nanoid } from 'nanoid';
import { dutyFromRow } from '../domain/duty';
import { materializeDutyPlan } from '../domain/ops/duty';
import { queryExists, queryFirst } from './db';
import { applyPlanSync } from './planExecutor';
import type { SqlDriver, SqlRow } from './sqlDriver';
import { DUTIES_TABLE } from './tables';

export const DUTIES_PER_RUN = 50;
export const INSTANCES_PER_DUTY = 30;
const MAX_PAGES = 5;

const PriorSessionLogRowSchema = v.strictObject({ session_log: RowTextSchema });
const MinNextOccurrenceRowSchema = v.strictObject({ at: v.nullable(v.string()) });
const DutyPageCursorSchema = v.object({
  id: v.string(),
  next_occurrence_at: v.nullable(v.string()),
});

/**
 * Active routines that archiving has not stopped: `archivedBy` in shared/readiness.ts, as SQL so that paging and the
 * alarm see only what can run. UNION drops repeats, which ends a stored loop.
 */
const HIDDEN_PROJECTS = `WITH RECURSIVE hidden(id) AS (
  SELECT id FROM projects WHERE status = 'archived'
  UNION SELECT projects.id FROM projects JOIN hidden ON projects.parent_id = hidden.id
)`;
const RUNNING = `status = 'active' AND next_occurrence_at IS NOT NULL
  AND (project_id IS NULL OR project_id NOT IN (SELECT id FROM hidden))`;

/**
 * Routines that may have something to make by the first instant given: plain ones that are due, and ones with notice (or
 * steps, which can need it) as far ahead as notice reaches. Which of those have begun depends on each one's zone, so the
 * planner decides.
 */
const MAYBE_DUE = "next_occurrence_at <= CASE WHEN lead_days = 0 AND steps = '[]' THEN ? ELSE ? END";
const farthestNotice = (now: IsoDateTime): string => `${new Date(Date.parse(now) + (DUTY_DAYS_MAX + 2) * 86_400_000).toISOString().slice(0, 16)}:00Z`;

const HomeZoneRowSchema = v.object({ timezone: TimezoneSchema });
/** The workspace's planning zone, null before setup. */
const readHomeZone = (driver: SqlDriver): Timezone | null =>
  queryFirst(driver, HomeZoneRowSchema, 'planning_settings', 'SELECT timezone FROM planning_settings WHERE id = 1')?.timezone ?? null;

export interface MaterializeSummary {
  duties: number;
  instances: number;
  failed: number;
}

function clockNow(parse: typeof parseIsoDateTime): IsoDateTime {
  const parsed = parse(new Date().toISOString());
  if (!parsed.ok) throw new Error('System clock produced an invalid timestamp.');
  return parsed.value;
}

/** session_log of the duty's most recently completed instance. */
export function readPriorSessionLogSync(driver: SqlDriver, dutyId: string) {
  return queryFirst(
    driver,
    PriorSessionLogRowSchema,
    'tasks:prior_session_log',
    "SELECT session_log FROM tasks WHERE duty_id = ? AND status = 'done' AND session_log IS NOT NULL ORDER BY occurrence_at DESC LIMIT 1",
    dutyId,
  )?.session_log ?? null;
}

function materializeOneSync(driver: SqlDriver, raw: SqlRow, now: IsoDateTime, stamp: IsoDateTime, summary: MaterializeSummary): void {
  const decoded = DUTIES_TABLE.safeDecodeSqlRow(raw);
  if (!decoded.ok) {
    summary.failed += 1;
    console.error(`duty ${String(raw.id)} failed validation: ${decoded.error.map(issue => issue.message).join('; ')}`);
    return;
  }
  const row = decoded.value;
  try {
    const series = dutyFromRow(row);
    if (!series.ok) {
      summary.failed += 1;
      console.error(`duty ${row.id} is invalid: ${series.error.map(issue => issue.message).join('; ')}`);
      return;
    }
    const plan = materializeDutyPlan(series.value, {
      now,
      stamp,
      priorSessionLog: readPriorSessionLogSync(driver, row.id),
      mintTaskId: () => unsafeBrand<string, 'TaskId'>(`t_${nanoid(5)}`),
      maxPerRun: INSTANCES_PER_DUTY,
      homeZone: readHomeZone(driver),
    });
    if (!plan.ok) {
      summary.failed += 1;
      console.error(`duty ${row.id} was not materialized: ${plan.error.kind}`);
      return;
    }
    if (plan.value.ops.length === 0) return;
    const applied = applyPlanSync(driver, plan.value);
    if (!applied.ok) {
      summary.failed += 1;
      console.error(`duty ${row.id} plan failed: ${applied.error.kind}`);
      return;
    }
    summary.duties += 1;
    summary.instances += plan.value.ops.filter(op => op.kind === 'task.insert').length;
  } catch (cause) {
    summary.failed += 1;
    console.error(`duty ${row.id} threw while materializing`, cause);
  }
}

export function materializeDueDutiesSync(driver: SqlDriver, at?: IsoDateTime): MaterializeSummary {
  const summary: MaterializeSummary = { duties: 0, instances: 0, failed: 0 };
  try {
    const now = at ?? clockNow(parseIsoDateTimeMinute);
    const stamp = at ?? clockNow(parseIsoDateTime);
    const horizon = farthestNotice(now);
    const hasDue = queryExists(
      driver,
      `${HIDDEN_PROJECTS} SELECT 1 AS due FROM duties WHERE ${RUNNING} AND ${MAYBE_DUE} LIMIT 1`,
      now,
      horizon,
    );
    if (!hasDue) return summary;

    let after: { next: string; id: string } | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      // Decode each duty row individually so one corrupt row never aborts the page.
      const due = driver.exec(
        `${HIDDEN_PROJECTS} SELECT ${DUTIES_TABLE.selectSql} FROM duties WHERE ${RUNNING} AND ${MAYBE_DUE}
         ${after ? 'AND (next_occurrence_at > ? OR (next_occurrence_at = ? AND id > ?))' : ''} ORDER BY next_occurrence_at ASC, id ASC LIMIT ?`,
        ...(after ? [now, horizon, after.next, after.next, after.id] : [now, horizon]),
        DUTIES_PER_RUN,
      );
      for (const raw of due) materializeOneSync(driver, raw, now, stamp, summary);
      const last = due[due.length - 1];
      if (due.length < DUTIES_PER_RUN || last === undefined) break;
      const cursor = parseSchema(DutyPageCursorSchema, last);
      if (!cursor.ok || cursor.value.next_occurrence_at === null) break;
      after = { next: cursor.value.next_occurrence_at, id: cursor.value.id };
    }
  } catch (cause) {
    summary.failed += 1;
    console.error('duty materialization failed', cause);
  }
  return summary;
}

/** When the next task of any running duty is to be made, or null if none. */
export function computeNextAlarmMs(driver: SqlDriver): number | null {
  const row = queryFirst(
    driver,
    MinNextOccurrenceRowSchema,
    'duties:next_alarm',
    `${HIDDEN_PROJECTS} SELECT MIN(next_occurrence_at) AS at FROM duties WHERE ${RUNNING} AND lead_days = 0 AND steps = '[]'`,
  );
  const homeZone = readHomeZone(driver);
  let earliest = row?.at ? Date.parse(row.at) : NaN;
  for (const raw of driver.exec(`${HIDDEN_PROJECTS} SELECT ${DUTIES_TABLE.selectSql} FROM duties WHERE ${RUNNING} AND NOT (lead_days = 0 AND steps = '[]')`)) {
    // One that cannot be read is not made either, so it must not hold the alarm.
    const duty = DUTIES_TABLE.safeDecodeSqlRow(raw);
    if (!duty.ok || duty.value.next_occurrence_at === null) continue;
    const ms = Date.parse(appearsAt(duty.value, duty.value.next_occurrence_at, homeZone));
    if (!(earliest <= ms)) earliest = ms;
  }
  return Number.isFinite(earliest) ? earliest : null;
}
