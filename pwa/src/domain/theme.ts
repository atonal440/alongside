import { DEFAULT_WEEK, THEME_PALETTES, type ThemeColors, type ThemeKey, type ThemePalette } from '@shared/theme';

/** How light or dark to be, and which palette. Kept per device in localStorage; nothing syncs. */
export type ThemeMode = 'light' | 'dark' | 'system';
export type ThemeScheme = 'cycle' | 'fixed';

export interface ThemePrefs {
  mode: ThemeMode;
  scheme: ThemeScheme;
  /** The palette used when scheme is "fixed". */
  fixed: string;
  /** Palette ids for Monday through Sunday, used when scheme is "cycle". */
  week: string[];
}

export const THEME_STORAGE_KEY = 'alongside_theme';
export const THEME_CHANGED_EVENT = 'alongside-theme-changed';
/** The CSS variables last applied, replayed by the inline script in index.html. */
export const THEME_APPLIED_KEY = 'alongside_theme_applied';

export const DEFAULT_THEME: ThemePrefs = { mode: 'system', scheme: 'cycle', fixed: 'lavender', week: [...DEFAULT_WEEK] };

export function paletteById(id: string | undefined): ThemePalette {
  return THEME_PALETTES.find(p => p.id === id) ?? (THEME_PALETTES[0] as ThemePalette);
}

function knownId(value: unknown): string | null {
  return typeof value === 'string' && THEME_PALETTES.some(p => p.id === value) ? value : null;
}

/** Reads saved prefs, repairing anything missing or unknown with the defaults. */
export function parseThemePrefs(raw: string | null): ThemePrefs {
  if (!raw) return { ...DEFAULT_THEME, week: [...DEFAULT_WEEK] };
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { ...DEFAULT_THEME, week: [...DEFAULT_WEEK] }; }
  const o = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const week = DEFAULT_WEEK.map((fallback, i) => knownId(Array.isArray(o.week) ? o.week[i] : null) ?? fallback);
  return {
    mode: o.mode === 'light' || o.mode === 'dark' || o.mode === 'system' ? o.mode : DEFAULT_THEME.mode,
    scheme: o.scheme === 'fixed' || o.scheme === 'cycle' ? o.scheme : DEFAULT_THEME.scheme,
    fixed: knownId(o.fixed) ?? DEFAULT_THEME.fixed,
    week,
  };
}

export function loadThemePrefs(): ThemePrefs {
  try { return parseThemePrefs(localStorage.getItem(THEME_STORAGE_KEY)); } catch { return parseThemePrefs(null); }
}

export function saveThemePrefs(prefs: ThemePrefs): void {
  try { localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(prefs)); } catch { /* private mode: the change still applies for this session */ }
  window.dispatchEvent(new Event(THEME_CHANGED_EVENT));
}

