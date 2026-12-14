import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { localClock, parse } from '@shared/quickadd/parser';

interface Case { in: string; now?: string; date: string | null; time: string | null; recurrence: string | null; rest: string }
const spec = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/quickadd/quickadd-parse-cases.json'), 'utf8')) as { now: string; cases: Case[] };

describe('quick-add parser (shared spec, also run by the Android Kotlin parser)', () => {
  it('has a substantial spec', () => expect(spec.cases.length).toBeGreaterThan(100));

  it.each(spec.cases.map((c) => [c.in, c] as const))('%s', (_name, c) => {
    const p = parse(c.in, c.now ?? spec.now);
    expect([p.date, p.time, p.recurrence, p.rest]).toEqual([c.date ?? null, c.time ?? null, c.recurrence ?? null, c.rest ?? null]);
  });

  it('flags vague phrases approximate and precise ones not', () => {
    expect(parse('lunch tomorrow morning', spec.now).approx).toBe(true);
    expect(parse('lunch tomorrow at 9am', spec.now).approx).toBe(false);
    expect(parse('call at 5', spec.now).approx).toBe(true);
  });

  it('next means the following Monday-to-Sunday week and this is the upcoming one', () => {
    const wed = '2026-10-28T10:00';
    expect(parse('book flights next friday', wed).date).toBe('2026-11-06');
    expect(parse('book flights this friday', wed).date).toBe('2026-10-30');
    expect(parse('book flights friday', wed).date).toBe('2026-10-30');
    expect(parse('book flights wednesday', wed).date).toBe('2026-11-04');
  });

  it('clamps month arithmetic like a calendar', () => {
    expect(parse('call in 1 month', '2026-01-31T10:00').date).toBe('2026-02-28');
  });

  it('formats the browser clock as a local wall-clock string', () => {
    expect(localClock(new Date(2026, 11, 5, 9, 4))).toBe('2026-12-05T09:04');
  });
});
