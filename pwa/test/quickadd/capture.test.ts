import { describe, expect, it, vi } from 'vitest';
import { describeCapture, dueFromParse, planCapture, describeRoutine, readRepeat, type CaptureDeps } from '../../src/quickadd/capture';
import { browserZone } from '../../src/domain/routines';
import type { ProjectId, TagId } from '@shared/parse';
import type { QuickAddParse } from '@shared/quickadd/parser';

const NOW = new Date(2026, 11, 5, 21, 46); // Sat 5 Dec 2026, 9:46 PM in whatever zone the test runs in

const parsed = (over: Partial<QuickAddParse>): QuickAddParse => ({ date: null, time: null, recurrence: null, approx: false, rest: '', spans: [], ...over });

function deps(over: { parse?: QuickAddParse | Error; interpret?: CaptureDeps['interpret'] } = {}): CaptureDeps & { parseSpy: ReturnType<typeof vi.fn>; interpretSpy: ReturnType<typeof vi.fn> } {
  const parseSpy = vi.fn((_text: string, _now: string) => {
    if (over.parse instanceof Error) throw over.parse;
    return over.parse ?? parsed({});
  });
  const interpretSpy = vi.fn(over.interpret ?? (async () => null));
  return { parse: parseSpy, interpret: interpretSpy, parseSpy, interpretSpy };
}

describe('dueFromParse', () => {
  it('a date alone is all-day, anchored at noon UTC like the date picker', () => {
    expect(dueFromParse({ date: '2026-12-09', time: null })).toEqual({ dueDate: '2026-12-09T12:00:00Z', dueAllDay: true });
  });

  it('a date and time is a timed instant in the local zone', () => {
    const due = dueFromParse({ date: '2026-12-09', time: '17:00' });
    expect(due?.dueAllDay).toBe(false);
    expect(new Date(due!.dueDate).getTime()).toBe(new Date(2026, 11, 9, 17, 0).getTime());
  });

  it('no date, no due date', () => {
    expect(dueFromParse({ date: null, time: '17:00' })).toBeNull();
  });
});

describe('planCapture', () => {
  it('hands the parser the browser clock as a local wall-clock string', async () => {
    const d = deps();
    await planCapture('buy milk', d, NOW);
    expect(d.parseSpy).toHaveBeenCalledWith('buy milk', '2026-12-05T21:46');
  });

  it('drops model notes longer than the task notes limit', async () => {
    const d = deps({ parse: parsed({ rest: 'call mom' }), interpret: async () => ({ title: 'Call Mom', notes: 'x'.repeat(10001), task_type: 'action' }) });
    const r = await planCapture('call mom', d, NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'Call Mom', notes: null });
  });

  it('combines the parser (when) with the model (what)', async () => {
    const d = deps({
      parse: parsed({ date: '2026-12-06', time: '17:00', rest: 'call mom' }),
      interpret: async () => ({ title: 'Call Mom', notes: 'about the trip', task_type: 'action' }),
    });
    const r = await planCapture('call mom tomorrow at 5pm about the trip', d, NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'Call Mom', notes: 'about the trip', taskType: 'action', dueAllDay: false, interpreted: true });
    expect(d.interpretSpy.mock.calls[0]![0]).toBe('call mom');
  });

  it('the model only ever sees the text the parser left over', async () => {
    const d = deps({ parse: parsed({ date: '2026-12-09', rest: 'dentist' }) });
    await planCapture('dentist next wednesday', d, NOW);
    expect(d.interpretSpy).toHaveBeenCalledWith('dentist', expect.any(AbortSignal));
  });

  it('without the model the parser result still lands, with the leftover text as the title', async () => {
    const r = await planCapture('call mom tomorrow', deps({ parse: parsed({ date: '2026-12-06', rest: 'call mom' }) }), NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'call mom', notes: null, taskType: 'action', dueDate: '2026-12-06T12:00:00Z', dueAllDay: true });
  });

  it('a model that throws or times out changes nothing', async () => {
    const r = await planCapture('call mom tomorrow', deps({ parse: parsed({ date: '2026-12-06', rest: 'call mom' }), interpret: async () => { throw new Error('timeout'); } }), NOW);
    expect(r.ok && r.value.title).toBe('call mom');
  });

  it('a model title that is empty or too long is ignored', async () => {
    const empty = await planCapture('buy milk', deps({ parse: parsed({ rest: 'buy milk' }), interpret: async () => ({ title: '  ', notes: 'x', task_type: 'plan' }) }), NOW);
    expect(empty.ok && empty.value).toMatchObject({ title: 'buy milk', notes: null, taskType: 'action' });
    const long = await planCapture('buy milk', deps({ parse: parsed({ rest: 'buy milk' }), interpret: async () => ({ title: 'x'.repeat(201), notes: null, task_type: 'action' }) }), NOW);
    expect(long.ok && long.value.title).toBe('buy milk');
  });

  it('a plan from the model becomes a plan task', async () => {
    const r = await planCapture('redo the garden', deps({ parse: parsed({ rest: 'redo the garden' }), interpret: async () => ({ title: 'Redo the garden', notes: null, task_type: 'plan' }) }), NOW);
    expect(r.ok && r.value.taskType).toBe('plan');
  });

  it('if the parser cannot load (offline, not built) the typed text is the title and nothing else is lost', async () => {
    const d = deps({ parse: new Error('chunk failed') });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await planCapture('call mom tomorrow', d, NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'call mom tomorrow', dueDate: null, interpreted: false });
    expect(d.interpretSpy).not.toHaveBeenCalled();
  });

  it('a repeat kept as a task leaves the text whole', async () => {
    const d = deps({ parse: parsed({ recurrence: 'FREQ=WEEKLY;BYDAY=SU', date: '2026-12-06', rest: 'water plants' }) });
    const r = await planCapture('water plants every sunday', d, NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'water plants every sunday', dueDate: null, interpreted: false });
    expect(d.interpretSpy).not.toHaveBeenCalled();
  });

  it('text that is only a date has no title to extract, so it is kept as typed', async () => {
    const r = await planCapture('tomorrow', deps({ parse: parsed({ date: '2026-12-06', rest: '' }) }), NOW);
    expect(r.ok && r.value).toMatchObject({ title: 'tomorrow', dueDate: null });
  });

  it('refuses empty and over-long text with the usual message', async () => {
    expect((await planCapture('   ', deps(), NOW)).ok).toBe(false);
    expect((await planCapture('a'.repeat(201), deps(), NOW)).ok).toBe(false);
  });
});

