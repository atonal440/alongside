import { describe, expect, it } from 'vitest';
import type { Task } from '@shared/types';
import { parseIsoDateTimeMinute } from '@shared/parse';
import type { Plan } from '../../src/domain/Op';
import { applyPlanSync } from '../../src/workspace/planExecutor';
import type { SqlDriver } from '../../src/workspace/sqlDriver';
import { createTestWorkspace } from '../helpers/testWorkspace';

function instant(source: string) {
  const parsed = parseIsoDateTimeMinute(source);
  if (!parsed.ok) throw new Error('Invalid fixture.');
  return parsed.value;
}
const first = instant('2026-01-01T09:00:00Z');
const second = instant('2026-01-02T09:00:00Z');
const third = instant('2026-01-03T09:00:00Z');

function task(id: string, occurrence: string): Task {
  return {
    id, title: 'Water plants', notes: 'Keep this history', status: 'pending',
    due_date: occurrence, due_all_day: false, recurrence: null,
    created_at: occurrence, updated_at: occurrence, defer_until: null,
    defer_kind: 'none', task_type: 'action', project_id: null,
    kickoff_note: 'Check soil', session_log: null, focused_until: null,
    duty_id: 'd_demo1', occurrence_at: occurrence, available_from: null, deadline: null, parent_id: null, position: null, priority: 'none', estimate_minutes: null, tag_ids: '[]',
  };
}
function plan(id: string, occurrence: typeof first, next: typeof first): Plan {
  return { assertions: [], ops: [
    { kind: 'task.insert', row: task(id, occurrence) },
    { kind: 'duty.update_cursor', id: 'd_demo1', lastSpawnedAt: occurrence, nextOccurrenceAt: next, updatedAt: occurrence },
  ] };
}
function setup() {
  const ws = createTestWorkspace();
  ws.sql.prepare(`INSERT INTO duties(id,title,rrule,dtstart,next_occurrence_at,created_at,updated_at)
    VALUES('d_demo1','Water plants','FREQ=DAILY',?,?,?,?)`).run(first, first, first, first);
  return ws;
}
function failingDriver(driver: SqlDriver, failAfterRuns: number): SqlDriver {
  let runs = 0;
  return {
    exec: (q, ...p) => driver.exec(q, ...p),
    first: (q, ...p) => driver.first(q, ...p),
    run: (q, ...p) => {
      runs += 1;
      if (runs > failAfterRuns) throw new Error('Injected storage failure');
      return driver.run(q, ...p);
    },
    transactionSync: fn => driver.transactionSync(fn),
  };
}

