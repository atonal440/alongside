/**
 * Quick-add text parsing: dates, times and recurrence from free text. The parser is the Android app's, written once in
 * Kotlin (`quickadd/`) and compiled to JavaScript, so both clients read "every other friday at 9" the same way.
 * The module is loaded on first use because it is ~46 KB gzipped and capture is not on the startup path.
 */

export interface QuickAddSpan {
  kind: string;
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

type KotlinParser = (text: string, now: string) => string;
let loaded: Promise<KotlinParser> | undefined;

function loadParser(): Promise<KotlinParser> {
  loaded ??= import('quickadd-kotlin').then((m) => m.parseQuickAdd);
  return loaded;
}

/** Wall-clock `YYYY-MM-DDTHH:mm` in the browser's own zone, which is what the parser resolves "tomorrow" against. */
export function localClock(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export async function parseQuickAdd(text: string, now: string = localClock()): Promise<QuickAddParse> {
  const parse = await loadParser();
  return JSON.parse(parse(text, now)) as QuickAddParse;
}
