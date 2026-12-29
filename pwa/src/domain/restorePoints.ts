import type { RestorePoint, RestorePoints, RollbackTarget } from '@shared/wire/restorePoints';
import type { RestoreCounts } from '@shared/wire/workspaceRestore';
import { parseEventInstant } from '@shared/parse';

/** "011_duty_sets" reads as "duty sets". */
export const migrationName = (id: string): string => id.replace(/^\d+_/, '').replaceAll('_', ' ');

const names = (ids: readonly string[]): string => ids.map(migrationName).join(', ');

export function pointLabel(point: RestorePoint): string {
  switch (point.reason) {
    case 'migration': return `Before the database change: ${names(point.migrations)}`;
    case 'import': return 'Before restoring from a file';
    case 'rollback': return 'Before going back';
  }
}

const TIME: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
export const pointTime = (at: string): string => new Date(at).toLocaleString(undefined, TIME);

/** One place to go back to, whether it was kept automatically or typed in. */
export interface Choice {
  target: RollbackTarget;
  at: string;
  reapplies: string[];
  newer: string[];
}

export const choicePoint = (point: RestorePoint): Choice =>
  ({ target: { bookmark: point.bookmark }, at: point.at, reapplies: point.reapplies, newer: point.newer });

/** A `datetime-local` value, read in this device's time zone. Null when it is not a time that can be restored. */
export function choiceAt(value: string, state: RestorePoints, now: Date): Choice | null {
  const time = value === '' ? NaN : new Date(value).getTime();
  if (Number.isNaN(time) || state.earliest === null || time < Date.parse(state.earliest) || time > now.getTime()) return null;
  const at = parseEventInstant(new Date(time).toISOString());
  if (!at.ok) return null;
  // Every event that changes the database's shape leaves a point, so the next point after this time has the shape it had then.
  const next = state.points.filter(point => Date.parse(point.at) >= time).at(-1);
  // Without one, go by when each change ran. That is no use otherwise: a change made again after a rollback has the later date.
  const later = state.migrations.filter(migration => Date.parse(migration.at) > time).map(migration => migration.id);
  return { target: { at: at.value }, at: at.value, reapplies: next?.reapplies ?? later, newer: next?.newer ?? state.newer };
}

export function rollbackLines(choice: Choice): string[] {
  return [
    'Everything changed after that moment is undone, on all your devices.',
    ...(choice.reapplies.length > 0
      ? [`This version of Alongside makes this database change again right away: ${names(choice.reapplies)}. To undo the change too, revert its pull request first and come back once that is deployed.`]
      : []),
    ...(choice.newer.length > 0
      ? [`That moment has a database change this version does not know: ${names(choice.newer)}. Deploy the version that has it first, or some things may not load.`]
      : []),
    'This moment is kept as a restore point too, so you can undo it for 30 days.',
  ];
}

const FAMILIES: [keyof RestoreCounts, string][] = [
  ['tasks', 'Tasks'], ['projects', 'Projects'], ['duties', 'Routines'], ['reminders', 'Reminders'], ['tags', 'Tags'], ['filters', 'Saved filters'], ['links', 'Links'],
];

/** "Tasks: 149 now, 140 in the file", for what either side has. */
export const restoreLines = (now: RestoreCounts, file: RestoreCounts): string[] =>
  FAMILIES.filter(([family]) => now[family] > 0 || file[family] > 0).map(([family, label]) => `${label}: ${now[family]} now, ${file[family]} in the file`);

/** alongside-2026-12-29-0205.json, in local time. */
export function exportFileName(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `alongside-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.json`;
}

/** The value a `datetime-local` input takes for this moment. */
export function localInputValue(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}
