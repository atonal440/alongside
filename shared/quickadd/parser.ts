/**
 * Deterministic date, time and recurrence extraction for quick-add text, so a language model never does calendar
 * arithmetic. `quickadd-parse-cases.json` next to this file is its spec and is also run by the Android app's
 * Kotlin parser (`QuickAddParser.kt`): change both together and add a case for every phrasing you fix.
 *
 * A table of regexes (`rules`) each claims a span and says what it means. Overlaps go to the longest span. The claimed
 * spans are cut out of the text, which leaves `rest` for the model. Everything resolves against the caller's local
 * clock into wall-clock values (a local date, an optional local time); zones, DST gaps and folds are left to whoever
 * turns that into an instant.
 */

export interface QuickAddSpan {
  kind: 'rec' | 'date' | 'time';
  text: string;
}

export interface QuickAddParse {
  /** `YYYY-MM-DD`; the first occurrence when there is a recurrence. */
  date: string | null;
  /** `HH:mm`; null with a date means all-day. */
  time: string | null;
  /** iCalendar RRULE body without the `RRULE:` prefix. */
  recurrence: string | null;
  /** Something vague was guessed ("morning", "next week", "at 5"); show it for confirmation. */
  approx: boolean;
  /** The input with the claimed spans removed. */
  rest: string;
  spans: QuickAddSpan[];
}

/** Wall-clock `YYYY-MM-DDTHH:mm` in the browser's own zone, which is what the parser resolves "tomorrow" against. */
export function localClock(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---- types ----

type Kind = 'rec' | 'date' | 'time';
/** Days since 1970-01-01. */
type Day = number;

interface Rec {
  freq: string;
  interval: number;
  byday: string[] | null;
  bymonthday: number[] | null;
  /** (n, weekday) for "every second tuesday"; n is -1 for "last". */
  nth: [number, number] | null;
}

interface Hit {
  date?: Day | null;
  time?: string | null;
  approx?: boolean;
  rec?: Rec;
  anchorless?: boolean;
  /** A part of the day ("afternoon"), which a clock time in the same phrase overrides. */
  part?: boolean;
  partName?: string;
  /** The hit carries a default time ("tonight" is 20:00) that is only a guess when no clock time was given. */
  timeApprox?: boolean;
  /** An ambiguous clock hour as typed (1 to 12) and its minutes, so a day part beside it can settle am or pm. */
  amb?: [number, number];
}

interface Ctx {
  today: Day;
  nowMin: number;
  text: string;
}
interface Found {
  kind: Kind;
  start: number;
  end: number;
  text: string;
  hit: Hit;
  order: number;
}
interface Rule {
  kind: Kind;
  re: RegExp;
  fn: (m: RegExpMatchArray, c: Ctx) => Hit | null;
}

type Mode = 'after' | 'onOrAfter' | 'nextWeek';

const mkRec = (freq: string, extra: Partial<Rec> = {}): Rec => ({
  freq,
  interval: 1,
  byday: null,
  bymonthday: null,
  nth: null,
  ...extra,
});

// ---- calendar arithmetic (JS Date.UTC semantics: month and day overflow roll over) ----

const MS_DAY = 86_400_000;
function mk(y: number, m: number, d: number): Day {
  const t = new Date(0);
  t.setUTCFullYear(y, m, d);
  return Math.floor(t.getTime() / MS_DAY);
}
const ymd = (d: Day): [number, number, number] => {
  const t = new Date(d * MS_DAY);
  return [t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()];
};
const year = (d: Day) => ymd(d)[0];
const month0 = (d: Day) => ymd(d)[1];
const dom = (d: Day) => ymd(d)[2];
/** Sunday is 0. */
const dow = (d: Day) => (((d + 4) % 7) + 7) % 7;
const daysInMonth = (y: number, m: number) => dom(mk(y, m + 1, 0));
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const hhmm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const iso = (d: Day) => {
  const [y, m, dd] = ymd(d);
  return `${pad(y, 4)}-${pad(m + 1)}-${pad(dd)}`;
};
/** Like `java.time.LocalDate.plusMonths`: the day of month clamps to the target month's length. */
function plusMonths(d: Day, n: number): Day {
  const [y, m, dd] = ymd(d);
  const total = y * 12 + m + n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  return mk(ny, nm, Math.min(dd, daysInMonth(ny, nm)));
}

const WD3 = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const RR_DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MON3 = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const wdIndex = (s: string) => WD3.indexOf(s.toLowerCase().slice(0, 3));
const monthIndex = (s: string) => MON3.indexOf(s.toLowerCase().slice(0, 3));

/** after: strictly after today. onOrAfter: today counts. nextWeek: that weekday in the Monday-to-Sunday week after this one. */
function weekdayDate(today: Day, wd: number, mode: Mode): Day {
  const delta = (wd - dow(today) + 7) % 7;
  if (mode === 'onOrAfter') return today + delta;
  if (mode === 'after') return today + (delta === 0 ? 7 : delta);
  const t = (8 - dow(today)) % 7;
  const toNextMonday = t === 0 ? 7 : t;
  return today + toNextMonday + ((wd + 6) % 7);
}

/** A month/day without a year means the next time that date comes around, today included. */
function nextMonthDay(today: Day, month: number, day: number): Day | null {
  // Nine years of look-ahead so that "feb 29" finds the next leap year.
  for (let k = 0; k < 9; k++) {
    const y = year(today) + k;
    if (day > daysInMonth(y, month)) continue;
    const d = mk(y, month, day);
    if (d >= today) return d;
  }
  return null;
}

/** A date the text spells out in full must exist; "2026-02-30" is left alone instead of rolling over to 2 March. */
function explicitDate(y: number, m: number, d: number): Day | null {
  return m < 0 || m > 11 || d < 1 || d > daysInMonth(y, m) ? null : mk(y, m, d);
}

function nthWeekdayOfMonth(y: number, m: number, n: number, wd: number): Day | null {
  if (n > 0) {
    const day = 1 + ((wd - dow(mk(y, m, 1)) + 7) % 7) + 7 * (n - 1);
    return day > daysInMonth(y, m) ? null : mk(y, m, day);
  }
  const last = mk(y, m + 1, 0);
  return last - ((dow(last) - wd + 7) % 7);
}

// ---- vocabulary ----

const WD_FULL = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const WD_ANY = `${WD_FULL}|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun`;
const MONTH = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec';
const ORDINAL = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const WD_LIST = `(?:${WD_ANY})s?`;
const LIST_SEP = String.raw`(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)`;
const HOUR = String.raw`\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve`;
const NUM_WORD: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const HOUR_WORD: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ORDINAL_WORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, fifteenth: 15, twentieth: 20, thirtieth: 30 };
const NTH_WORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, last: -1 };
const PART_OF_DAY: Record<string, string> = { morning: '09:00', afternoon: '14:00', evening: '18:00', night: '21:00' };
const FREQ_OF_UNIT: Record<string, string> = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };
const FREQ_OF_WORD: Record<string, string> = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY', annually: 'YEARLY', biweekly: 'WEEKLY', fortnightly: 'WEEKLY' };

