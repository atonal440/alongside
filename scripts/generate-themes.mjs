#!/usr/bin/env node
/**
 * Generates both `shared/theme.ts` (PWA/shared) and `app/.../ui/theme/Palettes.kt` (Android)
 * from `shared/palettes.json`.
 *
 * Usage:
 *   node scripts/generate-themes.mjs          # write generated files
 *   node scripts/generate-themes.mjs --check  # exit 1 if either generated file is stale
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_PATH = path.join(ROOT, 'shared/palettes.json');
const TS_OUT_PATH = path.join(ROOT, 'shared/theme.ts');
const KT_OUT_PATH = path.join(ROOT, 'app/app/src/main/java/com/atonal440/alongside/ui/theme/Palettes.kt');

/** Android AlongsideColors field name -> canonical palettes.json token key. */
const KT_COLOR_FIELDS = [
  ['ink', 'ink'],
  ['ground', 'ground'],
  ['surface', 'surface'],
  ['card', 'card'],
  ['muted', 'muted'],
  ['line', 'line'],
  ['soft', 'soft'],
  ['surfaceHigh', 'surfaceHigh'],
  ['nav', 'nav'],
  ['navPill', 'navPill'],
  ['lavender', 'lavender'],
  ['focusBg', 'focusBg'],
  ['focusAccent', 'focusAccent'],
  ['peach', 'accent'],
  ['onPeach', 'onAccent'],
  ['peachContainer', 'accentC'],
  ['onPeachContainer', 'onAccentC'],
  ['lime', 'good'],
  ['limeContainer', 'goodC'],
  ['onLimeContainer', 'onGoodC'],
  ['urgentBg', 'urgBg'],
  ['urgentFg', 'urgFg'],
  ['planBg', 'planBg'],
  ['planFg', 'planFg'],
  ['segOff', 'segOff'],
  ['divider', 'divider'],
  ['chipOnBg', 'chipOnBg'],
  ['chipOnFg', 'chipOnFg'],
  ['noteBg', 'nav'],
  ['noteFg', 'onNav'],
  ['noteAccent', 'noteAccent'],
  ['noteMuted', 'onNavMuted'],
  ['noteRule', 'noteRule'],
  ['scrim', 'scrim'],
];

function argbLiteral(hex) {
  if (/^#[0-9A-F]{6}$/.test(hex)) return `0xFF${hex.slice(1)}`;
  if (/^#[0-9A-F]{8}$/.test(hex)) return `0x${hex.slice(7)}${hex.slice(1, 7)}`;
  throw new Error(`Invalid hex color: ${hex}`);
}

export function renderThemeTs(spec) {
  const { keys, week, palettes } = spec;
  const formatColors = (colors) =>
    `{ ${keys.map((k) => `${k}: '${colors[k]}'`).join(', ')} }`;

  const blocks = palettes.map((p) => [
    '  {',
    `    id: '${p.id}',`,
    `    name: '${p.name}',`,
    `    light: ${formatColors(p.light)},`,
    `    dark: ${formatColors(p.dark)},`,
    `    icon: { bg: '${p.icon.bg}', ink: '${p.icon.ink}', accent: '${p.icon.accent}' },`,
    '  },',
  ].join('\n'));

  return [
    '// GENERATED FILE — do not edit by hand.',
    '// Edit shared/palettes.json and run `npm run themes:generate`.',
    '// Colors are #RRGGBB, except scrim which is #RRGGBBAA.',
    `export const THEME_KEYS = ${JSON.stringify(keys)} as const;`,
    'export type ThemeKey = typeof THEME_KEYS[number];',
    'export type ThemeColors = Record<ThemeKey, string>;',
    'export interface ThemePalette {',
    '  readonly id: string;',
    '  readonly name: string;',
    '  readonly light: ThemeColors;',
    '  readonly dark: ThemeColors;',
    '  /** Launcher icon and in-app mark colors (same in light and dark). */',
    '  readonly icon: { readonly bg: string; readonly ink: string; readonly accent: string };',
    '}',
    'export const THEME_PALETTES: readonly ThemePalette[] = [',
    ...blocks,
    '];',
    '',
    '/** Palette ids for Monday through Sunday. */',
    `export const DEFAULT_WEEK: readonly string[] = ${JSON.stringify(week)};`,
    '',
  ].join('\n');
}

export function renderPalettesKt(spec) {
  const { week, palettes } = spec;
  const formatMode = (colors, isDark) => [
    '        AlongsideColors(',
    ...KT_COLOR_FIELDS.map(([ktKey, tsKey]) => `            ${ktKey} = Color(${argbLiteral(colors[tsKey])}),`),
    `            isDark = ${isDark},`,
    '        )',
  ].join('\n');

  const blocks = palettes.map((p) => [
    `    val ${p.id} = ThemePalette(`,
    `        id = "${p.id}",`,
    `        name = "${p.name}",`,
    `        light = ${formatMode(p.light, false).trimStart()},`,
    `        dark = ${formatMode(p.dark, true).trimStart()},`,
    `        iconBg = Color(${argbLiteral(p.icon.bg)}),`,
    `        iconInk = Color(${argbLiteral(p.icon.ink)}),`,
    `        iconAccent = Color(${argbLiteral(p.icon.accent)}),`,
    '    )',
  ].join('\n'));

  const ids = palettes.map((p) => p.id);

  return [
    'package com.atonal440.alongside.ui.theme',
    '',
    'import androidx.compose.ui.graphics.Color',
    '',
    '// GENERATED FILE — do not edit by hand.',
    '// Edit shared/palettes.json and run `npm run themes:generate`.',
    '',
    '/** One selectable scheme: a light and a dark set of [AlongsideColors], plus the launcher icon colors. */',
    'class ThemePalette(',
    '    val id: String,',
    '    val name: String,',
    '    val light: AlongsideColors,',
    '    val dark: AlongsideColors,',
    '    val iconBg: Color,',
    '    val iconInk: Color,',
    '    val iconAccent: Color,',
    ') {',
    '    fun colors(dark: Boolean) = if (dark) this.dark else light',
    '}',
    '',
    'object Palettes {',
    blocks.join('\n\n'),
    '',
    `    val all: List<ThemePalette> = listOf(${ids.join(', ')})`,
    `    val default: ThemePalette = ${ids[0]}`,
    '',
    '    /** Palette ids for Monday through Sunday. */',
    `    val defaultWeek: List<String> = listOf(${week.map((id) => `"${id}"`).join(', ')})`,
    '',
    '    fun byId(id: String?): ThemePalette = all.firstOrNull { it.id == id } ?: default',
    '}',
    '',
  ].join('\n');
}

export function loadPalettesSpec() {
  return JSON.parse(fs.readFileSync(SOURCE_PATH, 'utf8'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const spec = loadPalettesSpec();
  const outputs = [
    [TS_OUT_PATH, renderThemeTs(spec)],
    [KT_OUT_PATH, renderPalettesKt(spec)],
  ];
  if (check) {
    const stale = outputs.filter(([p, content]) => !fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== content);
    if (stale.length > 0) {
      console.error('Generated theme files are out of date; run `npm run themes:generate`:');
      for (const [p] of stale) console.error(`  - ${path.relative(ROOT, p)}`);
      process.exit(1);
    }
    console.log('Generated theme files are up to date.');
  } else {
    for (const [p, content] of outputs) {
      fs.writeFileSync(p, content);
      console.log(`Wrote ${path.relative(ROOT, p)}`);
    }
  }
}
