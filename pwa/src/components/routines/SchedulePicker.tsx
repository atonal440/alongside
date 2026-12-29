import { useEffect, useMemo, useState } from 'react';
import type { IsoDateTime, Timezone } from '@shared/parse';
import {
  WEEKDAYS, browserZone, choiceFor, occurrenceLabel, ruleLabel, rruleFor, scheduleFor, todayLocal, upcoming, weekdayShort,
  type RepeatChoice, type Schedule, type Weekday,
} from '../../domain/routines';
import type { Result } from '@shared/result';

type Preset = RepeatChoice['kind'];
const PRESETS: { id: Preset; label: string }[] = [
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'Every weekday' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'yearly', label: 'Yearly' },
  { id: 'custom', label: 'Advanced (RRULE)' },
];

const weekdayOf = (day: string): Weekday => WEEKDAYS[(new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7]!;

const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The day of the first occurrence after `day` for a rule that starts on it, so that "every two weeks" stays in step. */
function dayAfterFirst(rrule: string, day: string): string {
  // Late already, what it repeats is not made up for: the next one is today at the earliest.
  const passed = [day, dayBefore(todayLocal())].sort()[1]!;
  const series = scheduleFor(rrule, day, null, browserZone());
  return (series.ok ? upcoming(series.value, 1, `${passed}T23:59:00Z` as IsoDateTime)[0]?.slice(0, 10) : undefined) ?? day;
}

/**
 * The schedule half of a routine: a preset (or a raw RRULE), a start date and an optional time. Reports the
 * resulting schedule, or why there is none, on every change; previews the next few occurrences with the same
 * series engine the worker uses.
 */
export function SchedulePicker({ initialRrule, after, onChange, idPrefix = 'routine' }: {
  initialRrule?: string;
  /** What this repeats already happened on this day, so the series starts with the one after it unless another start is picked. */
  after?: { day: string; time?: string } | undefined;
  onChange: (schedule: Result<Schedule, string>) => void;
  idPrefix?: string;
}) {
  const initial = useMemo(() => (initialRrule ? choiceFor(initialRrule) : null), [initialRrule]);
  const [preset, setPreset] = useState<Preset>(initial?.kind ?? (after ? 'weekly' : 'daily'));
  const [every, setEvery] = useState(initial && 'interval' in initial ? initial.interval : 1);
  const [picked, setStart] = useState<string | null>(null);
  const first = after?.day ?? todayLocal();
  const [days, setDays] = useState<Weekday[]>(initial?.kind === 'weekly' && initial.days.length > 0 ? initial.days : [weekdayOf(first)]);
  const [custom, setCustom] = useState(initial?.kind === 'custom' ? initial.rrule : '');
  const [time, setTime] = useState(after?.time ?? '');
  const zone: Timezone = useMemo(browserZone, []);

  const choice: RepeatChoice = preset === 'daily' ? { kind: 'daily', interval: every }
    : preset === 'weekly' ? { kind: 'weekly', interval: every, days }
      : preset === 'monthly' ? { kind: 'monthly', interval: every }
        : preset === 'custom' ? { kind: 'custom', rrule: custom }
          : { kind: preset };
  const rrule = rruleFor(choice);
  const start = picked ?? (after ? dayAfterFirst(rrule, after.day) : first);
  const schedule = preset === 'custom' && custom.trim() === '' ? { ok: false as const, error: 'Type a rule, for example FREQ=MONTHLY;BYDAY=2TU.' } : scheduleFor(rrule, start, time || null, zone);
  const preview = schedule.ok ? upcoming(schedule.value, 3) : [];
  const empty = schedule.ok && preview.length === 0;
  const key = JSON.stringify(schedule);

  useEffect(() => {
    onChange(empty ? { ok: false, error: 'That rule has no occurrence on or after the start date.' } : schedule);
    // `key` captures every input to `schedule`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, empty]);

  const hasInterval = preset === 'daily' || preset === 'weekly' || preset === 'monthly';
  const unit = preset === 'daily' ? 'days' : preset === 'weekly' ? 'weeks' : 'months';

  return (
    <div className="schedule-picker">
      <label htmlFor={`${idPrefix}-repeat`}>Repeats</label>
      <select id={`${idPrefix}-repeat`} value={preset} onChange={e => setPreset(e.target.value as Preset)}>
        {PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>

      {hasInterval && (
        <div className="schedule-row schedule-every">
          <label htmlFor={`${idPrefix}-interval`}>Every</label>
          <input id={`${idPrefix}-interval`} type="number" min={1} max={99} value={every}
            onChange={e => setEvery(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} />
          <span>{every === 1 ? unit.slice(0, -1) : unit}</span>
        </div>
      )}

      {preset === 'weekly' && (
        <div className="weekday-toggles" role="group" aria-label="On these days">
          {WEEKDAYS.map(day => (
            <button key={day} type="button" aria-pressed={days.includes(day)} className={`weekday-toggle${days.includes(day) ? ' on' : ''}`}
              onClick={() => setDays(prev => (prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]))}>
              {weekdayShort(day)}
            </button>
          ))}
        </div>
      )}

      {preset === 'custom' && (
        <>
          <input id={`${idPrefix}-rrule`} type="text" value={custom} placeholder="FREQ=MONTHLY;BYDAY=2TU" aria-label="Repeat rule (RRULE)"
            onChange={e => setCustom(e.target.value)} spellCheck={false} />
          {custom.trim() !== '' && schedule.ok && <span className="field-hint">{ruleLabel(rrule)}</span>}
        </>
      )}

      <div className="schedule-row">
        <div className="schedule-field">
          <label htmlFor={`${idPrefix}-start`}>Starting</label>
          <input id={`${idPrefix}-start`} type="date" value={start} onChange={e => setStart(e.target.value)} />
        </div>
        <div className="schedule-field">
          <label htmlFor={`${idPrefix}-time`}>Time <span className="label-note">(empty for all day)</span></label>
          <input id={`${idPrefix}-time`} type="time" value={time} onChange={e => setTime(e.target.value)} />
        </div>
      </div>

      {!schedule.ok && <span className="field-error" role="alert">{schedule.error}</span>}
      {empty && <span className="field-error" role="alert">That rule has no occurrence on or after the start date.</span>}
      {after && start <= after.day && <span className="field-hint" role="status">There is already one for {after.day}. Start later, or some days will have two.</span>}
      {preview.length > 0 && (
        <p className="schedule-preview">
          Next: {preview.map(at => occurrenceLabel(at, time === '')).join(' · ')}
          {time !== '' && <span className="label-note"> ({zone})</span>}
        </p>
      )}
    </div>
  );
}
