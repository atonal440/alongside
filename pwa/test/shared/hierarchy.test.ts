import { describe, expect, test } from 'vitest';
import { hierarchyProblems, MAX_TASK_DEPTH } from '@shared/hierarchy';

describe('hierarchyProblems', () => {
  test('accepts valid multi-level tree within the same project', () => {
    expect(hierarchyProblems([
      { id: 't_1', parent_id: null, project_id: 'p_1' },
      { id: 't_2', parent_id: 't_1', project_id: 'p_1' },
      { id: 't_3', parent_id: 't_2', project_id: 'p_1' },
    ])).toEqual([]);
  });

  test('reports self-parent, missing parent, and cross-project parent', () => {
    const problems = hierarchyProblems([
      { id: 't_self', parent_id: 't_self', project_id: null },
      { id: 't_missing', parent_id: 't_ghost', project_id: null },
      { id: 't_p1', parent_id: null, project_id: 'p_1' },
      { id: 't_cross', parent_id: 't_p1', project_id: 'p_2' },
    ]);
    expect(problems.map(p => p.index)).toEqual([0, 1, 3]);
    expect(problems[0]!.message).toMatch(/own parent/i);
    expect(problems[1]!.message).toMatch(/not a task/i);
    expect(problems[2]!.message).toMatch(/same project/i);
  });

  test('detects parent cycles', () => {
    const problems = hierarchyProblems([
      { id: 't_a', parent_id: 't_b', project_id: null },
      { id: 't_b', parent_id: 't_c', project_id: null },
      { id: 't_c', parent_id: 't_a', project_id: null },
    ]);
    expect(problems).toHaveLength(3);
    for (const p of problems) expect(p.message).toMatch(/loops back/i);
  });

  test('allows depth up to MAX_TASK_DEPTH and rejects MAX_TASK_DEPTH + 1', () => {
    const okChain = Array.from({ length: MAX_TASK_DEPTH }, (_, i) => ({
      id: `t_${i}`,
      parent_id: i === 0 ? null : `t_${i - 1}`,
      project_id: null,
    }));
    expect(hierarchyProblems(okChain)).toEqual([]);

    const tooDeep = [...okChain, { id: `t_${MAX_TASK_DEPTH}`, parent_id: `t_${MAX_TASK_DEPTH - 1}`, project_id: null }];
    const problems = hierarchyProblems(tooDeep);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.index).toBe(MAX_TASK_DEPTH);
    expect(problems[0]!.message).toContain(String(MAX_TASK_DEPTH));
  });
});
