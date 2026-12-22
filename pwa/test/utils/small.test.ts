import { describe, test, expect } from 'vitest';
import { genId } from '../../src/utils/genId';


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
