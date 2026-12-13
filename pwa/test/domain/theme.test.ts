import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_WEEK, THEME_KEYS, THEME_PALETTES } from '@shared/theme';
import { DEFAULT_THEME, cssVariables, isDarkFor, paletteFor, parseThemePrefs, weekdayIndex } from '../../src/domain/theme';

describe('theme prefs', () => {
  it('starts on the weekly cycle that follows the system', () => {
    expect(parseThemePrefs(null)).toEqual(DEFAULT_THEME);
  });

  it('repairs unknown or malformed saved values', () => {
    expect(parseThemePrefs('not json')).toEqual(DEFAULT_THEME);
    const repaired = parseThemePrefs(JSON.stringify({ mode: 'sepia', scheme: 'fixed', fixed: 'nope', week: ['moss', 7, 'tide'] }));
    expect(repaired.mode).toBe('system');
    expect(repaired.scheme).toBe('fixed');
    expect(repaired.fixed).toBe('lavender');
    expect(repaired.week).toEqual(['moss', DEFAULT_WEEK[1], 'tide', DEFAULT_WEEK[3], DEFAULT_WEEK[4], DEFAULT_WEEK[5], DEFAULT_WEEK[6]]);
  });

  it('picks the palette for the weekday, Monday first', () => {
    const monday = new Date(2026, 11, 7, 9);
    const sunday = new Date(2026, 11, 13, 9);
    expect(weekdayIndex(monday)).toBe(0);
    expect(weekdayIndex(sunday)).toBe(6);
    expect(paletteFor(DEFAULT_THEME, monday).id).toBe('sky');
    expect(paletteFor(DEFAULT_THEME, sunday).id).toBe('lavender');
  });

  it('uses one palette every day when fixed', () => {
    const prefs = { ...DEFAULT_THEME, scheme: 'fixed' as const, fixed: 'moss' };
    expect(paletteFor(prefs, new Date(2026, 11, 7)).id).toBe('moss');
    expect(paletteFor(prefs, new Date(2026, 11, 12)).id).toBe('moss');
  });

  it('follows the system only in system mode', () => {
    expect(isDarkFor('system', true)).toBe(true);
    expect(isDarkFor('system', false)).toBe(false);
    expect(isDarkFor('light', true)).toBe(false);
    expect(isDarkFor('dark', false)).toBe(true);
  });
});

describe('palettes', () => {
  it('has all seven, each complete in light and dark', () => {
    expect(THEME_PALETTES).toHaveLength(7);
    expect(new Set(THEME_PALETTES.map(p => p.id)).size).toBe(7);
    for (const p of THEME_PALETTES) {
      for (const colors of [p.light, p.dark]) {
        for (const key of THEME_KEYS) expect(colors[key]).toMatch(key === 'scrim' ? /^#[0-9A-F]{8}$/ : /^#[0-9A-F]{6}$/);
      }
    }
    for (const id of DEFAULT_WEEK) expect(THEME_PALETTES.some(p => p.id === id)).toBe(true);
  });

  it('produces a CSS variable for every color', () => {
    const vars = cssVariables(THEME_PALETTES[0]!.light, false);
    for (const name of ['--ink', '--ground', '--peach', '--lime', '--nav-pill', '--surface-high', '--scrim', '--shadow-2']) expect(vars[name]).toBeTruthy();
    expect(vars['--ground']).toBe('#F4F2FB');
  });

  it('matches the Android copy', () => {
    const kotlin = readFileSync(new URL('../../../app/app/src/main/java/com/atonal440/alongside/ui/theme/Palettes.kt', import.meta.url), 'utf8');
    const argb = (hex: string) => (hex.length === 9 ? `0x${hex.slice(7)}${hex.slice(1, 7)}` : `0xFF${hex.slice(1)}`);
    for (const p of THEME_PALETTES) {
      const start = kotlin.indexOf(`val ${p.id} = ThemePalette(`);
      expect(start, `${p.id} is in Palettes.kt`).toBeGreaterThanOrEqual(0);
      const block = kotlin.slice(start, kotlin.indexOf('\n    )\n', start));
      const compared = (c: Record<string, string>) => Object.entries(c).filter(([key]) => key !== 'danger').map(([, v]) => v);
      for (const color of [...compared(p.light), ...compared(p.dark), ...Object.values(p.icon)]) {
        // The PWA's danger color has no Android twin (the Material error role is set separately there).
        expect(block, `${p.id} ${color}`).toContain(argb(color));
      }
    }
    expect(kotlin).toContain(`listOf(${DEFAULT_WEEK.map(id => `"${id}"`).join(', ')})`);
  });
});

describe('icon', () => {
  it('draws the mark in each palette\'s colors', async () => {
    const { iconSvg } = await import('../../src/domain/theme');
    for (const p of THEME_PALETTES) {
      const svg = iconSvg(p);
      expect(svg).toContain(p.icon.bg);
      expect(svg).toContain(p.icon.ink);
      expect(svg).toContain(p.icon.accent);
    }
  });
});
