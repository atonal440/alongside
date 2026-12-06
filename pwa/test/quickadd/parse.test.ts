import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { localClock } from '../../src/quickadd/parse';

// Needs the compiled Kotlin parser: `npm run build:quickadd` (JDK 17+). Without it the suite is skipped so a plain
// `npm test` works on a fresh checkout; CI sets REQUIRE_QUICKADD=1 so a missing build fails there instead.
const built = existsSync(path.resolve(__dirname, '../../../quickadd/build/dist/js/productionLibrary/quickadd.mjs'));
if (!built && process.env.REQUIRE_QUICKADD) throw new Error('REQUIRE_QUICKADD is set but quickadd/ has not been built (npm run build:quickadd).');
const spec = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../app/app/src/test/resources/quickadd-parse-cases.json'), 'utf8'),
) as { now: string; cases: Array<{ in: string; now?: string; date: string | null; time: string | null; recurrence: string | null; rest: string }> };

describe.skipIf(!built)('quick-add parser (Kotlin, compiled to JS)', () => {
  const parseQuickAdd = (text: string, now: string) => import('../../src/quickadd/parse').then((m) => m.parseQuickAdd(text, now));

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

  it('feeds capture end to end: the real parser lifts out the time, the model is only asked about the rest', async () => {
    const { planCapture } = await import('../../src/quickadd/capture');
    const asked: string[] = [];
    const plan = await planCapture('call mom tomorrow at 5pm', {
      parse: parseQuickAdd,
      interpret: async rest => { asked.push(rest); return { title: 'Call Mom', notes: null, task_type: 'action' }; },
    }, new Date(2026, 11, 5, 21, 46));
    expect(asked).toEqual(['call mom']);
    expect(plan.ok && plan.value).toMatchObject({ title: 'Call Mom', dueAllDay: false });
    expect(plan.ok && new Date(plan.value.dueDate!).getTime()).toBe(new Date(2026, 11, 6, 17, 0).getTime());
  });

  it('formats the browser clock as a local wall-clock string', () => {
    expect(localClock(new Date(2026, 11, 5, 9, 4))).toBe('2026-12-05T09:04');
  });
});
