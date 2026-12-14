import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Result } from '@shared/result';
import { findBlocksCycle, taskLinkFromParts, type TaskLinkDomain } from '../../src/domain/link';

function expectOk<T, E>(result: Result<T, E>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Expected ok result.');
  return result.value;
}

describe('task link domain parsing', () => {
  it('parses task-link inputs into branded domain values', () => {
    const link = expectOk(taskLinkFromParts('t_from1', 't_to222', 'blocks'));

    expect(link).toEqual({
      from: 't_from1',
      to: 't_to222',
      linkType: 'blocks',
    });
    expectTypeOf(link).toMatchTypeOf<TaskLinkDomain>();
  });

  it('reports field-specific validation errors', () => {
    const result = taskLinkFromParts('bad', 'also_bad', 'depends');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: ['from_task_id'] }),
        expect.objectContaining({ path: ['to_task_id'] }),
        expect.objectContaining({ path: ['link_type'] }),
      ]));
    }
  });
});

describe('blocks graph helpers', () => {
  it('detects cycles among blocks links and ignores related links', () => {
    const cycle = findBlocksCycle([
      { from_task_id: 't_one11', to_task_id: 't_two22', link_type: 'blocks' },
      { from_task_id: 't_two22', to_task_id: 't_thr33', link_type: 'blocks' },
      { from_task_id: 't_thr33', to_task_id: 't_one11', link_type: 'blocks' },
      { from_task_id: 't_four4', to_task_id: 't_one11', link_type: 'related' },
    ]);

    expect(cycle).toEqual(['t_one11', 't_two22', 't_thr33', 't_one11']);
  });
});