/** Monday is 0, matching the week array. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

export function paletteFor(prefs: ThemePrefs, date: Date): ThemePalette {
  return paletteById(prefs.scheme === 'fixed' ? prefs.fixed : prefs.week[weekdayIndex(date)]);
}

export function isDarkFor(mode: ThemeMode, systemDark: boolean): boolean {
  return mode === 'system' ? systemDark : mode === 'dark';
}

const CSS_VARS: Record<ThemeKey, string> = {
  ink: '--ink', ground: '--ground', surface: '--surface', card: '--card', muted: '--muted', line: '--line', soft: '--soft',
  surfaceHigh: '--surface-high', nav: '--nav', navPill: '--nav-pill', onNav: '--on-nav', onNavMuted: '--on-nav-muted',
  lavender: '--lavender', focusBg: '--focus-bg', focusAccent: '--focus-accent',
  accent: '--peach', onAccent: '--on-peach', accentC: '--peach-container', onAccentC: '--on-peach-container',
  good: '--lime', goodC: '--lime-container', onGoodC: '--on-lime-container',
  urgBg: '--urgent-bg', urgFg: '--urgent-fg', planBg: '--plan-bg', planFg: '--plan-fg',
  segOff: '--seg-off', divider: '--divider', chipOnBg: '--chip-on-bg', chipOnFg: '--chip-on-fg', noteAccent: '--note-accent', noteRule: '--note-rule',
  scrim: '--scrim', danger: '--danger',
};

function shadows(ink: string, dark: boolean): Record<string, string> {
  const r = parseInt(ink.slice(1, 3), 16), g = parseInt(ink.slice(3, 5), 16), b = parseInt(ink.slice(5, 7), 16);
  const c = (a: number) => (dark ? `rgba(0, 0, 0, ${a})` : `rgba(${r}, ${g}, ${b}, ${a})`);
  return dark
    ? { '--shadow-1': `0 1px 2px ${c(0.4)}`, '--shadow-2': `0 4px 14px ${c(0.35)}`, '--shadow-3': `0 14px 40px ${c(0.55)}` }
    : {
        '--shadow-1': `0 1px 2px ${c(0.08)}, 0 1px 3px ${c(0.06)}`,
        '--shadow-2': `0 4px 14px ${c(0.10)}, 0 1px 3px ${c(0.06)}`,
        '--shadow-3': `0 14px 40px ${c(0.20)}, 0 2px 8px ${c(0.10)}`,
      };
}

/** The CSS custom properties for one set of colors; index.css reads these. */
export function cssVariables(colors: ThemeColors, dark: boolean): Record<string, string> {
  const vars: Record<string, string> = { ...shadows(colors.ink, dark) };
  for (const key of Object.keys(CSS_VARS) as ThemeKey[]) vars[CSS_VARS[key]] = colors[key];
  return vars;
}

/** The Alongside mark as an SVG: two paths leaning together like the legs of an A, with a dot underneath. */
export function iconSvg(palette: ThemePalette): string {
  const { bg, ink, accent } = palette.icon;
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 108 108'><rect width='108' height='108' rx='26' fill='${bg}'/>`
    + `<g transform='translate(54 54) scale(.92) translate(-54 -59.5)' fill='none' stroke-linecap='round' stroke-width='10'>`
    + `<path d='M30 80C36 62 44 44 54 28' stroke='${ink}'/><path d='M78 80C72 62 64 44 54 28' stroke='${accent}'/>`
    + `<circle cx='54' cy='82' r='8' fill='${ink}' stroke='none'/></g></svg>`;
}

export function applyTheme(date: Date = new Date()): void {
  const prefs = loadThemePrefs();
  const palette = paletteFor(prefs, date);
  const dark = isDarkFor(prefs.mode, window.matchMedia('(prefers-color-scheme: dark)').matches);
  const colors = dark ? palette.dark : palette.light;
  const root = document.documentElement;
  const vars = cssVariables(colors, dark);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.style.colorScheme = dark ? 'dark' : 'light';
  // index.html replays this before first paint so a reload doesn't flash the stylesheet's defaults.
  try { localStorage.setItem(THEME_APPLIED_KEY, JSON.stringify({ vars, dark })); } catch { /* storage unavailable: first paint uses the defaults */ }
  root.dataset.palette = palette.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors.nav);
  document.querySelector('link[rel="icon"]')?.setAttribute('href', `data:image/svg+xml,${encodeURIComponent(iconSvg(palette))}`);
}

/** Applies the theme now and again whenever it could change: a setting, the system mode, midnight, or coming back to the tab. Returns a stop function. */
export function startThemeUpdates(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    timer = setTimeout(() => { applyTheme(); schedule(); }, midnight.getTime() - now.getTime());
  };
  const refresh = () => { applyTheme(); schedule(); };
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  refresh();
  media.addEventListener('change', refresh);
  window.addEventListener(THEME_CHANGED_EVENT, refresh);
  window.addEventListener('storage', refresh);
  const visible = () => { if (document.visibilityState === 'visible') refresh(); };
  document.addEventListener('visibilitychange', visible);
  return () => {
    clearTimeout(timer);
    media.removeEventListener('change', refresh);
    window.removeEventListener(THEME_CHANGED_EVENT, refresh);
    window.removeEventListener('storage', refresh);
    document.removeEventListener('visibilitychange', visible);
  };
}