const wordInt = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) : (NUM_WORD[s] ?? null));
const hourOf = (s: string): number => (/^\d+$/.test(s) ? Number(s) : (HOUR_WORD[s.toLowerCase()] ?? NaN));

const connectors = /^(?:\s|,|&|and|on|starting|from|at|each)*$/i;
const exceptCue = /\b(?:except|excluding|but\s+not|not\s+on|besides)\s+(?:on\s+)?(?:the\s+)?$/i;
const untilCue = /\b(?:until|till|through|thru)\s+$/i;
const dangling = /(?:\s*,|\s+(?:on|at|by|due|before|until|from|starting|each))+\s*$/i;
// A phrase that joined an earlier repeat also takes the "and" that linked them ("on mondays and on fridays").
const danglingJoined = /(?:\s*,|\s+(?:on|at|by|due|before|until|from|starting|each|and))+\s*$/i;
const inThe = /\bin\s+the\b/i;
const dateCue = /\b(?:on|by|due|before|until|from|starting|after)\s+$/i;
const spaceBeforePunct = /\s+([,.;!?])/g;
const edgePunct = /^[\s,.;:!—–-]+|[\s,.;:!—–-]+$/g;

const g = (m: RegExpMatchArray, i: number): string | null => m[i] ?? null;
const G = (m: RegExpMatchArray, i: number): string => m[i] ?? '';
const lower = (m: RegExpMatchArray, i: number) => G(m, i).toLowerCase();
const excluded = (m: RegExpMatchArray, c: Ctx) => exceptCue.test(c.text.slice(0, m.index ?? 0));

// Phrases of one repeat are merged only when they agree. A constraint-free cadence ("every 2 weeks", "biweekly") lends its
// interval to a constrained phrase ("on wednesdays"); two constrained phrases must share an interval and a kind of day list
// ("mondays and on fridays"). Anything else ("every monday and every other friday", "every 15th and every second tuesday",
// a second day part) stays in the text rather than being silently dropped.
const constrained = (r: Rec) => r.byday != null || r.bymonthday != null || r.nth != null;

function compatible(m: Rec, r: Rec): boolean {
  if (constrained(m) && constrained(r)) {
    if (m.interval !== r.interval || m.nth != null || r.nth != null) return false;
    return (m.byday != null) === (r.byday != null) && (m.bymonthday != null) === (r.bymonthday != null);
  }
  const c = constrained(m) ? m : r;
  const f = constrained(m) ? r : m;
  return c.interval === 1 || c.interval === f.interval;
}

function unionOf<T>(...lists: (T[] | null)[]): T[] | null {
  const all = [...new Set(lists.flatMap((l) => l ?? []))];
  return all.length ? all : null;
}

function mergeInto(m: Rec, r: Rec): Rec {
  const nthSrc = m.nth ? m : r.nth ? r : null;
  return {
    ...m,
    interval: Math.max(m.interval, r.interval),
    byday: nthSrc ? nthSrc.byday : unionOf(m.byday, r.byday),
    bymonthday: unionOf(m.bymonthday, r.bymonthday),
    nth: nthSrc ? nthSrc.nth : null,
  };
}

// Two phrases describe one repeat only if the text between them agrees: day lists and day parts need nothing but connectors
// ("on mondays and on fridays", "every morning on weekdays"), a bare cadence may sit anywhere in the same sentence
// ("weekly review on fridays"). Dates and times between them ("starting tomorrow", "at 7") do not break the link.
function mergeRecs(base: Found, recs: Found[], text: string, others: Found[]): [Rec, Found[]] {
  let m = base.hit.rec!;
  const joined: Found[] = [];
  const group = [base];
  let partJoined = base.hit.partName != null;
  const connected = (f: Found) =>
    group.some((gr) => {
      const [x, y] = gr.start < f.start ? [gr, f] : [f, gr];
      let gap = text.slice(x.end, y.start);
      for (const o of others) if (o.start >= x.end && o.end <= y.start) gap = gap.replace(text.slice(o.start, o.end), '');
      const strict = gr.hit.partName != null || f.hit.partName != null || (constrained(gr.hit.rec!) && constrained(f.hit.rec!));
      return strict ? connectors.test(gap) : !/[.;!?]/.test(gap);
    });
  for (const f of recs) {
    if (f === base) continue;
    if (f.hit.partName != null) {
      // a second day part stays in the text
      if (!partJoined && connected(f)) {
        partJoined = true;
        joined.push(f);
        group.push(f);
      }
      continue;
    }
    const r = f.hit.rec;
    if (!r) continue;
    if (r.freq !== m.freq || !compatible(m, r) || !connected(f)) continue;
    joined.push(f);
    group.push(f);
    m = mergeInto(m, r);
  }
  return [m, joined];
}

