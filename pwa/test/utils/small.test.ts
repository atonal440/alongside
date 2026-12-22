import { describe, test, expect } from 'vitest';
import { genId } from '../../src/utils/genId';
import { buildBlocksMap, buildBlockedByMap } from '../../src/utils/linkMaps';
import { makeLink } from '../helpers/fixtures';


describe('genId', () => {
  test('default prefix produces t_xxxxx format', () => {
    expect(genId()).toMatch(/^t_[0-9A-Za-z_-]{5}$/);
  });

  test('custom prefix is honored', () => {
    expect(genId('p')).toMatch(/^p_[0-9A-Za-z_-]{5}$/);
  });

  test('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 100 }, () => genId()));
    expect(ids.size).toBe(100);
  });
});

describe('buildBlocksMap', () => {
  test('empty links → empty map', () => {
    expect(buildBlocksMap([])).toEqual({});
  });

  test('blocks link: from_task_id → Set containing to_task_id', () => {
    const link = makeLink({ from_task_id: 't_a', to_task_id: 't_b', link_type: 'blocks' });
    const map = buildBlocksMap([link]);
    expect(map['t_a']?.has('t_b')).toBe(true);
  });

  test('related links are excluded', () => {
    const link = makeLink({ from_task_id: 't_a', to_task_id: 't_b', link_type: 'related' });
    const map = buildBlocksMap([link]);
    expect(map['t_a']).toBeUndefined();
  });

  test('multiple targets for same source', () => {
    const l1 = makeLink({ from_task_id: 't_a', to_task_id: 't_b', link_type: 'blocks' });
    const l2 = makeLink({ from_task_id: 't_a', to_task_id: 't_c', link_type: 'blocks' });
    const map = buildBlocksMap([l1, l2]);
    expect(map['t_a']?.size).toBe(2);
  });
});

describe('buildBlockedByMap', () => {
  test('blocks link: to_task_id → Set containing from_task_id', () => {
    const link = makeLink({ from_task_id: 't_a', to_task_id: 't_b', link_type: 'blocks' });
    const map = buildBlockedByMap([link]);
    expect(map['t_b']?.has('t_a')).toBe(true);
  });

  test('related links are excluded', () => {
    const link = makeLink({ from_task_id: 't_a', to_task_id: 't_b', link_type: 'related' });
    const map = buildBlockedByMap([link]);
    expect(map['t_b']).toBeUndefined();
  });
});
