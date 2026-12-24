import * as v from 'valibot';
import {
  mergeEvents, StoredCalendarEventSchema, type CalendarEvent, type CalendarSource, type CalendarView, type StoredCalendarEvent,
} from '@shared/calendar';
import { parseSchema } from '@shared/parse';
import { queryFirst, queryRows, SqlFlagSchema } from '../workspace/db';
import type { SqlDriver } from '../workspace/sqlDriver';
import type { GoogleCalendarEntry } from './google';

const ConnectionRowSchema = v.strictObject({
  connection_id: v.string(),
  refresh_token: v.string(),
  signed_out: SqlFlagSchema,
  assistants: SqlFlagSchema,
  refreshed_at: v.nullable(v.string()),
  checked_at: v.nullable(v.string()),
  problem: v.nullable(v.string()),
});
export type Connection = v.InferOutput<typeof ConnectionRowSchema>;

const SignInRowSchema = v.strictObject({
  code_verifier: v.string(), redirect_uri: v.string(), return_to: v.string(), expires_at: v.number(),
});
export type SignIn = v.InferOutput<typeof SignInRowSchema>;

const SourceRowSchema = v.strictObject({
  id: v.string(), name: v.string(), color: v.nullable(v.string()), is_primary: SqlFlagSchema, selected: SqlFlagSchema, events_json: v.string(),
});

export const readConnection = (driver: SqlDriver): Connection | null => queryFirst(driver, ConnectionRowSchema, 'google_connection',
  'SELECT connection_id, refresh_token, signed_out, assistants, refreshed_at, checked_at, problem FROM google_connection WHERE id = 1');

export function startSignIn(driver: SqlDriver, input: SignIn & { state_hash: string }, now: number): void {
  driver.transactionSync(() => {
    driver.run('DELETE FROM google_sign_ins WHERE expires_at <= ?', now);
    driver.run('INSERT INTO google_sign_ins (state_hash, code_verifier, redirect_uri, return_to, expires_at) VALUES (?, ?, ?, ?, ?)',
      input.state_hash, input.code_verifier, input.redirect_uri, input.return_to, input.expires_at);
  });
}

/** A sign-in works once. */
export const takeSignIn = (driver: SqlDriver, stateHash: string): SignIn | null => queryFirst(driver, SignInRowSchema, 'google_sign_ins',
  'DELETE FROM google_sign_ins WHERE state_hash = ? RETURNING code_verifier, redirect_uri, return_to, expires_at', stateHash);

/** Connecting again keeps the settings, but not the events: it may be another account, which `saveCalendars` finds out. */
export function saveConnection(driver: SqlDriver, connectionId: string, refreshToken: string): void {
  driver.transactionSync(() => {
    driver.run(
      `INSERT INTO google_connection (id, connection_id, refresh_token) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET connection_id = excluded.connection_id, refresh_token = excluded.refresh_token,
         signed_out = 0, refreshed_at = NULL, checked_at = NULL, problem = NULL`,
      connectionId, refreshToken,
    );
    driver.run("UPDATE calendar_sources SET events_json = '[]'");
  });
}

export function deleteConnection(driver: SqlDriver): void {
  driver.transactionSync(() => {
    for (const table of ['google_connection', 'google_sign_ins', 'calendar_sources']) driver.run(`DELETE FROM ${table}`);
  });
}

/** Write down how a refresh ended without new events. */
export function recordProblem(driver: SqlDriver, connectionId: string, input: { problem: string; signedOut: boolean; at: string }): void {
  driver.run('UPDATE google_connection SET problem = ?, signed_out = ?, checked_at = ? WHERE id = 1 AND connection_id = ?',
    input.problem, input.signedOut ? 1 : 0, input.at, connectionId);
}