function buildRule(r: Rec): string {
  return [
    `FREQ=${r.freq}`,
    r.interval > 1 ? `INTERVAL=${r.interval}` : null,
    r.byday ? `BYDAY=${r.byday.join(',')}` : null,
    r.bymonthday ? `BYMONTHDAY=${r.bymonthday.join(',')}` : null,
  ]
    .filter(Boolean)
    .join(';');
}

// With an explicit start ("every 2 days starting today") the interval counts from it, so a day that matches the rule
// but falls between the steps does not count. Weeks run Monday to Sunday, as everywhere else in this file.
const weekIdx = (d: Day) => Math.floor((d + 3) / 7);

function alignedWithStart(r: Rec, d: Day, a: Day): boolean {
  const n = r.interval;
  switch (r.freq) {
    case 'DAILY':
      return (d - a) % n === 0;
    case 'WEEKLY':
      return (weekIdx(d) - weekIdx(a)) % n === 0 && (r.byday != null || dow(d) === dow(a));
    case 'MONTHLY': {
      const months = year(d) * 12 + month0(d) - (year(a) * 12 + month0(a));
      return months % n === 0 && (r.bymonthday != null || r.nth != null || dom(d) === dom(a));
    }
    default:
      return (year(d) - year(a)) % n === 0 && month0(d) === month0(a) && dom(d) === dom(a);
  }
}

function matches(r: Rec, d: Day, anchor: Day | null): boolean {
  if (anchor != null && !alignedWithStart(r, d, anchor)) return false;
  if (r.freq === 'WEEKLY' && r.byday) return r.byday.includes(RR_DAY[dow(d)]!);
  if (r.freq === 'MONTHLY' && r.bymonthday) {
    return r.bymonthday.some((n) => (n === -1 ? dom(d) === daysInMonth(year(d), month0(d)) : dom(d) === n));
  }
  if (r.freq === 'MONTHLY' && r.nth) return nthWeekdayOfMonth(year(d), month0(d), r.nth[0], r.nth[1]) === d;
  return true;
}

const bydayOf = (source: string, words: string): string[] => [
  ...new Set([...source.matchAll(new RegExp(String.raw`\b(${words})`, 'gi'))].map((x) => RR_DAY[wdIndex(G(x, 1))]!)),
];

// Nobody says "at 5" meaning 5am; 8 to 11 are the morning hours.
const bareHour = (h: number) => (h >= 8 && h <= 11 ? h : (h % 12) + 12);

// With a day part beside it the hour is no longer a guess: "morning at 7" is 07:00 and "evening at 7" is 19:00.
function dayPartHour(h: number, part: string | undefined): number {
  if (part === 'morning') return h % 12;
  if (part === 'night') return h === 12 ? 0 : h >= 6 ? h + 12 : h;
  return h === 12 ? 12 : h + 12;
}

function clock(h: number, min: number, ap: string): string | null {
  if (h < 1 || h > 12 || min > 59) return null;
  return `${pad((h % 12) + (ap.toLowerCase().startsWith('p') ? 12 : 0))}:${pad(min)}`;
}

const offsetOf = (w: string) => (w.toLowerCase().startsWith('half') ? 30 : w.toLowerCase().includes('past') ? 15 : -15);
const atOf = (day: Day, t: number): Hit => ({ date: day + Math.floor(t / 1440), time: hhmm(t % 1440) });

// ---- the recognizers, in priority order (ties on span length go to the earlier one) ----

const rules: Rule[] = [];
function rule(kind: Kind, source: string, fn: (m: RegExpMatchArray, c: Ctx) => Hit | null) {
  // Every recognizer starts on a word boundary, so "each morning" is not found inside "teach morning".
  const re = new RegExp(source.startsWith(String.raw`\b`) || source.startsWith('(?<=') ? source : String.raw`\b` + source, 'gi');
  rules.push({ kind, re, fn });
}
const rec = (source: string, fn: (m: RegExpMatchArray) => Hit | null) => rule('rec', source, (m) => fn(m));
const date = (source: string, fn: (m: RegExpMatchArray, c: Ctx) => Hit | null) => rule('date', source, fn);
const time = (source: string, fn: (m: RegExpMatchArray) => Hit | null) => rule('time', source, (m) => fn(m));
const monthly = (...days: number[]): Hit | null =>
  days.every((d) => d >= 1 && d <= 31) ? { rec: mkRec('MONTHLY', { bymonthday: days }) } : null;
const weekdays = (w: string) => (w.toLowerCase() === 'weekday' ? ['MO', 'TU', 'WE', 'TH', 'FR'] : ['SA', 'SU']);
const interval = (word: string) => {
  const n = word === 'other' ? 2 : wordInt(word);
  // The worker allows up to 999; nothing a person says needs more than 99, and it keeps the first-occurrence search short.
  return n == null || n < 1 || n > 99 ? null : n;
};

