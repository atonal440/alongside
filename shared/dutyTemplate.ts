import * as v from 'valibot';
import type { Brand } from './brand';
import { LocalTimeSchema, parseSchema, TimezoneSchema, type ValidationError } from './parse';
import { err, type Result } from './result';
import { RelativeOffsetSchema, type RelativeOffset } from './temporal';

/**
 * What a routine carries besides its task's own fields: the steps it makes, how early it appears, what a missed one
 * does, and when it counts from completion. Stored on the duty row; docs/shared/schema.md has the columns.
 */
export const DUTY_STEPS_MAX = 50;
export const DUTY_STEP_TITLE_MAX = 200;
export const DUTY_STEP_NOTES_MAX = 2_000;
export const DUTY_STEP_ESTIMATE_MAX = 60_000;
/** The furthest a step's day may be from the occurrence, either way, and the most notice a routine can give. */
export const DUTY_DAYS_MAX = 60;
export const DUTY_REMINDERS_MAX = 5;
export const DUTY_GAP_MAX = 1_000;

/** `keep` leaves an unfinished task where it is when the next occurrence comes; `roll` moves it to the new date. */
export const DUTY_OVERLAP = ['keep', 'roll'] as const;
export const DUTY_GAP_UNITS = ['day', 'week', 'month', 'year'] as const;

const whole = (min: number, max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max));

/** One step of the set. `dayOffset` counts days from the occurrence's local date; null means the step has no date. */
export const DutyStepSchema = v.strictObject({
  title: v.pipe(v.string(), v.maxLength(DUTY_STEP_TITLE_MAX), v.check(value => value.trim().length > 0, 'Expected a non-empty string.')),
  notes: v.nullable(v.pipe(v.string(), v.maxLength(DUTY_STEP_NOTES_MAX))),
  estimateMinutes: v.nullable(whole(1, DUTY_STEP_ESTIMATE_MAX)),
  dayOffset: v.nullable(whole(-DUTY_DAYS_MAX, DUTY_DAYS_MAX)),
});
export type DutyStep = v.InferOutput<typeof DutyStepSchema>;
export const DutyStepsSchema = v.pipe(v.array(DutyStepSchema), v.maxLength(DUTY_STEPS_MAX));

export const DutyLeadDaysSchema = whole(0, DUTY_DAYS_MAX);

/** Counts the next occurrence from when the last one was finished: the gap, and the local time it lands on (null for all day). */
export const DutyAfterDoneSchema = v.strictObject({
  unit: v.picklist(DUTY_GAP_UNITS),
  count: whole(1, DUTY_GAP_MAX),
  timezone: TimezoneSchema,
  time: v.nullable(LocalTimeSchema),
});
export type DutyAfterDone = v.InferOutput<typeof DutyAfterDoneSchema>;

/** Reminders each occurrence's task gets, as offsets from its due date. */
export const DutyRemindSchema = v.pipe(v.array(RelativeOffsetSchema), v.maxLength(DUTY_REMINDERS_MAX));
export type DutyRemind = v.InferOutput<typeof DutyRemindSchema>;

export type DutyStepsText = Brand<string, 'DutyStepsText'>;
export type DutyAfterDoneText = Brand<string, 'DutyAfterDoneText'>;
export type DutyRemindText = Brand<string, 'DutyRemindText'>;

// The single stored spelling of each: fixed key order, so equal values are equal text.
export const dutyStepsText = (steps: readonly DutyStep[]): DutyStepsText =>
  JSON.stringify(steps.map(({ title, notes, estimateMinutes, dayOffset }) => ({ title, notes, estimateMinutes, dayOffset }))) as DutyStepsText;
export const dutyAfterDoneText = ({ unit, count, timezone, time }: DutyAfterDone): DutyAfterDoneText =>
  JSON.stringify({ unit, count, timezone, time }) as DutyAfterDoneText;
const offset = (value: RelativeOffset) => (value.kind === 'elapsed_minutes'
  ? { kind: value.kind, minutes: value.minutes }
  : { kind: value.kind, days: value.days, localTime: value.localTime });
export const dutyRemindText = (remind: DutyRemind): DutyRemindText => JSON.stringify(remind.map(offset)) as DutyRemindText;

const fromText = <S extends v.GenericSchema>(schema: S) => (text: string): Result<v.InferOutput<S>, ValidationError[]> => {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch {
    return err([{ path: [], code: 'invalid_json', message: 'Expected JSON.' }]);
  }
  return parseSchema(schema, raw);
};
export const parseDutyStepsText = fromText(DutyStepsSchema);
export const parseDutyAfterDoneText = fromText(DutyAfterDoneSchema);
export const parseDutyRemindText = fromText(DutyRemindSchema);

/** A stored column: JSON text that is already in its one spelling. Output stays text. */
const storedText = <T, Text extends string>(parse: (text: string) => Result<T, ValidationError[]>, spell: (value: T) => Text, what: string) => v.pipe(
  v.string(),
  v.check(text => {
    const parsed = parse(text);
    return parsed.ok && spell(parsed.value) === text;
  }, `Expected canonical JSON of ${what}.`),
  v.transform(value => value as Text),
);

/** What these columns hold on a routine that uses none of them, which is every one made before they existed. */
export const EMPTY_DUTY_TEMPLATE_FIELDS = {
  steps: dutyStepsText([]), lead_days: 0, overlap: 'keep', after_done: null, remind: dutyRemindText([]),
} as const;

/** Rows from before these columns stay in the feed, receipts, exports and each app's copy, so a missing field reads as empty. */
export const dutyTemplateEntries = {
  steps: v.optional(storedText(parseDutyStepsText, dutyStepsText, `at most ${DUTY_STEPS_MAX} steps`), EMPTY_DUTY_TEMPLATE_FIELDS.steps),
  lead_days: v.optional(DutyLeadDaysSchema, EMPTY_DUTY_TEMPLATE_FIELDS.lead_days),
  overlap: v.optional(v.picklist(DUTY_OVERLAP), EMPTY_DUTY_TEMPLATE_FIELDS.overlap),
  after_done: v.optional(v.nullable(storedText(parseDutyAfterDoneText, dutyAfterDoneText, 'a gap to repeat after')), EMPTY_DUTY_TEMPLATE_FIELDS.after_done),
  remind: v.optional(storedText(parseDutyRemindText, dutyRemindText, `at most ${DUTY_REMINDERS_MAX} reminder offsets`), EMPTY_DUTY_TEMPLATE_FIELDS.remind),
};
