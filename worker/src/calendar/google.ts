import * as v from 'valibot';
import { StoredCalendarEventSchema, type StoredCalendarEvent } from '@shared/calendar';
import { parseSchema } from '@shared/parse';

/** The Google requests that calendar reading needs, with replies checked and turned into Alongside's own shapes. */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API_URL = 'https://www.googleapis.com/calendar/v3';
const TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
/** A calendar is stored in one row, and a row holds at most 2 MB. */
const MAX_STORED_BYTES = 1_500_000;
const TOO_MANY = 'A calendar has too many events to copy. Hide it in the calendar settings.';

/** Both only read. */
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
] as const;

export interface GoogleClient {
  id: string;
  secret: string;
}

/**
 * `signed_out`: the sign-in no longer works and only connecting again helps. `client`: the client ID or secret is wrong.
 * `temporary`: worth trying again later.
 */
export type GoogleFailure = 'signed_out' | 'client' | 'temporary';
export class GoogleError extends Error {
  constructor(readonly failure: GoogleFailure, message: string, readonly status: number | null = null) {
    super(message);
    this.name = 'GoogleError';
  }
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export function googleSignInUrl(input: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
    // Together these make Google hand out a refresh token every time, not only the first.
    access_type: 'offline',
    prompt: 'consent',
  })}`;
}

const TokenSchema = v.object({
  access_token: v.pipe(v.string(), v.minLength(1)),
  expires_in: v.pipe(v.number(), v.minValue(0)),
  refresh_token: v.optional(v.string()),
  scope: v.optional(v.string()),
});
const TokenErrorSchema = v.object({ error: v.string() });
export type GoogleTokens = v.InferOutput<typeof TokenSchema>;

async function send(fetcher: Fetcher, url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  let response: Response;
  let text: string;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await response.text();
  } catch {
    throw new GoogleError('temporary', 'Google did not answer.');
  }
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* The status says enough. */ }
  return { status: response.status, body };
}

async function requestTokens(fetcher: Fetcher, client: GoogleClient, grant: Record<string, string>): Promise<GoogleTokens> {
  const { status, body } = await send(fetcher, TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...grant }).toString(),
  });
  if (status === 200) {
    const tokens = parseSchema(TokenSchema, body);
    if (tokens.ok) return tokens.value;
    throw new GoogleError('temporary', 'Google sent a sign-in reply that could not be read.', status);
  }
  const reply = parseSchema(TokenErrorSchema, body);
  const code = reply.ok ? reply.value.error : null;
  if (code === 'invalid_grant') throw new GoogleError('signed_out', 'Google no longer accepts this sign-in.', status);
  if (code === 'unauthorized_client' && grant.grant_type === 'refresh_token') {
    throw new GoogleError('signed_out', 'The sign-in was made with another Google client ID than the server has now.', status);
  }
  if (code === 'invalid_client' || code === 'unauthorized_client') {
    throw new GoogleError('client', 'Google does not accept the client ID and secret saved on the server.', status);
  }
  throw new GoogleError('temporary', `Google refused the sign-in (${status}).`, status);
}

export const exchangeCode = (fetcher: Fetcher, client: GoogleClient, input: { code: string; codeVerifier: string; redirectUri: string }) =>
  requestTokens(fetcher, client, { grant_type: 'authorization_code', code: input.code, code_verifier: input.codeVerifier, redirect_uri: input.redirectUri });

export const refreshAccess = (fetcher: Fetcher, client: GoogleClient, refreshToken: string) =>
  requestTokens(fetcher, client, { grant_type: 'refresh_token', refresh_token: refreshToken });

/** Tell Google to forget the sign-in. False if it could not be told. */
export async function revokeSignIn(fetcher: Fetcher, refreshToken: string): Promise<boolean> {
  try {
    const { status } = await send(fetcher, REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }).toString(),
    });
    // 400 means it was already invalid.
    return status === 200 || status === 400;
  } catch {
    return false;
  }
}

const PageSchema = v.object({ items: v.optional(v.array(v.unknown()), []), nextPageToken: v.optional(v.string()) });

async function readAll(fetcher: Fetcher, accessToken: string, path: string, params: Record<string, string>): Promise<unknown[]> {
  const items: unknown[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ ...params, ...(pageToken === undefined ? {} : { pageToken }) });
    const { status, body } = await send(fetcher, `${API_URL}${path}?${query}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (status === 401) throw new GoogleError('temporary', 'Google refused the request.', status);
    if (status === 403) throw new GoogleError('temporary', 'Google refused the request. If this is a new setup, check that the Google Calendar API is turned on in your Google Cloud project.', status);
    if (status !== 200) throw new GoogleError('temporary', `Google Calendar had a problem (${status}).`, status);
    const parsed = parseSchema(PageSchema, body);
    if (!parsed.ok) throw new GoogleError('temporary', 'Google sent a list that could not be read.', status);
    items.push(...parsed.value.items);
    pageToken = parsed.value.nextPageToken;
    if (pageToken === undefined) return items;
  }
  // A cut list would look like deleted events.
  throw new GoogleError('temporary', TOO_MANY);
}

const CalendarEntrySchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  summary: v.optional(v.string()),
  summaryOverride: v.optional(v.string()),
  backgroundColor: v.optional(v.string()),
  primary: v.optional(v.boolean(), false),
  selected: v.optional(v.boolean(), false),
});
export interface GoogleCalendarEntry {
  id: string;
  name: string;
  color: string | null;
  primary: boolean;
  /** Ticked in Google Calendar's own list. */
  shownInGoogle: boolean;
}

export async function listCalendars(fetcher: Fetcher, accessToken: string): Promise<GoogleCalendarEntry[]> {
  const items = await readAll(fetcher, accessToken, '/users/me/calendarList', {
    maxResults: '250', fields: 'nextPageToken,items(id,summary,summaryOverride,backgroundColor,primary,selected)',
  });
  return items.flatMap(item => {
    const parsed = parseSchema(CalendarEntrySchema, item);
    if (!parsed.ok) return [];
    const { id, summary, summaryOverride, backgroundColor, primary, selected } = parsed.value;
    const color = backgroundColor !== undefined && /^#[0-9a-f]{6}$/i.test(backgroundColor) ? backgroundColor : null;
    return [{ id, name: clip(summaryOverride ?? summary ?? '') ?? 'Unnamed calendar', color, primary, shownInGoogle: selected }];
  });
}

const TEXT_MAX = 200;
/** One tidy line of at most TEXT_MAX characters, or null when there is nothing. */
function clip(text: string | undefined): string | null {
  const line = [...(text ?? '').replace(/\s+/g, ' ').trim()];
  if (line.length === 0) return null;
  return line.length > TEXT_MAX ? `${line.slice(0, TEXT_MAX - 1).join('')}…` : line.join('');
}

const EventTimeSchema = v.object({ date: v.optional(v.string()), dateTime: v.optional(v.string()) });
const EventEntrySchema = v.object({
  id: v.string(),
  status: v.optional(v.string()),
  summary: v.optional(v.string()),
  location: v.optional(v.string()),
  htmlLink: v.optional(v.string()),
  iCalUID: v.optional(v.string()),
  eventType: v.optional(v.string()),
  transparency: v.optional(v.string()),
  start: EventTimeSchema,
  end: v.optional(EventTimeSchema),
  attendees: v.optional(v.array(v.object({ self: v.optional(v.boolean()), responseStatus: v.optional(v.string()) }))),
});
const EVENT_KINDS: Record<string, StoredCalendarEvent['kind']> = {
  focusTime: 'focus', outOfOffice: 'out_of_office', workingLocation: 'working_location', birthday: 'birthday',
};

const instantOf = (time: string): string => {
  const at = Date.parse(time);
  return Number.isNaN(at) ? time : `${new Date(at).toISOString().slice(0, 19)}Z`;
};

/** One of Google's events as Alongside keeps it, or null for one that is cancelled or unreadable. */
export function readEvent(item: unknown): StoredCalendarEvent | null {
  const parsed = parseSchema(EventEntrySchema, item);
  if (!parsed.ok || parsed.value.status === 'cancelled') return null;
  const { id, status, summary, location, htmlLink, iCalUID, eventType, transparency, start, end, attendees } = parsed.value;
  const answer = attendees?.find(attendee => attendee.self)?.responseStatus;
  const allDay = start.date !== undefined;
  const kind = EVENT_KINDS[eventType ?? ''] ?? 'event';
  const url = htmlLink?.startsWith('https://') && htmlLink.length <= 2000 ? htmlLink : null;
  const event = parseSchema(StoredCalendarEventSchema, {
    id, uid: iCalUID || id, title: clip(summary) ?? 'Untitled event', location: clip(location), url, kind, allDay,
    start: allDay ? start.date : instantOf(start.dateTime ?? ''),
    end: allDay ? end?.date ?? start.date : instantOf(end?.dateTime ?? start.dateTime ?? ''),
    busy: !allDay && transparency !== 'transparent' && (kind === 'event' || kind === 'out_of_office'),
    tentative: status === 'tentative' || answer === 'needsAction' || answer === 'tentative',
    ...(answer === 'declined' ? { declined: true } : {}),
  });
  return event.ok ? event.value : null;
}

/** A calendar's events between two instants, with each repeat of a repeating event on its own. */
export async function listEvents(fetcher: Fetcher, accessToken: string, calendarId: string, from: string, to: string): Promise<StoredCalendarEvent[]> {
  const items = await readAll(fetcher, accessToken, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    timeMin: from, timeMax: to, singleEvents: 'true', orderBy: 'startTime', maxResults: '2500',
    // One attendee is enough: with a limit, Google returns only the person asking.
    maxAttendees: '1',
    fields: 'nextPageToken,items(id,status,summary,location,htmlLink,iCalUID,eventType,transparency,start(date,dateTime),end(date,dateTime),attendees(self,responseStatus))',
  });
  const events = items.map(readEvent).filter(event => event !== null);
  if (new TextEncoder().encode(JSON.stringify(events)).length > MAX_STORED_BYTES) throw new GoogleError('temporary', TOO_MANY);
  return events;
}