// ---- recurrence ----
rec(String.raw`(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+of\s+(?:every|each)\s+month\b`, (m) => monthly(Number(G(m, 1))));
rec(String.raw`(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+and\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+of\s+(?:every|each)\s+month\b`, (m) =>
  monthly(Number(G(m, 1)), Number(G(m, 2))),
);
rec(String.raw`(?:(?:every|each)\s+month|monthly)\s+on\s+the\s+${ORDINAL}\b`, (m) => monthly(Number(G(m, 1))));
// "every 15th" is a day of the month only when no weekday follows ("every 2nd tuesday" is the nth weekday).
rec(String.raw`(?:every|each)\s+(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:of|day|week|month|(?:${WD_ANY})\b))`, (m) => monthly(Number(G(m, 1))));
rec(String.raw`(?:on\s+)?the\s+(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|fifteenth|twentieth|thirtieth)\s+of\s+(?:every|each)\s+month\b`, (m) =>
  monthly(ORDINAL_WORD[lower(m, 1)]!),
);
rec(String.raw`(?:on\s+)?the\s+last\s+day\s+of\s+(?:every|each)\s+month\b`, () => ({ rec: mkRec('MONTHLY', { bymonthday: [-1] }) }));
rec(String.raw`(?:every|each)\s+(first|second|third|fourth|last|\d{1,2}(?:st|nd|rd|th))\s+(${WD_ANY})(?:\s+of\s+the\s+month)?\b`, (m) => {
  const word = lower(m, 1);
  const n = NTH_WORD[word] ?? Number(word.slice(0, -2));
  const wd = wdIndex(G(m, 2));
  // A month has at most five of a weekday.
  return n !== -1 && (n < 1 || n > 5) ? null : { rec: mkRec('MONTHLY', { byday: [`${n}${RR_DAY[wd]}`], nth: [n, wd] }) };
});
rec(String.raw`(?:every|each)\s+other\s+(${WD_ANY})\b`, (m) => ({ rec: mkRec('WEEKLY', { interval: 2, byday: [RR_DAY[wdIndex(G(m, 1))]!] }) }));
// "every 2 weeks on wednesdays": the weekday list belongs to a weekly interval only.
rec(String.raw`(?:every|each)\s+(\d+|other|two|three|four)\s+weeks?(?:\s+on\s+(${WD_LIST}(?:${LIST_SEP}${WD_LIST})*))?\b`, (m) => {
  const n = interval(lower(m, 1));
  const days = g(m, 2);
  return n == null ? null : { rec: mkRec('WEEKLY', { interval: n, byday: days ? bydayOf(days, WD_ANY) : null }) };
});
// "every 2 months on the 31st": the day of the month belongs to a monthly interval only.
rec(String.raw`(?:every|each)\s+(\d+|other|two|three|four)\s+(day|month|year)s?(?:\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th))?\b`, (m) => {
  const freq = FREQ_OF_UNIT[lower(m, 2)]!;
  const n = interval(lower(m, 1));
  const day = g(m, 3) == null ? null : Number(G(m, 3));
  if (n == null) return null;
  if (day != null && (freq !== 'MONTHLY' || day < 1 || day > 31)) return null;
  return { rec: mkRec(freq, { interval: n, bymonthday: day == null ? null : [day] }) };
});
rule('rec', String.raw`\b(weekday|weekend)s\b`, (m, c) => (excluded(m, c) ? null : { rec: mkRec('WEEKLY', { byday: weekdays(G(m, 1)) }) }));
// "gym mon wed fri": two or more abbreviations in a row, no "every" needed.
rec(String.raw`\b(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)(?:(?:\s*,\s*|\s+)(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun))+\b`, (m) => ({
  rec: mkRec('WEEKLY', { byday: [...new Set([...G(m, 0).matchAll(/[a-z]+/gi)].map((x) => RR_DAY[wdIndex(x[0])]!))] }),
}));
// "every Monday-Friday", "every monday to thursday": a run of days, inclusive, wrapping past Sunday if need be.
rec(String.raw`(?:every|each)\s+(${WD_ANY})\s*(?:-|–|to|through|thru)\s*(${WD_ANY})\b`, (m) => {
  const days: string[] = [];
  let i = wdIndex(G(m, 1));
  const end = wdIndex(G(m, 2));
  for (;;) {
    days.push(RR_DAY[i]!);
    if (i === end || days.length > 7) break;
    i = (i + 1) % 7;
  }
  return { rec: mkRec('WEEKLY', { byday: days }) };
});
rec(String.raw`(?:every|each)\s+(weekday|weekend)s?\b`, (m) => ({ rec: mkRec('WEEKLY', { byday: weekdays(G(m, 1)) }) }));
rec(String.raw`(?:every|each)\s+${WD_LIST}(?:${LIST_SEP}(?:every\s+)?${WD_LIST})*\b`, (m) => ({
  rec: mkRec('WEEKLY', { byday: bydayOf(G(m, 0), WD_ANY) }),
}));
rule('rec', String.raw`\b(?:on\s+)?(?:${WD_FULL})s(?:${LIST_SEP}(?:${WD_FULL})s)*\b`, (m, c) =>
  excluded(m, c) ? null : { rec: mkRec('WEEKLY', { byday: bydayOf(G(m, 0), WD_FULL) }) },
);
rec(String.raw`(?:every|each)\s+(morning|afternoon|evening|night)\b`, (m) => ({
  rec: mkRec('DAILY'),
  time: PART_OF_DAY[lower(m, 1)]!,
  approx: true,
  partName: lower(m, 1),
}));
rec(String.raw`(?:every|each)\s+(day|week|month|year)\b`, (m) => ({ rec: mkRec(FREQ_OF_UNIT[lower(m, 1)]!), anchorless: true }));
rec(String.raw`\b(daily|weekly|monthly|yearly|annually|biweekly|fortnightly)\b`, (m) => {
  const w = lower(m, 1);
  return { rec: mkRec(FREQ_OF_WORD[w]!, { interval: w === 'biweekly' || w === 'fortnightly' ? 2 : 1 }), anchorless: true };
});

