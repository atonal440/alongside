import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test, expect } from 'vitest';
import fc from 'fast-check';
import {
  isDeferred,
  isFocused,
  hasActiveBlocker,
  hasDoneAncestor,
  effectiveDates,
  createReadinessIndex,
  readiness,
  readinessIndexed,
  isReady,
  isReadyIndexed,
  readinessScore,
  readinessScoreIndexed,
} from '@shared/readiness';
import type { Project } from '@shared/types';
import { makeTask, makeLink, makeProject, type FixtureOverrides } from '../helpers/fixtures';

const NOW = '2026-06-09T12:00:00.000Z';
const FUTURE = '2026-12-31T00:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';
// due_date is a UTC instant (Decision 4); the due window compares instants
// against NOW, not calendar days — see shared/readiness.ts.
const DUE_SOON = '2026-06-09T18:00:00.000Z'; // 6h after NOW, within the next 24h

describe('isDeferred', () => {
  test('someday → true regardless of defer_until', () => {
    expect(isDeferred(makeTask({ defer_kind: 'someday', defer_until: null }), NOW)).toBe(true);
  });

  test('until with future defer_until → true', () => {
    expect(isDeferred(makeTask({ defer_kind: 'until', defer_until: FUTURE }), NOW)).toBe(true);
  });

  test('until with past defer_until → false', () => {
    expect(isDeferred(makeTask({ defer_kind: 'until', defer_until: PAST }), NOW)).toBe(false);
  });

  test('expired earlier the same day → false', () => {
    const deferUntil = '2026-06-09T09:00:00.000Z'; // 09:00, nowIso is 12:00
    expect(isDeferred(makeTask({ defer_kind: 'until', defer_until: deferUntil }), NOW)).toBe(false);
  });

  test('none with stale defer_until → false', () => {
    expect(isDeferred(makeTask({ defer_kind: 'none', defer_until: PAST }), NOW)).toBe(false);
  });
});

describe('isFocused', () => {
  test('focused_until in future → true', () => {
    expect(isFocused(makeTask({ focused_until: FUTURE }), NOW)).toBe(true);
  });

  test('focused_until in past → false', () => {
    expect(isFocused(makeTask({ focused_until: PAST }), NOW)).toBe(false);
  });

  test('null focused_until → false', () => {
    expect(isFocused(makeTask({ focused_until: null }), NOW)).toBe(false);
  });

  test('expired earlier the same day → false', () => {
    const focusedUntil = '2026-06-09T09:00:00.000Z';
    expect(isFocused(makeTask({ focused_until: focusedUntil }), NOW)).toBe(false);
  });
});

describe('hasActiveBlocker', () => {
  test('pending blocker → true', () => {
    const task = makeTask({ id: 't_target' });
    const blocker = makeTask({ id: 't_blocker', status: 'pending' });
    const link = makeLink({ from_task_id: 't_blocker', to_task_id: 't_target', link_type: 'blocks' });
    expect(hasActiveBlocker(task, [link], [task, blocker])).toBe(true);
  });

  test('done blocker → false', () => {
    const task = makeTask({ id: 't_target' });
    const blocker = makeTask({ id: 't_blocker', status: 'done' });
    const link = makeLink({ from_task_id: 't_blocker', to_task_id: 't_target', link_type: 'blocks' });
    expect(hasActiveBlocker(task, [link], [task, blocker])).toBe(false);
  });

  test('related links are ignored', () => {
    const task = makeTask({ id: 't_target' });
    const other = makeTask({ id: 't_other', status: 'pending' });
    const link = makeLink({ from_task_id: 't_other', to_task_id: 't_target', link_type: 'related' });
    expect(hasActiveBlocker(task, [link], [task, other])).toBe(false);
  });

  test('blocker missing from task list → false', () => {
    const task = makeTask({ id: 't_target' });
    const link = makeLink({ from_task_id: 't_ghost', to_task_id: 't_target', link_type: 'blocks' });
    expect(hasActiveBlocker(task, [link], [task])).toBe(false);
  });
});

