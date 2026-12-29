import * as v from 'valibot';
import type { RollbackTarget } from '@shared/wire/restorePoints';
import { CommandError } from '../domain/commands';
import { SyncMetadataRowSchema, queryFirst, queryOne, queryRows } from './db';
import { WORKSPACE_MIGRATIONS, appliedWorkspaceMigrations, applyWorkspaceMigrations } from './migrations';
import type { SqlDriver, SqlRow } from './sqlDriver';

/**
 * Restore points: bookmarks into the 30 days of history Cloudflare keeps for this object's SQLite
 * database, kept automatically before anything that is hard to take back. See docs/worker/restore-points.md.
 */

const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

/** The point-in-time recovery part of `DurableObjectStorage`. */
export interface PointInTimeStorage {
  getCurrentBookmark(): Promise<string>;
  getBookmarkForTime(timestamp: number | Date): Promise<string>;
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
}

// Created outside the numbered migrations: a point has to be written before they run.
const RESTORE_POINTS_TABLE = `CREATE TABLE IF NOT EXISTS _restore_points (
  bookmark   TEXT PRIMARY KEY,
  at         TEXT NOT NULL,
  reason     TEXT NOT NULL,
  migrations TEXT NOT NULL,
  schema_ids TEXT NOT NULL
)`;

// `pending` is written just before the restart, so finding it afterwards means the database did not go back.
// `done` is written by the last step, so that step can run any number of times.
const MARKER_TABLE = "CREATE TABLE IF NOT EXISTS _rollback_marker (marker TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('pending','done')))";
const MarkerRowSchema = v.strictObject({ state: v.picklist(['pending', 'done']) });

const IdListSchema = v.pipe(v.string(), v.parseJson(), v.array(v.string()));
const RestorePointRowSchema = v.strictObject({
  bookmark: v.string(),
  at: v.string(),
  reason: v.picklist(['migration', 'import', 'rollback']),
  migrations: IdListSchema,
  schema_ids: IdListSchema,
});
export type StoredRestorePoint = v.InferOutput<typeof RestorePointRowSchema>;

export interface RestoreState {
  available: boolean;
  earliest: string | null;
  points: StoredRestorePoint[];
  applied: { id: string; applied_at: string }[];
}

/**
 * What a rollback must not take back with it. The object that finishes a rollback can run an older
 * version than the one that prepared it, so only ever add optional fields here.
 */
const AnyRowSchema = v.record(v.string(), v.union([v.string(), v.number(), v.null()]));
const RollbackCarrySchema = v.object({
  marker: v.string(),
  /** The moment to go back to. */
  bookmark: v.string(),
  startedAt: v.string(),
  epoch: v.number(),
  /** The highest revision and structural revision handed out so far. */
  revision: v.number(),
  structuralRevision: v.number(),
  undo: v.string(),
  points: v.array(v.object({ ...RestorePointRowSchema.entries, migrations: v.array(v.string()), schema_ids: v.array(v.string()) })),
  /** Kept as they are now, so connected assistants stay connected and revoked ones stay revoked. */
  oauth: v.record(v.string(), v.array(AnyRowSchema)),
  /** Reminders that already went off, so they do not go off again. */
  firings: v.array(AnyRowSchema),
});
export type RollbackCarry = v.InferOutput<typeof RollbackCarrySchema>;

/** A stored value can hold about 2 MB, and years of reminders can take more. Two bytes a character at most. */
const JOURNAL_CHUNK = 500_000;

export const splitCarry = (carry: RollbackCarry): string[] => {
  const text = JSON.stringify(carry);
  return Array.from({ length: Math.ceil(text.length / JOURNAL_CHUNK) }, (_, i) => text.slice(i * JOURNAL_CHUNK, (i + 1) * JOURNAL_CHUNK));
};

export const joinCarry = (chunks: readonly string[]): RollbackCarry | null =>
  chunks.length === 0 ? null : v.parse(v.pipe(v.string(), v.parseJson(), RollbackCarrySchema), chunks.join(''));

/** A row passed through as it is, whatever columns this version of the table has. */
const allRows = (driver: SqlDriver, table: string) => queryRows(driver, AnyRowSchema, table, `SELECT * FROM ${table}`);

const HighestRowSchema = v.strictObject({ revision: v.number(), structuralRevision: v.number() });

const OAUTH_TABLES = ['oauth_clients', 'oauth_codes', 'oauth_tokens'] as const;

const cutoffIso = (now: Date): string => new Date(now.getTime() - HISTORY_MS).toISOString();

function listPoints(driver: SqlDriver, now: Date): StoredRestorePoint[] {
  driver.run(RESTORE_POINTS_TABLE);
  return queryRows(driver, RestorePointRowSchema, '_restore_points',
    'SELECT bookmark, at, reason, migrations, schema_ids FROM _restore_points WHERE at > ? ORDER BY at DESC, bookmark DESC', cutoffIso(now));
}

