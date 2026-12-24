import { describe, expect, test } from 'vitest';
import { agendaDays, planDay } from '../../src/domain/board';
import { calendarReturn, describeEvent, eventsOn } from '../../src/domain/calendar';
import { localTimeOf } from '../../src/utils/design';
import { allDayEvent, at, timedEvent } from '../helpers/calendar';

const DAY = '2026-12-22';
const NEXT = '2026-12-23';
const time = (clock: string) => localTimeOf(at(DAY, clock));
const timed = (events: Parameters<typeof eventsOn>[0], day: string) => eventsOn(events, day).timed.map(part => [part.event.id, part.startMin, part.endMin]);

describe('eventsOn', () => {
  test('cuts an event that runs past midnight to each day', () => {
    const late = timedEvent('late', at(DAY, '22:00'), at(NEXT, '01:30'));
    expect(timed([late], DAY)).toEqual([['late', 1320, 1440]]);
    expect(timed([late], NEXT)).toEqual([['late', 0, 90]]);
    expect(timed([late], '2026-12-24')).toEqual([]);
  });

  test('one that ends at midnight stays out of the next day', () => {
    const evening = timedEvent('evening', at(DAY, '20:00'), at(NEXT, '00:00'));
    expect(timed([evening], DAY)).toEqual([['evening', 1200, 1440]]);
    expect(eventsOn([evening], NEXT)).toEqual({ timed: [], allDay: [] });
  });

  test('one with no length keeps its place, also at midnight', () => {
    expect(timed([timedEvent('ping', at(DAY, '09:00'), at(DAY, '09:00')), timedEvent('zero', at(DAY, '00:00'), at(DAY, '00:00'))], DAY)).toEqual([['ping', 540, 540], ['zero', 0, 0]]);
  });

  test('lists a timed event that covers the day with the all-day ones', () => {
    const trip = timedEvent('trip', at('2026-12-21', '15:00'), at(NEXT, '11:00'));
    expect(eventsOn([trip, allDayEvent('holiday', DAY, NEXT)], DAY).allDay.map(event => event.id)).toEqual(['trip', 'holiday']);
    expect(timed([trip], NEXT)).toEqual([['trip', 0, 660]]);
  });

  test('an all-day event ends the day before its end', () => {
    const holiday = allDayEvent('holiday', DAY, '2026-12-24');
    expect(['2026-12-21', DAY, NEXT, '2026-12-24'].map(day => eventsOn([holiday], day).allDay.length)).toEqual([0, 1, 1, 0]);
  });
});

describe('planDay with a calendar', () => {
  const events = [timedEvent('standup', at(DAY, '09:00'), at(DAY, '09:15')), timedEvent('review', at(DAY, '09:10'), at(DAY, '10:00')), allDayEvent('holiday', DAY, NEXT)];
  const now = at(DAY, '08:00');

  test('lays events out beside each other and keeps short ones readable', () => {
    const plan = planDay([], DAY, now, { reminders: [], occurrences: [], events });
    expect(plan.timeline.map(e => [e.kind, e.startMin, e.endMin, e.lane, e.lanes])).toEqual([['calendar', 540, 570, 0, 2], ['calendar', 550, 600, 1, 2]]);
    expect(plan.allDay.map(event => event.id)).toEqual(['holiday']);
  });

  test('counts on the strip stay tasks only', () => {
    expect(agendaDays([], now)[0]).toEqual({ day: DAY, count: 0 });
  });
});

test('describeEvent says when, where, and that it is not firm', () => {
  expect(describeEvent(timedEvent('Lunch', at(DAY, '12:00'), at(DAY, '13:00'), { location: 'Cafe', tentative: true }), 'Home')).toBe(`Lunch, ${time('12:00')} to ${time('13:00')}, Cafe, not confirmed, Home`);
  expect(describeEvent(timedEvent('Night train', at(DAY, '22:00'), at(NEXT, '06:00')), 'Home')).toBe(`Night train, ${DAY} ${time('22:00')} to ${NEXT} ${time('06:00')}, Home`);
  expect(describeEvent(allDayEvent('Holiday', DAY, NEXT), undefined)).toBe('Holiday, all day');
});

test('calendarReturn reads the outcome and takes only it off the address', () => {
  expect(calendarReturn('https://app.example/x?a=1')).toBeNull();
  expect(calendarReturn('https://app.example/x?a=1&calendar=connected#h')).toEqual({ message: 'Google Calendar is connected.', url: '/x?a=1#h' });
  expect(calendarReturn('https://app.example/?calendar=%3Cb%3E')?.message).toMatch(/could not be connected/);
});
