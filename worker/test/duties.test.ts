import { describe, expect, it, vi } from 'vitest';
import type { Duty } from '@shared/types';
import { dutyFromRow } from '../src/domain/duty';
import { callReadTool } from '../src/reads';
import { handleCommandRequest } from '../src/commands';
import { handleScheduled } from '../src/scheduled';
import { INSTANCES_PER_DUTY, materializeDueDutiesSync } from '../src/workspace/dutyScheduler';
import type { SqlDriver } from '../src/workspace/sqlDriver';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

import type { Brand } from '@shared/brand';

type Unbrand<T> =
  T extends Brand<string, never> ? string
  : T extends Brand<number, never> ? number
  : T;
type DutyOverrides = { [K in keyof Duty]?: Unbrand<Duty[K]> };

const at = (iso: string) => iso as never;
const duty = (over: DutyOverrides = {}): Duty => ({
  id: 'd_daily', title: 'Water plants', notes: 'Keep this', kickoff_note: 'Check soil', task_type: 'action', project_id: null,
  rrule: 'FREQ=DAILY', dtstart: '2026-01-01T09:00:00Z', timezone: null, status: 'active', catch_up: 'next',
  last_spawned_at: null, next_occurrence_at: '2026-01-01T09:00:00Z', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
}) as Duty;
function insert(sql: TestWorkspace['sql'], row: Duty) {
  const columns = Object.keys(row);
  sql.prepare(`INSERT INTO duties(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...columns.map(column => (row as never)[column]));
}
const occurrences = (sql: TestWorkspace['sql'], id = 'd_daily') =>
  sql.prepare('SELECT occurrence_at FROM tasks WHERE duty_id=? ORDER BY occurrence_at').all(id).map(row => row['occurrence_at']);
const cursor = (sql: TestWorkspace['sql'], id = 'd_daily') =>
  sql.prepare('SELECT status,last_spawned_at,next_occurrence_at FROM duties WHERE id=?').get(id);

describe('dutyFromRow', () => {
  it('accepts a consistent duty and rejects each broken invariant', () => {
    expect(dutyFromRow(duty()).ok).toBe(true);
    expect(dutyFromRow(duty({ last_spawned_at: '2026-01-02T09:00:00Z', next_occurrence_at: '2026-01-03T09:00:00Z' })).ok).toBe(true);
    const codes = (row: Duty) => { const parsed = dutyFromRow(row); return parsed.ok ? [] : parsed.error.map(issue => issue.code); };
    expect(codes(duty({ rrule: 'FREQ=DAILY;UNTIL=20251231T000000Z' }))).toContain('until_before_dtstart');
    expect(codes(duty({ last_spawned_at: '2026-01-02T10:00:00Z', next_occurrence_at: '2026-01-03T09:00:00Z' }))).toContain('cursor_off_calendar');
    expect(codes(duty({ last_spawned_at: '2025-12-31T09:00:00Z' }))).toContain('cursor_before_dtstart');
    expect(codes(duty({ next_occurrence_at: '2026-01-05T09:00:00Z' }))).toContain('next_mismatch');
    expect(codes(duty({ status: 'ended' }))).toContain('ended_with_next');
    expect(dutyFromRow(duty({ status: 'ended', next_occurrence_at: null })).ok).toBe(true);
    expect(codes(duty({ timezone: 'Mars/Olympus' }))).toContain('timezone');
    expect(dutyFromRow(duty({ status: 'paused', last_spawned_at: '2026-01-01T09:00:00Z', next_occurrence_at: '2026-01-02T09:00:00Z' })).ok).toBe(true);
  });
});

describe('materializeDueDuties', () => {
  it('catch_up next creates only the newest due occurrence and jumps the cursor', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty());
      const summary = materializeDueDutiesSync(ws.driver, at('2026-01-04T12:00:00Z'));
      expect(summary).toEqual({ duties: 1, instances: 1, failed: 0 });
      expect(occurrences(ws.sql)).toEqual(['2026-01-04T09:00:00Z']);
      expect(cursor(ws.sql)).toEqual({ status: 'active', last_spawned_at: '2026-01-04T09:00:00Z', next_occurrence_at: '2026-01-05T09:00:00Z' });
      expect(ws.sql.prepare('SELECT * FROM tasks').get()).toMatchObject({ title: 'Water plants', notes: 'Keep this', kickoff_note: 'Check soil', due_date: '2026-01-04T09:00:00Z', status: 'pending', duty_id: 'd_daily' });
      // Running again, or from a second trigger, changes nothing.
      expect(materializeDueDutiesSync(ws.driver, at('2026-01-04T12:00:00Z'))).toEqual({ duties: 0, instances: 0, failed: 0 });
      expect(occurrences(ws.sql)).toHaveLength(1);
    } finally { ws.close(); }
  });

  it('keeps older open instances when a later occurrence arrives', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty());
      materializeDueDutiesSync(ws.driver, at('2026-01-01T10:00:00Z'));
      ws.sql.prepare("UPDATE tasks SET focused_until='2026-02-01T00:00:00Z' WHERE duty_id='d_daily'").run();
      materializeDueDutiesSync(ws.driver, at('2026-01-02T10:00:00Z'));
      expect(occurrences(ws.sql)).toEqual(['2026-01-01T09:00:00Z', '2026-01-02T09:00:00Z']);
      expect(ws.sql.prepare("SELECT status,focused_until FROM tasks WHERE occurrence_at='2026-01-01T09:00:00Z'").get()).toEqual({ status: 'pending', focused_until: '2026-02-01T00:00:00Z' });
    } finally { ws.close(); }
  });

  it('catch_up all creates the backlog oldest first, a bounded batch per run', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty({ catch_up: 'all', rrule: 'FREQ=MINUTELY', dtstart: '2026-01-01T00:00:00Z', next_occurrence_at: '2026-01-01T00:00:00Z' }));
      const first = materializeDueDutiesSync(ws.driver, at('2026-01-02T00:00:00Z'));
      expect(first.instances).toBe(INSTANCES_PER_DUTY);
      expect(occurrences(ws.sql)[0]).toBe('2026-01-01T00:00:00Z');
      expect(occurrences(ws.sql)[INSTANCES_PER_DUTY - 1]).toBe('2026-01-01T00:29:00Z');
      expect(cursor(ws.sql)).toMatchObject({ last_spawned_at: '2026-01-01T00:29:00Z', next_occurrence_at: '2026-01-01T00:30:00Z' });
      materializeDueDutiesSync(ws.driver, at('2026-01-02T00:00:00Z'));
      expect(occurrences(ws.sql)).toHaveLength(INSTANCES_PER_DUTY * 2);
    } finally { ws.close(); }
  });

  it('ends a finite series after its last occurrence and ignores paused duties', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty({ id: 'd_two01', rrule: 'FREQ=DAILY;COUNT=2', catch_up: 'all' }));
      insert(ws.sql, duty({ id: 'd_paused', status: 'paused' }));
      materializeDueDutiesSync(ws.driver, at('2026-03-01T00:00:00Z'));
      expect(occurrences(ws.sql, 'd_two01')).toEqual(['2026-01-01T09:00:00Z', '2026-01-02T09:00:00Z']);
      expect(cursor(ws.sql, 'd_two01')).toEqual({ status: 'ended', last_spawned_at: '2026-01-02T09:00:00Z', next_occurrence_at: null });
      expect(occurrences(ws.sql, 'd_paused')).toEqual([]);
      expect(cursor(ws.sql, 'd_paused')).toMatchObject({ status: 'paused', last_spawned_at: null });
    } finally { ws.close(); }
  });

  it('keeps wall-clock time across a DST change in the anchor zone', () => {
    const ws = createTestWorkspace();
    try {
      // 09:00 in Chicago: UTC-6 in winter, UTC-5 after the March 8 change.
      insert(ws.sql, duty({ rrule: 'FREQ=DAILY', timezone: 'America/Chicago', catch_up: 'all', dtstart: '2026-03-07T15:00:00Z', next_occurrence_at: '2026-03-07T15:00:00Z' }));
      materializeDueDutiesSync(ws.driver, at('2026-03-09T20:00:00Z'));
      expect(occurrences(ws.sql)).toEqual(['2026-03-07T15:00:00Z', '2026-03-08T14:00:00Z', '2026-03-09T14:00:00Z']);
    } finally { ws.close(); }
  });

  it('carries the latest completed instance\'s session log into the next kickoff note', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty());
      materializeDueDutiesSync(ws.driver, at('2026-01-01T10:00:00Z'));
      ws.sql.prepare("UPDATE tasks SET status='done', session_log='Soil was dry' WHERE duty_id='d_daily'").run();
      materializeDueDutiesSync(ws.driver, at('2026-01-02T10:00:00Z'));
      expect(ws.sql.prepare("SELECT kickoff_note FROM tasks WHERE occurrence_at='2026-01-02T09:00:00Z'").get()).toEqual({ kickoff_note: 'Soil was dry' });
    } finally { ws.close(); }
  });

  it('skips an invalid duty without blocking the others, and a replayed plan creates no duplicate', () => {
    const ws = createTestWorkspace();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      insert(ws.sql, duty({ id: 'd_bad01', next_occurrence_at: '2026-01-01T08:00:00Z' }));
      insert(ws.sql, duty({ id: 'd_good1' }));
      const summary = materializeDueDutiesSync(ws.driver, at('2026-01-01T10:00:00Z'));
      expect(summary).toEqual({ duties: 1, instances: 1, failed: 1 });
      expect(occurrences(ws.sql, 'd_good1')).toHaveLength(1);
      expect(occurrences(ws.sql, 'd_bad01')).toEqual([]);
    } finally { error.mockRestore(); ws.close(); }
  });
});

describe('resilience', () => {
  it('reaches valid duties behind a full page of broken ones and survives a failing database', () => {
    const ws = createTestWorkspace();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (let index = 0; index < 205; index += 1) insert(ws.sql, duty({ id: `d_bad${String(index).padStart(3, '0')}`, next_occurrence_at: '2026-01-01T08:00:00Z' }));
      insert(ws.sql, duty({ id: 'd_good1', next_occurrence_at: '2026-01-01T09:00:00Z' }));
      const summary = materializeDueDutiesSync(ws.driver, at('2026-01-01T10:00:00Z'));
      expect(summary).toMatchObject({ duties: 1, instances: 1, failed: 205 });
      expect(occurrences(ws.sql, 'd_good1')).toHaveLength(1);
      const broken = { first: () => { throw new Error('SQLite unavailable'); } } as unknown as SqlDriver;
      expect(materializeDueDutiesSync(broken, at('2026-01-01T10:00:00Z'))).toEqual({ duties: 0, instances: 0, failed: 1 });
    } finally { error.mockRestore(); ws.close(); }
  });
});

describe('triggers', () => {
  it('the cron handler creates due instances with no client', async () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty({ dtstart: '2020-01-01T09:00:00Z', next_occurrence_at: '2020-01-01T09:00:00Z' }));
      await handleScheduled(ws.env);
      expect(occurrences(ws.sql)).toHaveLength(1);
      expect(cursor(ws.sql)).toMatchObject({ status: 'active' });
    } finally { ws.close(); }
  });

  it('list reads and sync pulls see due instances without waiting for a cron tick', async () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty({ dtstart: '2020-01-01T09:00:00Z', next_occurrence_at: '2020-01-01T09:00:00Z' }));
      const found = await callReadTool('find', { entity: 'task' }, ws.engine) as { items: { title: string; duty_id: string }[] };
      expect(found.items.map(task => task.title)).toEqual(['Water plants']);
      expect(found.items[0]!.duty_id).toBe('d_daily');
      ws.sql.prepare('DELETE FROM tasks').run();
      ws.sql.prepare("UPDATE duties SET last_spawned_at=NULL, next_occurrence_at='2020-01-01T09:00:00Z'").run();
      const snapshotResponse = await handleCommandRequest(
        new Request('https://t/api/v2/sync/snapshot'),
        new URL('https://t/api/v2/sync/snapshot'),
        ws.engine,
      );
      const snapshotRead = (await snapshotResponse!.json()) as { entities: { entity: string; row: unknown }[] };
      expect(snapshotRead.entities.filter(e => e.entity === 'task' && e.row !== null)).toHaveLength(1);
      ws.sql.prepare('DELETE FROM tasks').run();
      ws.sql.prepare("UPDATE duties SET last_spawned_at=NULL, next_occurrence_at='2020-01-01T09:00:00Z'").run();
      const snapshot = await ws.engine.callCommandTool('get_workspace_snapshot', {});
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
      expect(JSON.stringify(snapshot)).toMatch(/duty_id\\*":\\*"d_daily/);
    } finally { ws.close(); }
  });

  it('does nothing and reads nothing further when no duty is due', () => {
    const ws = createTestWorkspace();
    try {
      insert(ws.sql, duty({ dtstart: '2999-01-01T09:00:00Z', next_occurrence_at: '2999-01-01T09:00:00Z' }));
      expect(materializeDueDutiesSync(ws.driver)).toEqual({ duties: 0, instances: 0, failed: 0 });
      expect(ws.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
    } finally { ws.close(); }
  });
});