function insertPoint(driver: SqlDriver, point: StoredRestorePoint): void {
  driver.run('INSERT OR IGNORE INTO _restore_points (bookmark, at, reason, migrations, schema_ids) VALUES (?, ?, ?, ?, ?)',
    point.bookmark, point.at, point.reason, JSON.stringify(point.migrations), JSON.stringify(point.schema_ids));
}

/** The bookmark for this moment, or null where the storage keeps no history: local development counts writes but leaves the last part zero. */
export async function usableBookmark(storage: PointInTimeStorage): Promise<string | null> {
  try {
    const bookmark = await storage.getCurrentBookmark();
    return /[^0-][^-]*$/.test(bookmark) ? bookmark : null;
  } catch (cause) {
    console.error('restore points: no bookmark for this moment', cause);
    return null;
  }
}

export function recordRestorePoint(
  driver: SqlDriver,
  point: { bookmark: string; reason: StoredRestorePoint['reason']; migrations?: string[] },
  now = new Date(),
): void {
  driver.run(RESTORE_POINTS_TABLE);
  driver.run('DELETE FROM _restore_points WHERE at <= ?', cutoffIso(now));
  insertPoint(driver, {
    bookmark: point.bookmark,
    at: now.toISOString(),
    reason: point.reason,
    migrations: point.migrations ?? [],
    schema_ids: appliedWorkspaceMigrations(driver).map(row => row.id),
  });
}

/**
 * Runs pending database changes, keeping a restore point first when there is data to protect. A missing
 * bookmark does not stop the change: any time in the last 30 days can still be restored by its time.
 */
export async function migrateWithRestorePoint(
  driver: SqlDriver,
  storage: PointInTimeStorage,
  migrate: (driver: SqlDriver) => void = applyWorkspaceMigrations,
  known: readonly { id: string }[] = WORKSPACE_MIGRATIONS,
): Promise<void> {
  const applied = new Set(appliedWorkspaceMigrations(driver).map(row => row.id));
  const pending = known.map(migration => migration.id).filter(id => !applied.has(id));
  const bookmark = pending.length > 0 && applied.size > 0 ? await usableBookmark(storage) : null;
  if (bookmark !== null) recordRestorePoint(driver, { bookmark, reason: 'migration', migrations: pending });
  try {
    migrate(driver);
  } catch (cause) {
    // The object retries this at every start. Without this, each try would leave one more identical point.
    if (bookmark !== null && appliedWorkspaceMigrations(driver).length === applied.size) {
      driver.run('DELETE FROM _restore_points WHERE bookmark = ?', bookmark);
    }
    throw cause;
  }
}

export async function readRestoreState(driver: SqlDriver, storage: PointInTimeStorage, now = new Date()): Promise<RestoreState> {
  const applied = appliedWorkspaceMigrations(driver);
  // Before its first migration this object was empty, so an older time would restore nothing at all.
  const first = applied[0]?.applied_at;
  // Not asked with `getBookmarkForTime`: that refuses even the present while a database is only minutes old.
  const available = first !== undefined && await usableBookmark(storage) !== null;
  if (!available) return { available: false, earliest: null, points: [], applied };
  // An hour inside the limit, so the oldest time on offer is still there when it is chosen.
  const oldest = new Date(now.getTime() - HISTORY_MS + 60 * 60 * 1000).toISOString();
  return { available, earliest: first > oldest ? first : oldest, points: listPoints(driver, now), applied };
}

function refused(code: string, message: string, recoveryHint: string, status = 409): CommandError {
  return new CommandError({ code, path: ['target'], message, retryable: false, recoveryHint }, status);
}

/**
 * Collects what has to survive a rollback. It does not ask the storage to go back yet: Cloudflare allows that
 * once per session and offers no way to take it back, so `goBack` does it right before the restart. The caller
 * must keep every other request out from before this runs until then, or their writes are lost.
 */
