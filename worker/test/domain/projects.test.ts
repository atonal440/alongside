import { describe, expect, it } from 'vitest';
import { subtreeIds } from '@shared/hierarchy';
import { compareSiblings, projectFacts, projectPath } from '@shared/projects';
import type { Project, Task } from '@shared/types';

const node = (id: string, parent_id: string | null = null, extra: Partial<Project> = {}) =>
  ({ id, parent_id, position: null, title: id, created_at: '2026-10-01T00:00:00Z', ...extra }) as Project;
const ids = (rows: readonly Project[]) => rows.map(row => row.id as string);

describe('project tree', () => {
  const tree = [node('p_c', 'p_b'), node('p_a'), node('p_b', 'p_a'), node('p_other')];

  it('covers a project and everything under it', () => {
    expect([...subtreeIds(tree, 'p_a')].sort()).toEqual(['p_a', 'p_b', 'p_c']);
    expect([...subtreeIds(tree, 'p_c')]).toEqual(['p_c']);
    expect([...subtreeIds(tree, 'p_missing')]).toEqual(['p_missing']);
  });

  it('gives the path from the top down', () => {
    expect(ids(projectPath(tree, 'p_c'))).toEqual(['p_a', 'p_b', 'p_c']);
    expect(projectPath(tree, 'p_missing')).toEqual([]);
    expect(ids(projectPath([node('p_x', 'p_gone')], 'p_x'))).toEqual(['p_x']);
  });

  it('ends on stored loops', () => {
    const loop = [node('p_a', 'p_b'), node('p_b', 'p_a')];
    expect([...subtreeIds(loop, 'p_a')]).toEqual(['p_a', 'p_b']);
    expect(ids(projectPath(loop, 'p_a'))).toEqual(['p_b', 'p_a']);
  });

  it('orders siblings by position, then age', () => {
    const rows = [node('p_new', null, { created_at: '2026-10-02T00:00:00Z' }), node('p_old'), node('p_two', null, { position: 2 }), node('p_one', null, { position: 1 })];
    expect(ids(rows.sort(compareSiblings))).toEqual(['p_one', 'p_two', 'p_old', 'p_new']);
  });
});

describe('projectFacts', () => {
  // 20:00 on the 9th in a zone five hours behind UTC.
  const clock = { now: '2026-10-10T01:00:00Z', dayOf: (instant: string) => new Date(Date.parse(instant) - 5 * 3_600_000).toISOString().slice(0, 10) };
  const task = (extra: Partial<Task>) => ({ status: 'pending', due_date: null, due_all_day: null, deadline: null, updated_at: '2026-10-01T00:00:00Z', ...extra }) as Task;
  const deadline = (date: string) => JSON.stringify({ kind: 'date', date, timezone: 'Etc/GMT+5' }) as Task['deadline'];
  const due = (due_date: string, due_all_day: boolean | null = true) => task({ due_date: due_date as Task['due_date'], due_all_day });

  it('counts an all-day date as overdue only once its day is over', () => {
    expect(projectFacts([due('2026-10-09T12:00:00Z')], clock)).toMatchObject({ overdue: 0, next_date: '2026-10-09' });
    expect(projectFacts([due('2026-10-08T12:00:00Z', null)], clock)).toMatchObject({ overdue: 1, next_date: null });
  });

  it('keeps an all-day date on its own day far east of UTC', () => {
    const auckland = { now: '2026-10-08T20:00:00Z', dayOf: (instant: string) => new Date(Date.parse(instant) + 13 * 3_600_000).toISOString().slice(0, 10) };
    expect(projectFacts([due('2026-10-09T12:00:00Z')], auckland)).toMatchObject({ overdue: 0, next_date: '2026-10-09' });
  });

  it('counts a timed date as overdue when its time passes, on a day that is still today', () => {
    expect(projectFacts([due('2026-10-10T00:59:00Z', false)], clock)).toMatchObject({ overdue: 1, next_date: '2026-10-09' });
  });

  it('counts a passed deadline once, and takes the next date from either date', () => {
    expect(projectFacts([{ ...due('2026-10-12T12:00:00Z'), deadline: deadline('2026-10-08') }], clock)).toMatchObject({ overdue: 1, next_date: '2026-10-12' });
    expect(projectFacts([{ ...due('2026-10-12T12:00:00Z'), deadline: deadline('2026-10-11') }], clock)).toMatchObject({ overdue: 0, next_date: '2026-10-11' });
  });

  it('leaves finished tasks out of everything but the done count and last activity', () => {
    expect(projectFacts([task({}), { ...due('2026-10-01T12:00:00Z'), status: 'done', updated_at: '2026-10-05T00:00:00Z' as Task['updated_at'] }], clock))
      .toEqual({ open: 1, done: 1, overdue: 0, undated: 1, next_date: null, last_activity: '2026-10-05T00:00:00Z' });
    expect(projectFacts([], clock).last_activity).toBeNull();
    expect(projectFacts([task({ id: 't_a' as Task['id'] }), task({ id: 't_b' as Task['id'], parent_id: 't_a' as Task['id'] })], clock)).toMatchObject({ open: 2, undated: 1 });
  });
});
