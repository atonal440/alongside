import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
// Everything after the token blocks at the top of index.css, plus the layouts.
const index = read('index.css');
const rules = index.slice(index.indexOf('html, body, #root')) + read('layouts.css');

describe('stylesheets', () => {
  test('use color tokens, so a palette reaches everything', () => {
    expect(rules.match(/#[0-9a-f]{3,8}(?=[;,)\s])|rgba?\(|hsla?\(/gi) ?? []).toEqual([]);
  });

  test('take text sizes from the type scale', () => {
    expect(rules.match(/font-size: (?!var\(--text-)[^;]*(px|rem);/g) ?? []).toEqual([]);
  });

  test('only use tokens that exist', () => {
    const defined = new Set([...index.matchAll(/^\s*(--[\w-]+):/gm)].map(m => m[1]));
    const used = new Set([...rules.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]));
    expect([...used].filter(name => !defined.has(name))).toEqual([]);
  });
});
