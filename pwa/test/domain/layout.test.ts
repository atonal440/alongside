import { describe, expect, test } from 'vitest';
import { nextLayout, parseLayout } from '../../src/domain/layout';

describe('layout preference', () => {
  test('reads a saved layout and falls back to the outline for anything else', () => {
    expect(parseLayout('columns')).toBe('columns');
    expect(parseLayout('kanban')).toBe('outline');
    expect(parseLayout(null)).toBe('outline');
  });

  test('cycles through the three layouts', () => {
    expect(nextLayout('outline')).toBe('columns');
    expect(nextLayout('columns')).toBe('timeline');
    expect(nextLayout('timeline')).toBe('outline');
  });
});