// ---- dates ----
date(String.raw`\bday\s+after\s+tomorrow\b`, (_, c) => ({ date: c.today + 2 }));
date(String.raw`\b(?:to?m{1,2}o?r{1,2}ow|tmr|tmrw|tmw|2morrow|2moro)\b`, (_, c) => ({ date: c.today + 1 }));
date(String.raw`\btoday\b`, (_, c) => ({ date: c.today }));
date(String.raw`\b(?:eod|cob)\b`, (_, c) => ({ date: c.today }));
// "this morning" is today even when the 09:00 default has passed.
date(String.raw`\bthis\s+(morning|afternoon|evening)\b`, (m, c) => ({ date: c.today, time: PART_OF_DAY[lower(m, 1)]!, timeApprox: true, partName: lower(m, 1) }));
date(String.raw`\btonight\b`, (_, c) => ({ date: c.today, time: '20:00', timeApprox: true, partName: 'night' }));
date(String.raw`\b(?:(next|this|coming)\s+)?(${WD_FULL})\b`, (m, c) => {
  const word = lower(m, 1);
  const mode: Mode = word === 'next' ? 'nextWeek' : word === 'this' ? 'onOrAfter' : 'after';
  return { date: weekdayDate(c.today, wdIndex(G(m, 2)), mode) };
});
date(String.raw`\b(tues|thurs?|thu|weds?|fri)\b`, (m, c) => ({ date: weekdayDate(c.today, wdIndex(G(m, 1)), 'after') }));
// "mon" is also a word, so it only counts as Monday before a time or at the end: "dentist mon at 2pm".
date(String.raw`\bmon\b(?=\s+(?:at|morning|afternoon|evening|night)\b|\s*$)`, (_, c) => ({ date: weekdayDate(c.today, 1, 'after') }));
date(String.raw`\b(?:on|next|this)\s+(${WD_ANY})\b`, (m, c) => {
  const v = G(m, 0).toLowerCase();
  const mode: Mode = v.startsWith('next') ? 'nextWeek' : v.startsWith('this') ? 'onOrAfter' : 'after';
  return { date: weekdayDate(c.today, wdIndex(G(m, 1)), mode) };
});
date(String.raw`\b(this|next)\s+weekend\b`, (m, c) => ({ date: weekdayDate(c.today, 6, lower(m, 1) === 'next' ? 'nextWeek' : 'onOrAfter'), approx: true }));
// "in 1 hour 30 minutes", "in an hour and 15 minutes": one span, so the minutes are not left behind.
// "in an hour and a half", "in half an hour".
date(String.raw`\bin\s+(?:an?\s+|one\s+)hour\s+and\s+a\s+half\b`, (_, c) => atOf(c.today, c.nowMin + 90));
date(String.raw`\bin\s+half\s+an\s+hour\b`, (_, c) => atOf(c.today, c.nowMin + 30));
date(String.raw`\bin\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:hours?|hrs?)\s+(?:and\s+)?(\d+)\s+(?:minutes?|mins?)\b`, (m, c) => {
  const h = wordInt(lower(m, 1));
  const mi = Number(G(m, 2));
  if (h == null || h < 1 || h > 2000 || mi > 59 || h * 60 + mi > 100_000) return null;
  return atOf(c.today, c.nowMin + h * 60 + mi);
});
date(String.raw`\bin\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(minute|min|hour|hr|day|week|month)s?\b`, (m, c) => {
  const n = wordInt(lower(m, 1));
  const u = lower(m, 2);
  const unit = u === 'min' ? 'minute' : u === 'hr' ? 'hour' : u;
  if (n == null || n < 1 || n > 100_000) return null;
  if (unit === 'minute' || unit === 'hour') return atOf(c.today, c.nowMin + n * (unit === 'hour' ? 60 : 1));
  return { date: unit === 'month' ? plusMonths(c.today, n) : c.today + n * (unit === 'week' ? 7 : 1) };
});
date(String.raw`\b(?:the\s+)?end\s+of\s+next\s+(week|month|year)\b`, (m, c) => {
  switch (lower(m, 1)) {
    case 'week':
      return { date: weekdayDate(c.today, 5, 'nextWeek'), approx: true };
    case 'month':
      return { date: mk(year(c.today), month0(c.today) + 2, 0) };
    default:
      return { date: mk(year(c.today) + 1, 11, 31) };
  }
});
date(String.raw`\bnext\s+(week|month|year)\b`, (m, c) => {
  const u = lower(m, 1);
  const d = u === 'week' ? weekdayDate(c.today, 1, 'after') : u === 'month' ? mk(year(c.today), month0(c.today) + 1, 1) : mk(year(c.today) + 1, 0, 1);
  return { date: d, approx: true };
});
date(String.raw`\b(?:the\s+)?end\s+of\s+(?:the\s+)?(day|week|month|year|${MONTH})\b`, (m, c) => {
  const u = lower(m, 1);
  const y = year(c.today);
  const mo = month0(c.today);
  switch (u) {
    case 'day':
      return { date: c.today };
    case 'week':
      return { date: weekdayDate(c.today, 5, 'onOrAfter'), approx: true };
    case 'month':
      return { date: mk(y, mo + 1, 0) };
    case 'year':
      return { date: mk(y, 11, 31) };
    default: {
      const k = monthIndex(u);
      const d = mk(y, k + 1, 0);
      return { date: d >= c.today ? d : mk(y + 1, k + 1, 0) };
    }
  }
});
date(String.raw`\b(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?(?!\d)`, (m) => {
  // 25:00 is not a time, so this is not a timestamp.
  if (g(m, 4) != null && (Number(G(m, 4)) > 23 || Number(G(m, 5)) > 59)) return null;
  return { date: explicitDate(Number(G(m, 1)), Number(G(m, 2)) - 1, Number(G(m, 3))), time: g(m, 4) == null ? null : `${G(m, 4)}:${G(m, 5)}` };
});
date(String.raw`\b(?:on\s+)?(?:(?:${WD_ANY})\.?,?\s+)?(?:the\s+)?(${MONTH})\.?\s+${ORDINAL}(?:,?\s+(\d{4}))?\b(?!\s*(?::\d|am\b|pm\b))`, (m, c) => {
  const mo = monthIndex(G(m, 1));
  const day = Number(G(m, 2));
  return { date: g(m, 3) != null ? explicitDate(Number(G(m, 3)), mo, day) : nextMonthDay(c.today, mo, day) };
});
date(String.raw`\b(?:on\s+)?(?:(?:${WD_ANY})\.?,?\s+)?(?:the\s+)?${ORDINAL}\s+(?:of\s+)?(${MONTH})(?:,?\s+(\d{4}))?\b`, (m, c) => {
  const mo = monthIndex(G(m, 2));
  const day = Number(G(m, 1));
  return { date: g(m, 3) != null ? explicitDate(Number(G(m, 3)), mo, day) : nextMonthDay(c.today, mo, day) };
});
date(
  String.raw`\b(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\b(?!-[a-z])(?!\s*(?:cups?|tsp|tbsp|teaspoons?|tablespoons?|oz|ounces?|lbs?|pounds?|inch(?:es)?|miles?|of|full|empty))`,
  (m, c) => {
    const mo = Number(G(m, 1)) - 1;
    const d = Number(G(m, 2));
    // A proper fraction (1/2, 3/4, 1/8) is a quantity unless a date cue comes first: "take 1/2 tablet" but "pay by 1/4".
    const quantity = g(m, 3) == null && Number(G(m, 1)) < d && [2, 3, 4, 8].includes(d) && !dateCue.test(c.text.slice(0, m.index ?? 0));
    if (mo > 11 || d < 1 || d > 31 || quantity) return null;
    if (g(m, 3) == null) return { date: nextMonthDay(c.today, mo, d) };
    const y = Number(G(m, 3));
    return { date: explicitDate(y < 100 ? 2000 + y : y, mo, d) };
  },
);
// Only when the ordinal ends the phrase: "the 2nd draft" and "the 7th street cafe" are not dates.
date(String.raw`\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b(?=\s*(?:$|[,.;:!?)]|\s(?:at|by|and|or|before|after|in|for|morning|afternoon|evening)\b))`, (m, c) => {
  const n = Number(G(m, 1));
  for (let i = 0; i < 3; i++) {
    const t = plusMonths(mk(year(c.today), month0(c.today), 1), i);
    const [ty, tm] = ymd(t);
    if (n <= daysInMonth(ty, tm) && mk(ty, tm, n) >= c.today) return { date: mk(ty, tm, n) };
  }
  return null;
});