describe('hasDoneAncestor & effectiveDates', () => {
  test('hasDoneAncestor detects completed parent or grandparent', () => {
    const grand = makeTask({ id: 't_grand', status: 'done' });
    const parent = makeTask({ id: 't_parent', parent_id: 't_grand', status: 'pending' });
    const child = makeTask({ id: 't_child', parent_id: 't_parent', status: 'pending' });
    const all = [grand, parent, child];
    const index = createReadinessIndex(all);
    expect(hasDoneAncestor(grand, all)).toBe(false);
    expect(hasDoneAncestor(parent, all)).toBe(true);
    expect(hasDoneAncestor(child, all)).toBe(true);
    expect(hasDoneAncestor(child, index)).toBe(true);
  });

  test('effectiveDates inherits latest available_from, earliest deadline, and flags empty windows', () => {
    const parent = makeTask({
      id: 't_parent',
      available_from: '{"kind":"instant","at":"2026-06-20T09:00:00Z","timezone":"UTC"}',
      deadline: '{"kind":"instant","at":"2026-06-15T17:00:00Z","timezone":"UTC"}',
    });
    const child = makeTask({
      id: 't_child',
      parent_id: 't_parent',
      available_from: '{"kind":"instant","at":"2026-06-10T09:00:00Z","timezone":"UTC"}',
      deadline: '{"kind":"instant","at":"2026-06-25T17:00:00Z","timezone":"UTC"}',
    });
    const eff = effectiveDates(child, [parent, child]);
    expect(eff.availableFrom).toEqual({ at: '2026-06-20T09:00:00Z', sourceId: 't_parent' });
    expect(eff.deadline).toEqual({ at: '2026-06-15T17:00:00Z', sourceId: 't_parent' });
    expect(eff.windowEmpty).toBe(true);
  });
});

describe('isReady', () => {
  test('pending, not deferred, not blocked → true', () => {
    const task = makeTask();
    expect(isReady(task, [], [], NOW)).toBe(true);
  });

  test('done status → false', () => {
    expect(isReady(makeTask({ status: 'done' }), [], [], NOW)).toBe(false);
  });

  test('deferred → false', () => {
    expect(isReady(makeTask({ defer_kind: 'someday' }), [], [], NOW)).toBe(false);
  });

  test('active blocker → false', () => {
    const task = makeTask({ id: 't_target' });
    const blocker = makeTask({ id: 't_blocker', status: 'pending' });
    const link = makeLink({ from_task_id: 't_blocker', to_task_id: 't_target', link_type: 'blocks' });
    expect(isReady(task, [link], [task, blocker], NOW)).toBe(false);
  });
});

