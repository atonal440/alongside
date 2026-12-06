import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { localClock, parseQuickAdd } from '../../src/quickadd/parse';

// Needs the compiled Kotlin parser: `npm run build:quickadd` (JDK 17+).
const spec = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../app/app/src/test/resources/quickadd-parse-cases.json'), 'utf8'),
) as { now: string; cases: Array<{ in: string; now?: string; date: string | null; time: string | null; recurrence: string | null; rest: string }> };

describe('quick-add parser (Kotlin, compiled to JS)', () => {
  it('passes the shared spec through the PWA wrapper', async () => {
    const failures: string[] = [];
    for (const c of spec.cases) {
      const p = await parseQuickAdd(c.in, c.now ?? spec.now);
      const actual = [p.date, p.time, p.recurrence, p.rest];
      const expected = [c.date ?? null, c.time ?? null, c.recurrence ?? null, c.rest ?? null];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${c.in}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    }
    expect(failures).toEqual([]);
  });

  it('resolves relative dates against the clock it is given', async () => {
    const p = await parseQuickAdd('call mom tomorrow at 5pm', '2026-12-05T21:46');
    expect(p).toMatchObject({ date: '2026-12-06', time: '17:00', rest: 'call mom' });
  });

  it('formats the browser clock as a local wall-clock string', () => {
    expect(localClock(new Date(2026, 11, 5, 9, 4))).toBe('2026-12-05T09:04');
  });
});