// ---- times ----
time(String.raw`\b(?:at\s+)?(${HOUR})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])`, (m) => {
  const t = clock(hourOf(G(m, 1)), g(m, 2) == null ? 0 : Number(G(m, 2)), G(m, 3));
  return t ? { time: t } : null;
});
time(String.raw`\b(at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*(?:am|pm|a\.m|p\.m))`, (m) => {
  const h = Number(G(m, 2));
  const min = Number(G(m, 3));
  const clockLike = h >= 1 && h <= 12 && G(m, 2).length === (h < 10 ? 1 : 2); // no leading zero: could be 12-hour
  // "at 5:30" is the afternoon; "17:30", "09:00" and a bare "5:30" are taken literally, but a bare "7:30" still lets a day
  // part beside it settle the hour ("evening 7:30" is 19:30).
  if (g(m, 1) != null && clockLike && h <= 11) return { time: `${pad(bareHour(h))}:${G(m, 3)}`, approx: true, amb: [h, min] };
  return clockLike ? { time: `${pad(h)}:${G(m, 3)}`, amb: [h, min] } : { time: `${pad(h)}:${G(m, 3)}` };
});
// "half past 8pm", "quarter to 8pm": an offset on a clock that already says am or pm.
time(String.raw`\b(?:at\s+)?(half\s+past|quarter\s+past|quarter\s+to)\s+(${HOUR})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])`, (m) => {
  const h = hourOf(G(m, 2));
  if (!(h >= 1 && h <= 12)) return null;
  const base = (h % 12) * 60 + (lower(m, 3).startsWith('p') ? 720 : 0);
  return { time: hhmm((base + offsetOf(G(m, 1)) + 1440) % 1440) };
});
// "half past 7 in the morning", "quarter to 8 in the evening": the offset and the day part settle one hour together.
time(String.raw`\b(?:at\s+)?(half\s+past|quarter\s+past|quarter\s+to)\s+(${HOUR})\s+(?:in\s+the\s+)?(morning|afternoon|evening|night)\b`, (m) => {
  const h = hourOf(G(m, 2));
  if (!(h >= 1 && h <= 12)) return null;
  return { time: hhmm((dayPartHour(h, lower(m, 3)) * 60 + offsetOf(G(m, 1)) + 1440) % 1440) };
});
// A clock and its day part as one phrase: "6 in the morning", "at 7:05 in the evening", "at 12:30 in the morning" (00:30).
// The lookbehind keeps it from matching the minutes of "7:05" on their own.
time(String.raw`\b(?:at\s+)?(?<![:\d])(${HOUR})(?::([0-5]\d))?\s+(?:in\s+the\s+)?(morning|afternoon|evening|night)\b`, (m) => {
  const h = hourOf(G(m, 1));
  // A bare number needs a clock cue ("at 7 in the evening", "6 in the morning", "7:05 evening"), or "2 night lights"
  // and "3 evening dresses" become times.
  if (!(h >= 1 && h <= 12) || (g(m, 2) == null && !G(m, 0).toLowerCase().startsWith('at') && !inThe.test(G(m, 0)))) return null;
  return { time: hhmm(dayPartHour(h, lower(m, 3)) * 60 + (g(m, 2) == null ? 0 : Number(G(m, 2)))) };
});
const bareClock = (h: number, min: number): Hit | null =>
  h >= 1 && h <= 12 ? { time: `${pad(bareHour(h))}:${pad(min)}`, approx: true, amb: [h, min] } : null;
