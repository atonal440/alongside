import { describe, expect, test } from 'vitest';
import { placeAt } from '../../src/domain/order';

const row = (id: string, position: number | null) => ({ id, position });

describe('placeAt', () => {
  test('writes only the moved row when there is room', () => {
    const rows = [row('a', 1), row('b', 2)];
    expect(placeAt(rows, 'x', 0)).toEqual([{ id: 'x', position: 0 }]);
    expect(placeAt(rows, 'x', 1)).toEqual([{ id: 'x', position: 1.5 }]);
    expect(placeAt(rows, 'x', 9)).toEqual([{ id: 'x', position: 3 }]);
    expect(placeAt([], 'x', 0)).toEqual([{ id: 'x', position: 1 }]);
  });

  test('numbers the unpositioned rows ahead of it, and leaves those behind it', () => {
    expect(placeAt([row('a', 5), row('b', null), row('c', null)], 'x', 2)).toEqual([{ id: 'b', position: 6 }, { id: 'x', position: 7, after: 'b' }]);
    expect(placeAt([row('a', null), row('b', null)], 'x', 0)).toEqual([{ id: 'x', position: 1 }]);
  });

  test('starts again from 1 when the numbers are too large to add to', () => {
    expect(placeAt([row('a', 1), row('b', 1e18), row('c', null)], 'x', 3).map(w => [w.id, w.position])).toEqual([['b', 2], ['c', 3], ['x', 4]]);
    expect(placeAt([row('a', 1e18), row('b', 1e18)], 'x', 1).map(w => [w.id, w.position])).toEqual([['a', 1], ['x', 2], ['b', 3]]);
  });

  test('moves up those behind when two neighbours leave no number between them, last first', () => {
    expect(placeAt([row('a', 1), row('b', 1), row('c', 3)], 'x', 1)).toEqual([{ id: 'c', position: 4 }, { id: 'b', position: 3, after: 'c' }, { id: 'x', position: 2, after: 'b' }]);
    expect(placeAt([row('a', 1), row('b', 1), row('c', 9)], 'x', 1)).toEqual([{ id: 'b', position: 3 }, { id: 'x', position: 2, after: 'b' }]);
  });
});
