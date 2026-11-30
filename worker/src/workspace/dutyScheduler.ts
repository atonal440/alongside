import type { Duty } from '@shared/types';
import { parseIsoDateTimeMinute, type IsoDateTime } from '@shared/parse/primitives';
import { nanoid } from 'nanoid';
import { dutyFromRow } from '../domain/duty';
import { adoptLegacyTaskPlan, materializeDutyPlan } from '../domain/ops/duty';
import { DUTIES_PER_RUN, INSTANCES_PER_DUTY, type MaterializeSummary } from '../duties';
import { TASK_COLUMNS } from '../storage/entity';
import { applyPlanSync } from './planExecutor';
import { normalizeTaskRow } from './queryService';
import type { SqlDriver } from './sqlDriver';

const MAX_PAGES = 5;
const ADOPTIONS_PER_PAGE = 50;
const ADOPTION_PAGES = 5;
const TASK_SELECT = TASK_COLUMNS.join(', ');
const warned = new Set<string>();

function minuteNow(): IsoDateTime {
  const parsed = parseIsoDateTimeMinute(new Date().toISOString());
  if (!parsed.ok) throw new Error('System clock produced an invalid timestamp.');
  return parsed.value;
}

function warnOnce(id: string, message: string): void {
  if (warned.has(id)) return;
  warned.add(id);
  console.warn(message);
}

export function adoptLegacyRecurrenceSync(driver: SqlDriver, now: IsoDateTime, summary: MaterializeSummary): void {
  let after = '';
  for (let page = 0; page < ADOPTION_PAGES; page += 1) {
    const legacy = driver.exec(
      `SELECT ${TASK_SELECT} FROM tasks WHERE status='pending' AND recurrence IS NOT NULL AND duty_id IS NULL AND id > ? ORDER BY id LIMIT ?`,
      after,
      ADOPTIONS_PER_PAGE,
    );
    let lastId: string | undefined;
    for (const raw of legacy) {
      if (typeof raw.id === 'string') lastId = raw.id;
      try {
        const task = normalizeTaskRow(raw);
        lastId = task.id;
        const adoption = adoptLegacyTaskPlan(task, now);
        if (!adoption.ok) {
          warnOnce(task.id, `legacy recurring task ${task.id} stays on the completion path: ${adoption.error}`);
          continue;
        }
        const applied = applyPlanSync(driver, adoption.value.plan);
        if (!applied.ok) {
          summary.failed += 1;
          console.error(`legacy recurring task ${task.id} was not adopted: ${applied.error.kind}`);
          continue;
        }
        summary.adopted += 1;
        if (adoption.value.offCalendar) {
          console.warn(
            `legacy recurring task ${task.id} was off its calendar; kept as a one-off and the series starts at its next occurrence`,
          );
        }
      } catch (cause) {
        summary.failed += 1;
        console.error(`legacy recurring task ${String(raw.id ?? '?')} threw while being adopted`, cause);
      }
    }
    if (legacy.length < ADOPTIONS_PER_PAGE || lastId === undefined) break;
    after = lastId;
  }
}

function materializeOneSync(driver: SqlDriver, row: Duty, now: IsoDateTime, summary: MaterializeSummary): void {
  try {
    const series = dutyFromRow(row);
    if (!series.ok) {
      summary.failed += 1;
      console.error(`duty ${row.id} is invalid: ${series.error.map(issue => issue.message).join('; ')}`);
      return;
    }
    const prior = driver.first<{ session_log: string }>(
      "SELECT session_log FROM tasks WHERE duty_id = ? AND status = 'done' AND session_log IS NOT NULL ORDER BY occurrence_at DESC LIMIT 1",
      row.id,
    );
    const plan = materializeDutyPlan(series.value, {
      now,
      priorSessionLog: prior?.session_log ?? null,
      mintTaskId: () => `t_${nanoid(5)}`,
      maxPerRun: INSTANCES_PER_DUTY,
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
  const summary: MaterializeSummary = { duties: 0, instances: 0, failed: 0, adopted: 0 };
  try {
    const now = at ?? minuteNow();
    adoptLegacyRecurrenceSync(driver, now, summary);
    const gate = driver.first(
      "SELECT 1 AS due FROM duties WHERE status='active' AND next_occurrence_at IS NOT NULL AND next_occurrence_at <= ? LIMIT 1",
      now,
    );
    if (gate === null) return summary;

    let after: { next: string; id: string } | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const due: Duty[] = driver.exec<Duty>(
        `SELECT * FROM duties WHERE status='active' AND next_occurrence_at IS NOT NULL AND next_occurrence_at <= ?
         ${after ? 'AND (next_occurrence_at > ? OR (next_occurrence_at = ? AND id > ?))' : ''} ORDER BY next_occurrence_at ASC, id ASC LIMIT ?`,
        ...(after ? [now, after.next, after.next, after.id] : [now]),
        DUTIES_PER_RUN,
      );
      for (const row of due) materializeOneSync(driver, row, now, summary);
      const last = due[due.length - 1];
      if (due.length < DUTIES_PER_RUN || last === undefined || last.next_occurrence_at === null) break;
      after = { next: last.next_occurrence_at, id: last.id };
    }
  } catch (cause) {
    summary.failed += 1;
    console.error('duty materialization failed', cause);
  }
  return summary;
}

/** Earliest scheduled duty occurrence across all active duties, or null if none. */
export function computeNextAlarmMs(driver: SqlDriver): number | null {
  const row = driver.first<{ at: string | null }>(
    `SELECT MIN(next_occurrence_at) AS at FROM duties
     WHERE status = 'active' AND next_occurrence_at IS NOT NULL`,
  );
  if (!row?.at) return null;
  const ms = Date.parse(row.at);
  return Number.isFinite(ms) ? ms : null;
}