time(String.raw`\b(?:at\s+)?(${HOUR})\s*o['’]?clock\b`, (m) => bareClock(hourOf(G(m, 1)), 0));
time(String.raw`\b(?:at\s+)?half\s+past\s+(${HOUR})\b`, (m) => bareClock(hourOf(G(m, 1)), 30));
time(String.raw`\b(?:at\s+)?quarter\s+(past|to)\s+(${HOUR})\b`, (m) => {
  const h = hourOf(G(m, 2));
  if (!(h >= 1 && h <= 12)) return null;
  if (lower(m, 1) === 'past') return bareClock(h, 15);
  // Resolve the named hour first ("quarter to 8" is 07:45, as "at 8" is the morning), then step back a quarter.
  return { time: hhmm((bareHour(h) * 60 - 15 + 1440) % 1440), approx: true, amb: [h, -15] };
});
time(String.raw`(?<=\b(?:tomorrow|tonight|today|${WD_FULL})\s)night\b`, () => ({ time: PART_OF_DAY.night!, approx: true, part: true, partName: 'night' }));
time(String.raw`\bat\s+(\d{1,2})\b(?!\s*(?:(?:st|nd|rd|th|am|pm)\b|:|/|\d))`, (m) => bareClock(hourOf(G(m, 1)), 0));
// A spelled-out hour needs a clock-like continuation: "lunch at one tomorrow" is 13:00, "at one point tomorrow" is not a time.
time(
  String.raw`\bat\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?=\s*(?:$|[,.;:!?)]|\s(?:tomorrow|today|tonight|on|in|and|this|next|every|each|morning|afternoon|evening|night|o'?clock)\b))`,
  (m) => bareClock(hourOf(G(m, 1)), 0),
);
time(String.raw`\b(?:at\s+)?(noon|midday|midnight)\b`, (m) => ({ time: lower(m, 1) === 'midnight' ? '00:00' : '12:00' }));
time(String.raw`\b(?:in\s+the\s+)?(morning|afternoon|evening)\b`, (m) => ({ time: PART_OF_DAY[lower(m, 1)]!, approx: true, part: true, partName: lower(m, 1) }));

// ---- parse ----

