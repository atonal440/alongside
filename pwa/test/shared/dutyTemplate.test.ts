import { describe, expect, test } from 'vitest';
import { dutyAfterDoneText, dutyRemindText, dutyStepsText, EMPTY_DUTY_TEMPLATE_FIELDS, parseDutyStepsText, type DutyAfterDone, type DutyRemind, type DutyStep } from '@shared/dutyTemplate';
import { parseSchema } from '@shared/parse';
import { DutyRowSchema } from '@shared/wire/rows';
import { dutyRow } from '../helpers/syncFixtures';

const step = (extra: Partial<DutyStep> = {}): DutyStep => ({ title: 'Agenda', notes: null, estimateMinutes: null, dayOffset: -4, ...extra });
const read = (extra: Record<string, unknown>) => parseSchema(DutyRowSchema, { ...dutyRow('d_water1'), ...extra });

describe('routine template fields', () => {
  test('a row written before they existed reads as empty', () => {
    const { steps: _s, lead_days: _l, overlap: _o, after_done: _a, remind: _r, ...old } = { ...dutyRow('d_water1'), ...EMPTY_DUTY_TEMPLATE_FIELDS };
    expect(parseSchema(DutyRowSchema, old)).toMatchObject({ ok: true, value: EMPTY_DUTY_TEMPLATE_FIELDS });
  });

  test('stored values come back as they were written', () => {
    const filled = {
      steps: dutyStepsText([step(), step({ title: 'Notes', notes: 'Send them out', estimateMinutes: 30, dayOffset: 2 }), step({ dayOffset: null })]),
      lead_days: 7, overlap: 'roll',
      after_done: dutyAfterDoneText({ time: null, unit: 'day', count: 4, timezone: 'America/Los_Angeles' } as DutyAfterDone),
      remind: dutyRemindText([{ kind: 'elapsed_minutes', minutes: -30 }, { kind: 'calendar_days', days: -1, localTime: '09:00' }] as DutyRemind),
    };
    expect(read(filled)).toMatchObject({ ok: true, value: filled });
    expect(parseDutyStepsText(filled.steps)).toMatchObject({ ok: true, value: [{ dayOffset: -4 }, { notes: 'Send them out' }, { dayOffset: null }] });
  });

  test('refuses other spellings, unknown fields and values out of range', () => {
    const steps = (value: unknown) => ({ steps: JSON.stringify(value) });
    for (const bad of [
      { steps: `${dutyStepsText([step()])} ` }, steps([{ ...step(), kind: 'x' }]), steps([{ dayOffset: 1, title: 'Key order', notes: null, estimateMinutes: null }]),
      steps([step({ title: '  ' })]), steps([step({ dayOffset: 61 })]), steps([step({ estimateMinutes: 0 })]), steps(Array.from({ length: 51 }, () => step())),
      { lead_days: 61 }, { lead_days: 1.5 }, { overlap: 'merge' }, { after_done: '{"unit":"day","count":0,"timezone":"UTC","time":null}' },
      { after_done: '{"unit":"day","count":1,"timezone":"Mars","time":null}' }, { remind: '[{"kind":"elapsed_minutes"}]' },
    ]) expect(read(bad).ok, JSON.stringify(bad).slice(0, 80)).toBe(false);
  });
});