describe('marks', () => {
  const names = { projects: [{ id: 'p_gar01' as ProjectId, title: 'Garden' }], tags: [{ id: 'g_aaaa1' as TagId, title: 'outdoors' }] };

  it('are lifted out before the date parser and the model see the text', async () => {
    const d = deps({ parse: parsed({ date: '2026-12-06', rest: 'mow' }) });
    const r = await planCapture('mow tomorrow #garden @outdoors @noisy !! ~45m', d, NOW, names);
    expect(d.parseSpy).toHaveBeenCalledWith('mow tomorrow', '2026-12-05T21:46');
    expect(d.interpretSpy).toHaveBeenCalledWith('mow', expect.any(AbortSignal));
    expect(r.ok && r.value).toMatchObject({ title: 'mow', interpreted: true, marks: { project: names.projects[0], tags: names.tags, newTags: ['noisy'], priority: 'high', estimateMinutes: 45 } });
  });

  it('a repeat stays in the title without its marks', async () => {
    const r = await planCapture('mow every sunday ~45m', deps({ parse: parsed({ recurrence: 'FREQ=WEEKLY;BYDAY=SU', rest: 'mow' }) }), NOW, names);
    expect(r.ok && r.value).toMatchObject({ title: 'mow every sunday', interpreted: true, marks: { estimateMinutes: 45 } });
  });

  it('still count when the date parser fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await planCapture('mow !low', deps({ parse: new Error('no parser') }), NOW, names);
    expect(r.ok && r.value).toMatchObject({ title: 'mow', interpreted: true, marks: { priority: 'low' } });
    warn.mockRestore();
  });

  it('text that is only marks stays the title', async () => {
    const r = await planCapture('@outdoors !high', deps(), NOW, names);
    expect(r.ok && r.value).toMatchObject({ title: '@outdoors !high', interpreted: false, marks: { tags: [], priority: null } });
  });
});

describe('describeCapture', () => {
  const base = { title: 'Call mom' as never, notes: null, taskType: 'action' as const, dueDate: null, dueAllDay: true, approx: false, interpreted: false, marks: { project: null, tags: [], newTags: [], priority: null, estimateMinutes: null } };

  it('says nothing for a plain add', () => {
    expect(describeCapture(base)).toBeNull();
  });

  it('says what was understood, and flags a guess', () => {
    const msg = describeCapture({ ...base, interpreted: true, dueDate: '2026-12-09T12:00:00Z' as never, approx: true });
    expect(msg).toMatch(/^Added “Call mom” · due 2026-12-09/);
    expect(msg).toMatch(/guessed/);
  });
});

describe('readRepeat', () => {
  it('reads the routine out of the text with the real parser', () => {
    const repeat = readRepeat('water plants every sunday at 9am', undefined, NOW);
    if (repeat.kind !== 'routine') throw new Error(repeat.kind);
    expect(repeat.routine).toMatchObject({ title: 'water plants', schedule: { rrule: 'FREQ=WEEKLY;BYDAY=SU', timezone: browserZone() } });
    expect(new Date(repeat.routine.first).getTime()).toBe(new Date(2026, 11, 6, 9).getTime());
    expect(describeRoutine(repeat.routine, NOW)).toMatch(/^Weekly on Sun · first Tomorrow at 9:00/);
  });

  it('is unusable when the text limits the repeat in a way the parser does not read', () => {
    const limits = ['until November 1', 'until 5pm', 'through November 1', 'thru friday', 'through the 15th', 'through 5 january', 'except weekends', 'not on weekends', 'besides sunday',
      'ending friday', 'for 10 times at 9am', 'for two weeks', 'for the next 10 days', 'for a few weeks', 'from 6 to 8pm', 'and every other friday'];
    for (const limit of limits) expect([limit, readRepeat(`take pills daily ${limit}`, undefined, NOW).kind]).toEqual([limit, 'unusable']);
    const fine = ['work through the inbox every monday', 'take out the bins every day by 9am', 'walk the dog every monday to friday', 'take vitamins every monday through friday', 'go to the market every saturday',
      'pay rent every month by the 5th', 'cook for next week every sunday', 'buy flowers for valentines day every year', 'bring the tracker up to date every friday', 'send the weekly report every friday', 'pay rent every month starting november 1'];
    for (const text of fine) {
      expect([text, readRepeat(text, undefined, NOW).kind]).toEqual([text, 'routine']);
    }
  });

  it('is nothing for text that does not repeat, and unusable without a title', () => {
    expect(readRepeat('call mom tomorrow', undefined, NOW).kind).toBe('none');
    expect(readRepeat('every sunday', undefined, NOW).kind).toBe('unusable');
  });
});