/** Parse `text` against the wall clock `now` (`YYYY-MM-DDTHH:mm`, local). */
export function parse(text: string, now: string = localClock()): QuickAddParse {
  const [datePart = '', timePart = '00:00'] = now.split('T');
  const [ny = 1970, nm = 1, nd = 1] = datePart.split('-').map(Number);
  const [nh = 0, nmin = 0] = timePart.split(':').map(Number);
  const ctx: Ctx = { today: mk(ny, nm - 1, nd), nowMin: nh * 60 + nmin, text };

  const found: Found[] = [];
  rules.forEach((r, order) => {
    for (const m of text.matchAll(r.re)) {
      const hit = r.fn(m, ctx);
      if (!hit) continue;
      if (r.kind === 'date' && hit.date == null) continue;
      const start = m.index ?? 0;
      found.push({ kind: r.kind, start, end: start + m[0].length, text: m[0], hit, order });
    }
  });
  // Longest span wins; ties go to the earlier-registered rule, which is the more specific one.
  const ranked = found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.order - b.order);
  const picked: Found[] = [];
  for (const f of ranked) if (!picked.some((p) => f.start < p.end && p.start < f.end)) picked.push(f);
  picked.sort((a, b) => a.start - b.start);

  // One of each kind; later dates and times stay in the text for the model to see. Recurrence prefers the
  // span that names days ("on fridays") over a generic one ("weekly"); leftover generic ones are cut.
  // Repeat phrases that describe one repeat are merged: "every 2 weeks ... on wednesdays", "every morning on weekdays",
  // "biweekly on mondays". The base is the most specific one; the rest of its frequency (and any generic or day-part one) joins it.
  const recs = picked.filter((f) => f.kind === 'rec');
  const partRec = recs.find((f) => f.hit.partName != null);
  const base = recs.find((f) => !f.hit.anchorless && f.hit.partName == null) ?? partRec ?? recs[0];
  const [rec, joined]: [Rec | null, Found[]] = base ? mergeRecs(base, recs, text, picked.filter((f) => f.kind !== 'rec')) : [null, []];
  // A day part that did not join the repeat ("... every morning" far from it) stays in the text and does not set the time.
  const activePart = partRec && (partRec === base || joined.includes(partRec)) ? partRec : undefined;
  // The first time phrase wins. A clock time beside a day part refines it: "afternoon at 4pm" is 16:00 and "morning at 7" is
  // 07:00, with only that day part consumed. A later, unrelated time ("tomorrow morning, dinner at 7pm") stays in the text.
  const times = picked.filter((f) => f.kind === 'time');
  // "daily until november 1": a date after "until" ends a repeat; it is not where the repeat starts.
  const firstDate = picked.find((f) => f.kind === 'date' && !(base && untilCue.test(text.slice(0, f.start))));
  const dates = picked.filter((f) => f.kind === 'date');
  // Two phrases are "beside" each other when only spaces and commas separate them, or one date phrase and no comma:
  // "at 7 tomorrow morning" counts, "tomorrow morning, friday at 7pm" does not.
  const adjacent = (a: Found, b: Found): boolean => {
    const [x, y] = a.start < b.start ? [a, b] : [b, a];
    const gap = text.slice(x.end, y.start);
    const inside = dates.filter((d) => d.start >= x.end && d.end <= y.start);
    if (inside.length === 0) return /^[\s,]*$/.test(gap);
    if (gap.includes(',') || inside.length > 1) return false;
    return gap.replace(text.slice(inside[0]!.start, inside[0]!.end), '').trim() === '';
  };
  const head = times[0];
  const partner = head && times.find((t) => t !== head && !!t.hit.part !== !!head.hit.part && adjacent(t, head));
  const pairedTime = partner && head!.hit.part ? partner : head;
  // "call this evening about the meeting at 9am": a clock far from a day part carried by the date is another detail; it stays in the text.
  const firstTime =
    pairedTime && firstDate?.hit.partName != null && !pairedTime.hit.part && !adjacent(firstDate, pairedTime) ? undefined : pairedTime;
  const dayPart = partner ? (head!.hit.part ? head : partner) : undefined;
  const used = picked.filter((f) => f === firstDate || f === firstTime || f === base || joined.includes(f) || f === dayPart);
  let day: Day | null = firstDate?.hit.date ?? null;
  let clockTime: string | null = firstTime?.hit.time ?? firstDate?.hit.time ?? (activePart ?? base)?.hit.time ?? null;
  const amb = firstTime?.hit.amb;
  // "every morning at 7" and "tonight at 9": a day part carried by a repeat or a date span settles the hour the same way.
  // The merged repeat counts as one phrase: "every morning on weekdays at 7" is 07:00 though "on weekdays" sits between.
  const recGroup = base ? [base, ...joined] : [];
  const partOwner = [activePart, firstDate].find(
    (f) =>
      f && f.hit.partName != null && firstTime && !firstTime.hit.part &&
      (f === activePart ? recGroup.some((gr) => adjacent(gr, firstTime)) : adjacent(f, firstTime)),
  );
  const partName = dayPart?.hit.partName ?? partOwner?.hit.partName;
  const resolvedByDayPart = partName != null && amb != null;
  if (partName != null && amb) clockTime = hhmm((dayPartHour(amb[0], partName) * 60 + amb[1] + 1440) % 1440);
  // A repeat's own default time ("every morning" is 09:00) is only a guess when no clock time was given.
  const approx =
    [firstDate, resolvedByDayPart ? undefined : firstTime, firstTime ? undefined : (activePart ?? base)].some((f) => f?.hit.approx) ||
    base?.hit.anchorless === true ||
    (!firstTime && firstDate?.hit.timeApprox === true);

  const timeMin = clockTime ? Number(clockTime.slice(0, 2)) * 60 + Number(clockTime.slice(3)) : null;
  const afterNow = (d: Day) => d > ctx.today || timeMin == null || timeMin > ctx.nowMin;
  if (rec) {
    // The first occurrence is the first day the rule allows on or after the start: an explicit "starting
    // tomorrow" is the lower bound, otherwise today (which only counts while its time is still ahead).
    const anchor = day;
    const from = day ?? ctx.today;
    // Long enough to reach the next aligned step of any interval ("every 3 years starting today").
    const perStep = rec.freq === 'DAILY' ? 2 : rec.freq === 'WEEKLY' ? 8 : rec.freq === 'MONTHLY' ? 32 : rec.freq === 'YEARLY' ? 1500 : 400;
    const searchDays = Math.max(800, perStep * (rec.interval + 1) + 400);
    let hit = false;
    for (let i = 0; i < searchDays; i++) {
      const d = from + i;
      if (matches(rec, d, anchor) && (d !== ctx.today || afterNow(d))) {
        day = d;
        hit = true;
        break;
      }
    }
    if (!hit && anchor != null) day = null; // no aligned day in reach (a leap day eight years out): leave the date to the person
  } else if (day == null && clockTime != null) {
    day = afterNow(ctx.today) ? ctx.today : ctx.today + 1;
  }
  // "tonight at 1am" is after midnight: the next calendar day, not the hour that has already passed.
  if (firstDate?.hit.partName === 'night' && !rec && day != null && clockTime != null && Number(clockTime.slice(0, 2)) < 6) day += 1;

  const cuts = used
    .map((f) => {
      const d = (joined.includes(f) ? danglingJoined : dangling).exec(text.slice(0, f.start));
      return { start: d ? f.start - d[0].length : f.start, end: f.end };
    })
    .sort((a, b) => a.start - b.start);
  let rest = '';
  let at = 0;
  for (const c of cuts) {
    if (c.start >= at) rest += text.slice(at, c.start) + ' ';
    at = Math.max(at, c.end);
  }
  rest += text.slice(Math.min(at, text.length));
  const cleaned = rest.replace(/\s+/g, ' ').replace(spaceBeforePunct, '$1').replace(edgePunct, '');

  return {
    date: day == null ? null : iso(day),
    time: clockTime && /^\d{2}:\d{2}$/.test(clockTime) ? clockTime : null,
    recurrence: rec ? buildRule(rec) : null,
    approx,
    rest: cleaned,
    spans: used.map((f) => ({ kind: f.kind, text: f.text })),
  };
}