describe('atomic duty materialization execution', () => {
  it('inserts a bounded backlog before advancing both cursor fields in the same batch', () => {
    const ws = setup();
    try {
      const backlog: Plan = { assertions: [], ops: [
        { kind: 'task.insert', row: task('t_first', first) },
        { kind: 'task.insert', row: task('t_second', second) },
        { kind: 'duty.update_cursor', id: 'd_demo1', lastSpawnedAt: second, nextOccurrenceAt: null, updatedAt: third },
      ] };
      expect(applyPlanSync(ws.driver, backlog).ok).toBe(true);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 2 });
      applyPlanSync(ws.driver, plan('t_replay', second, third));
      expect(ws.sql.prepare('SELECT last_spawned_at,next_occurrence_at FROM duties').get()).toEqual({ last_spawned_at: second, next_occurrence_at: null });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 2 });
    } finally { ws.close(); }
  });

  it('rejects an older insert after a newer plan commits, as well as duplicate replays', () => {
    const ws = setup();
    try {
      expect(applyPlanSync(ws.driver, plan('t_newer', second, third)).ok).toBe(true);
      expect(applyPlanSync(ws.driver, plan('t_older', first, second)).ok).toBe(true);
      expect(applyPlanSync(ws.driver, plan('t_retry', second, third)).ok).toBe(true);
      expect(ws.sql.prepare('SELECT id,occurrence_at FROM tasks').all()).toEqual([{ id: 't_newer', occurrence_at: second }]);
      expect(ws.sql.prepare('SELECT last_spawned_at,next_occurrence_at FROM duties').get()).toEqual({ last_spawned_at: second, next_occurrence_at: third });
    } finally { ws.close(); }
  });

  it('retains historical opens and their provenance without changing due dates or user state', () => {
    const ws = setup();
    try {
      applyPlanSync(ws.driver, plan('t_first', first, second));
      ws.sql.prepare('UPDATE tasks SET focused_until=? WHERE id=?').run(third, 't_first');
      expect(applyPlanSync(ws.driver, plan('t_second', second, third)).ok).toBe(true);
      expect(ws.sql.prepare('SELECT * FROM tasks WHERE id=?').get('t_first')).toMatchObject({
        duty_id: 'd_demo1', occurrence_at: first, due_date: first,
        status: 'pending', defer_kind: 'none', defer_until: null, focused_until: third,
        notes: 'Keep this history', kickoff_note: 'Check soil',
      });
      applyPlanSync(ws.driver, plan('t_old_replay', first, second));
      expect(ws.sql.prepare('SELECT id FROM tasks ORDER BY id').all()).toEqual([{ id: 't_first' }, { id: 't_second' }]);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 2 });
    } finally { ws.close(); }
  });

  it('handles only an occurrence conflict as a no-op and still advances the cursor', () => {
    const ws = setup();
    try {
      applyPlanSync(ws.driver, { assertions: [], ops: [{ kind: 'task.insert', row: task('t_existing', first) }] });
      expect(applyPlanSync(ws.driver, plan('t_duplicate', first, second)).ok).toBe(true);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 1 });
      expect(ws.sql.prepare('SELECT last_spawned_at FROM duties').get()).toMatchObject({ last_spawned_at: first });
      expect(applyPlanSync(ws.driver, plan('t_existing', second, third)).ok).toBe(false);
      expect(ws.sql.prepare('SELECT defer_kind FROM tasks').get()).toMatchObject({ defer_kind: 'none' });
      expect(ws.sql.prepare('SELECT last_spawned_at FROM duties').get()).toMatchObject({ last_spawned_at: first });
    } finally { ws.close(); }
  });

  it.each(['paused', 'ended'])('makes writes inert when the duty becomes %s after planning', status => {
    const ws = setup();
    try {
      const planned = plan('t_first', first, second);
      ws.sql.prepare('UPDATE duties SET status=?,next_occurrence_at=NULL').run(status);
      expect(applyPlanSync(ws.driver, planned).ok).toBe(true);
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 0 });
      expect(ws.sql.prepare('SELECT last_spawned_at,next_occurrence_at FROM duties').get()).toEqual({ last_spawned_at: null, next_occurrence_at: null });
    } finally { ws.close(); }
  });

  it('does not supersede the backlog of an all duty', () => {
    const ws = setup();
    try {
      ws.sql.exec("UPDATE duties SET catch_up='all'");
      applyPlanSync(ws.driver, plan('t_first', first, second));
      applyPlanSync(ws.driver, plan('t_second', second, third));
      expect(ws.sql.prepare('SELECT defer_kind FROM tasks').all()).toEqual([{ defer_kind: 'none' }, { defer_kind: 'none' }]);
    } finally { ws.close(); }
  });

  it('rolls back insertion if the final cursor write fails', () => {
    const ws = setup();
    try {
      applyPlanSync(ws.driver, plan('t_first', first, second));
      expect(applyPlanSync(failingDriver(ws.driver, 1), plan('t_second', second, third)).ok).toBe(false);
      expect(ws.sql.prepare('SELECT id,defer_kind FROM tasks').all()).toEqual([{ id: 't_first', defer_kind: 'none' }]);
      expect(ws.sql.prepare('SELECT last_spawned_at FROM duties').get()).toMatchObject({ last_spawned_at: first });
    } finally { ws.close(); }
  });

  it.each([{ duty_id: null }, { occurrence_at: null }])('rejects an unpaired duty instance identity %j', patch => {
    const ws = setup();
    try {
      for (const kind of ['task.insert', 'task.restore'] as const) {
        expect(applyPlanSync(ws.driver, { assertions: [], ops: [{ kind, row: { ...task('t_invalid', first), ...patch } }] }).ok).toBe(false);
      }
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toMatchObject({ n: 0 });
    } finally { ws.close(); }
  });
});