export async function prepareRollback(
  driver: SqlDriver,
  storage: PointInTimeStorage,
  target: RollbackTarget,
  now = new Date(),
): Promise<RollbackCarry> {
  const state = await readRestoreState(driver, storage, now);
  if (!state.available || state.earliest === null) {
    throw refused('rollback_unavailable', 'This server keeps no history to go back to.', 'Restore an export instead.');
  }
  if ('at' in target && (Date.parse(target.at) < Date.parse(state.earliest) || Date.parse(target.at) > now.getTime())) {
    throw refused('restore_time_out_of_range', `Choose a time between ${state.earliest} and now.`, 'Choose another time.', 400);
  }
  let bookmark: string;
  try {
    // A bookmark need not be in the list: the undo bookmark in the log must work when the list was lost.
    bookmark = 'at' in target ? await storage.getBookmarkForTime(Date.parse(target.at)) : target.bookmark;
  } catch (cause) {
    throw unknownPoint(cause);
  }
  const { epoch } = queryOne(driver, SyncMetadataRowSchema, 'sync_metadata:rollback', 'SELECT epoch, watermark FROM sync_metadata WHERE id=1');
  const highest = queryOne(driver, HighestRowSchema, 'revisions:rollback', `SELECT
    (SELECT MAX(revision) FROM (SELECT revision FROM entity_versions UNION ALL SELECT revision FROM sync_aux_versions
      UNION ALL SELECT revision FROM planning_settings UNION ALL SELECT 0)) AS revision,
    (SELECT structural_revision FROM workspace_versions WHERE id=1) AS structuralRevision`);
  const marker = crypto.randomUUID();
  const startedAt = now.toISOString();
  const carry = {
    marker,
    bookmark,
    startedAt,
    epoch,
    ...highest,
    points: listPoints(driver, now),
    oauth: Object.fromEntries(OAUTH_TABLES.map(table => [table, allRows(driver, table)])),
    firings: allRows(driver, 'reminder_firings'),
  };
  driver.run(MARKER_TABLE);
  driver.run('DELETE FROM _rollback_marker');
  driver.run('INSERT INTO _rollback_marker (marker, state) VALUES (?, \'pending\')', marker);
  const undo = await storage.getCurrentBookmark();
  const point: StoredRestorePoint = { bookmark: undo, at: startedAt, reason: 'rollback', migrations: [], schema_ids: state.applied.map(row => row.id) };
  return { ...carry, undo, points: [point, ...carry.points] };
}

/** Once this resolves, the next start goes back, whatever happens: restart at once. */
export async function goBack(storage: PointInTimeStorage, carry: RollbackCarry): Promise<void> {
  try {
    await storage.onNextSessionRestoreBookmark(carry.bookmark);
  } catch (cause) {
    throw unknownPoint(cause);
  }
}

function unknownPoint(cause: unknown): CommandError {
  console.error('rollback: storage refused the target', cause);
  return refused('restore_point_not_found', 'Cloudflare could not find that point. Points are kept for 30 days.', 'List the restore points again and choose another.', 404);
}

function insertRow(driver: SqlDriver, table: string, row: SqlRow): void {
  const columns = Object.keys(row);
  driver.run(
    `INSERT OR IGNORE INTO ${table} (${columns.map(column => `"${column}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
    ...columns.map(column => row[column]!),
  );
}

/** Runs on the restored database, and is safe to repeat. False, changing nothing, when the database did not go back. */
export function finishRollback(driver: SqlDriver, carry: RollbackCarry): boolean {
  driver.run(MARKER_TABLE);
  const seen = queryFirst(driver, MarkerRowSchema, '_rollback_marker', 'SELECT state FROM _rollback_marker WHERE marker = ?', carry.marker);
  if (seen !== null) return seen.state === 'done';
  driver.transactionSync(() => {
    driver.run('DELETE FROM _rollback_marker');
    driver.run("INSERT INTO _rollback_marker (marker, state) VALUES (?, 'done')", carry.marker);
    // Above every epoch handed out before the rollback, so no app mistakes its own copy for this one.
    driver.run('UPDATE sync_metadata SET epoch = MAX(epoch, ?) + 1 WHERE id = 1', carry.epoch);
    driver.run(RESTORE_POINTS_TABLE);
    for (const point of carry.points) insertPoint(driver, point);
    const keep = (label: string, rows: () => void) => {
      try {
        driver.transactionSync(rows);
      } catch (cause) {
        console.error(`rollback: could not carry over ${label}`, cause);
      }
    };
    // Revisions went back too. Lift them above all that were handed out, so that a change an app queued before
    // the rollback is refused as a conflict instead of matching a number that now stands for something else.
    keep('revisions', () => {
      driver.run('UPDATE planning_settings SET revision = MAX(revision, ?) + 1', carry.revision);
      driver.run('UPDATE entity_versions SET revision = MAX(revision, ?) + 1', carry.revision);
      driver.run("UPDATE sync_aux_versions SET revision = MAX(revision, ?) + 1 WHERE entity IN ('preference', 'planning_settings')", carry.revision);
      driver.run('UPDATE workspace_versions SET structural_revision = MAX(structural_revision, ?) + 1', carry.structuralRevision);
    });
    for (const table of OAUTH_TABLES) {
      driver.run(`DELETE FROM ${table}`);
      // Rows that no longer fit leave the table empty: assistants then sign in again, and nothing revoked returns.
      keep(table, () => { for (const row of carry.oauth[table] ?? []) insertRow(driver, table, row); });
    }
    keep('reminder_firings', () => {
      for (const { id: _id, ...row } of carry.firings) insertRow(driver, 'reminder_firings', row);
    });
  });
  return true;
}
