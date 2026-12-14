// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useShortcuts } from '../../src/hooks/useShortcuts';

const press = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('useShortcuts', () => {
  it('runs a two-key sequence without firing another hook\'s bare shortcut on its second key', () => {
    const open = vi.fn();
    const routines = vi.fn();
    // The child (a view) registers first, as React runs child effects before the parent's.
    renderHook(() => useShortcuts([{ keys: 'o', run: open }]));
    renderHook(() => useShortcuts([{ keys: 'g o', run: routines }]));
    press('g');
    press('o');
    expect(routines).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    press('o');
    expect(open).toHaveBeenCalledTimes(1);
  });
});