/** Make the stored calendars match Google's list, and return the ones to read. A new one is shown if Google shows it. */
export function saveCalendars(driver: SqlDriver, connectionId: string, entries: readonly GoogleCalendarEntry[]): string[] {
  return driver.transactionSync(() => {
    if (readConnection(driver)?.connection_id !== connectionId) return [];
    const oldPrimary = readRows(driver).find(row => row.is_primary === 1)?.id;
    if (oldPrimary !== undefined && oldPrimary !== entries.find(entry => entry.primary)?.id) {
      // Another Google account: what was chosen for the first one does not carry over.
      driver.run('DELETE FROM calendar_sources');
      setAssistants(driver, false);
    }
    const stored = new Map(readRows(driver).map(row => [row.id, row]));
    for (const { id, name, color, primary, shownInGoogle } of entries) {
      const row = stored.get(id);
      stored.delete(id);
      if (row === undefined) {
        driver.run('INSERT INTO calendar_sources (id, name, color, is_primary, selected) VALUES (?, ?, ?, ?, ?)', id, name, color, primary ? 1 : 0, primary || shownInGoogle ? 1 : 0);
      } else if (row.name !== name || row.color !== color || row.is_primary !== (primary ? 1 : 0)) {
        driver.run('UPDATE calendar_sources SET name = ?, color = ?, is_primary = ? WHERE id = ?', name, color, primary ? 1 : 0, id);
      }
    }
    for (const id of stored.keys()) driver.run('DELETE FROM calendar_sources WHERE id = ?', id);
    return readRows(driver).filter(row => row.selected === 1).map(row => row.id);
  });
}

/** Keep what was read, unless the person has connected again or disconnected since. */
export function saveEvents(driver: SqlDriver, connectionId: string, read: ReadonlyMap<string, readonly StoredCalendarEvent[]>, input: { problem: string | null; at: string }): void {
  driver.transactionSync(() => {
    if (readConnection(driver)?.connection_id !== connectionId) return;
    for (const [id, events] of read) {
      const text = JSON.stringify(events);
      // A calendar hidden while it was being read stays empty.
      driver.run('UPDATE calendar_sources SET events_json = ? WHERE id = ? AND selected = 1 AND events_json != ?', text, id, text);
    }
    driver.run('UPDATE google_connection SET problem = ?, signed_out = 0, checked_at = ?, refreshed_at = COALESCE(?, refreshed_at) WHERE id = 1',
      input.problem, input.at, input.problem === null ? input.at : null);
  });
}

/** Show exactly these calendars. A hidden one loses its copied events at once. */
export function selectCalendars(driver: SqlDriver, ids: readonly string[]): void {
  driver.transactionSync(() => {
    for (const { id, selected } of readRows(driver)) {
      const wanted = ids.includes(id);
      if (wanted !== (selected === 1)) driver.run("UPDATE calendar_sources SET selected = ?, events_json = '[]' WHERE id = ?", wanted ? 1 : 0, id);
    }
  });
}

export function setAssistants(driver: SqlDriver, allowed: boolean): void {
  driver.run('UPDATE google_connection SET assistants = ? WHERE id = 1', allowed ? 1 : 0);
}

const readRows = (driver: SqlDriver) => queryRows(driver, SourceRowSchema, 'calendar_sources',
  'SELECT id, name, color, is_primary, selected, events_json FROM calendar_sources ORDER BY is_primary DESC, name, id');

function readSources(driver: SqlDriver): (CalendarSource & { events: StoredCalendarEvent[] })[] {
  return readRows(driver).map(row => {
    const events = parseSchema(v.array(StoredCalendarEventSchema), JSON.parse(row.events_json));
    // An older shape is replaced by the next refresh.
    return { id: row.id, name: row.name, color: row.color, primary: row.is_primary === 1, selected: row.selected === 1, events: events.ok ? events.value : [] };
  });
}

export function readCalendarView(driver: SqlDriver, input: { setUp: boolean; redirectUri: string }): CalendarView {
  const connection = readConnection(driver);
  const sources = connection === null ? [] : readSources(driver);
  return {
    state: connection === null ? (input.setUp ? 'not_connected' : 'not_set_up')
      : connection.signed_out === 1 || !input.setUp ? 'reconnect' : 'connected',
    redirectUri: input.redirectUri,
    refreshedAt: connection?.refreshed_at ?? null,
    problem: connection?.problem ?? null,
    assistants: connection?.assistants === 1,
    calendars: sources.map(({ events: _events, ...source }) => source),
    events: mergeEvents(sources),
  };
}

/** What an assistant may read: nothing until the owner allows it. */
export type AssistantCalendar =
  | { access: 'not_connected' | 'not_allowed' }
  | { access: 'allowed'; refreshedAt: string | null; problem: string | null; calendars: CalendarSource[]; events: CalendarEvent[] };

export function readAssistantCalendar(driver: SqlDriver): AssistantCalendar {
  const connection = readConnection(driver);
  if (connection === null) return { access: 'not_connected' };
  if (connection.assistants !== 1) return { access: 'not_allowed' };
  const { refreshedAt, problem, calendars, events } = readCalendarView(driver, { setUp: true, redirectUri: '' });
  return { access: 'allowed', refreshedAt, problem, calendars, events };
}