describe('readinessScore', () => {
  test('done → 0', () => {
    expect(readinessScore(makeTask({ status: 'done' }), NOW)).toBe(0);
  });

  test('active blocker → 5', () => {
    const task = makeTask({ id: 't_target' });
    const blocker = makeTask({ id: 't_blocker', status: 'pending' });
    const link = makeLink({ from_task_id: 't_blocker', to_task_id: 't_target', link_type: 'blocks' });
    expect(readinessScore(task, NOW, [link], [task, blocker])).toBe(5);
  });

  test('kickoff_note adds 20 to base', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const withKickoff = readinessScore(makeTask({ kickoff_note: 'kick', updated_at: old }), NOW);
    expect(withKickoff - base).toBe(20);
  });

  test('session_log adds 15 to base', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const withLog = readinessScore(makeTask({ session_log: 'log', updated_at: old }), NOW);
    expect(withLog - base).toBe(15);
  });

  test('focused adds 12 to base', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const withFocus = readinessScore(makeTask({ focused_until: FUTURE, updated_at: old }), NOW);
    expect(withFocus - base).toBe(12);
  });

  test('updated within 14 days adds 8', () => {
    const recent = '2026-06-08T00:00:00.000Z'; // 1 day ago
    const old = '2025-01-01T00:00:00.000Z';
    const withRecent = readinessScore(makeTask({ updated_at: recent }), NOW);
    const withOld = readinessScore(makeTask({ updated_at: old }), NOW);
    expect(withRecent - withOld).toBe(8);
  });

  test('overdue due_date adds 10', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const overdue = readinessScore(makeTask({ due_date: '2026-06-01T12:00:00Z', updated_at: old }), NOW);
    expect(overdue - base).toBe(10);
  });

  test('due within the next 24h adds 7', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const dueSoon = readinessScore(makeTask({ due_date: DUE_SOON, updated_at: old }), NOW);
    expect(dueSoon - base).toBe(7);
  });

  test('due within 7 days adds 3', () => {
    const old = '2025-01-01T00:00:00.000Z';
    const base = readinessScore(makeTask({ updated_at: old }), NOW);
    const soon = readinessScore(makeTask({ due_date: '2026-06-15T12:00:00Z', updated_at: old }), NOW);
    expect(soon - base).toBe(3);
  });

  test('score is always ≥ 0 and ≤ 77 (including overdue deadline)', () => {
    const recent = '2026-06-09T10:00:00.000Z';
    const old = '2025-01-01T00:00:00.000Z';
    fc.assert(
      fc.property(
        fc.record({
          kickoff_note: fc.option(fc.string(), { nil: null }),
          session_log: fc.option(fc.string(), { nil: null }),
          due_date: fc.option(
            fc.constantFrom('2026-06-01T12:00:00Z', DUE_SOON, '2026-06-15T12:00:00Z', '2026-12-31T12:00:00Z'),
            { nil: null },
          ),
          deadline: fc.option(
            fc.constantFrom(
              '{"kind":"instant","at":"2026-06-01T12:00:00Z","timezone":"UTC"}',
              '{"kind":"instant","at":"2026-06-09T18:00:00Z","timezone":"UTC"}',
            ),
            { nil: null },
          ),
          focused_until: fc.option(fc.constantFrom(FUTURE, PAST), { nil: null }),
          updated_at: fc.constantFrom(recent, old),
        }),
        (fields) => {
          const task = makeTask({ ...fields, status: 'pending' });
          const score = readinessScore(task, NOW);
          return score >= 0 && score <= 77;
        },
      ),
    );
  });
});

interface ParityCase {
  name: string;
  projects?: FixtureOverrides<Project>[];
  tasks: Array<Partial<ReturnType<typeof makeTask>> & { id: string }>;
  links: Array<{ from_task_id: string; to_task_id: string; link_type: 'blocks' | 'related' }>;
  target: string;
  ready: boolean;
  reasons: string[];
  score: number;
}
const paritySpec = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../shared/readiness-parity-cases.json'), 'utf8'),
) as { now: string; cases: ParityCase[] };

describe('shared readiness parity cases (also indexed)', () => {
  test.each(paritySpec.cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const tasks = c.tasks.map(t => makeTask(t));
    const links = c.links.map(l => makeLink(l));
    const target = tasks.find(t => t.id === c.target)!;
    const projects = (c.projects ?? []).map(p => makeProject(p));
    const index = createReadinessIndex(tasks, links, projects);

    const r = readiness(target, links, tasks, paritySpec.now, projects);
    const ri = readinessIndexed(target, index, paritySpec.now);
    expect(ri).toEqual(r);
    expect(r.ready).toBe(c.ready);
    expect(isReadyIndexed(target, index, paritySpec.now)).toBe(c.ready);
    expect(r.reasons.map(reason => reason.code)).toEqual(c.reasons);

    const score = readinessScore(target, paritySpec.now, links, tasks, projects);
    const indexedScore = readinessScoreIndexed(target, paritySpec.now, index);
    expect(indexedScore).toBe(score);
    expect(score).toBe(c.score);
  });
});
