import { CALENDAR_DAYS_AHEAD, CALENDAR_DAYS_BACK, type CalendarView, type StoredCalendarEvent } from '@shared/calendar';
import type { SqlDriver } from '../workspace/sqlDriver';
import {
  exchangeCode, GOOGLE_SCOPES, GoogleError, googleSignInUrl, listCalendars, listEvents, refreshAccess, revokeSignIn, type Fetcher, type GoogleClient,
} from './google';
import {
  deleteConnection, readCalendarView, readConnection, recordProblem, saveCalendars, saveConnection, saveEvents, selectCalendars, setAssistants,
  startSignIn, takeSignIn, type Connection,
} from './store';

const SIGN_IN_MS = 10 * 60_000;
/** A read refreshes a copy older than this first. */
const FRESH_MS = 2 * 60_000;
const DAY_MS = 86_400_000;

export interface CalendarEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MAINTENANCE_READ_ONLY?: string;
}

export type CalendarOp =
  /** Read again from Google, whatever the age of the copy. */
  | { op: 'refresh' }
  | { op: 'view'; redirectUri: string }
  | { op: 'connect'; redirectUri: string; returnTo: string }
  /** Google sent the browser back. `code` is null when the person said no. */
  | { op: 'callback'; state: string; code: string | null }
  | { op: 'settings'; redirectUri: string; calendars?: string[] | undefined; assistants?: boolean | undefined }
  | { op: 'disconnect'; redirectUri: string };

export type SignInOutcome = 'connected' | 'declined' | 'missing_permission' | 'failed';
export interface CallbackResult {
  /** Where to send the browser, or null when the sign-in is unknown or too old. */
  returnTo: string | null;
  outcome: SignInOutcome;
}

const hex = (bytes: Uint8Array) => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Google Calendar for one workspace: the sign-in, the copy of its events and the refreshes. */
export class CalendarService {
  /** Kept in memory only; a new one costs one request. */
  private access: { connectionId: string; token: string; expiresAt: number } | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly driver: SqlDriver,
    private readonly env: CalendarEnv,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  async run(op: CalendarOp): Promise<unknown> {
    switch (op.op) {
      case 'refresh': return this.refresh();
      case 'view': return this.view(op.redirectUri);
      case 'connect': return this.connect(op.redirectUri, op.returnTo);
      case 'callback': return this.callback(op.state, op.code);
      case 'settings': return this.settings(op);
      case 'disconnect': return this.disconnect(op.redirectUri);
    }
  }

  private get client(): GoogleClient | null {
    const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = this.env;
    return id && secret ? { id, secret } : null;
  }

  private read(redirectUri: string): CalendarView {
    return readCalendarView(this.driver, { setUp: this.client !== null, redirectUri });
  }

  private async view(redirectUri: string): Promise<CalendarView> {
    const checked = readConnection(this.driver)?.checked_at ?? null;
    if (checked === null || this.now() - Date.parse(checked) > FRESH_MS) await this.refresh();
    return this.read(redirectUri);
  }

  private async connect(redirectUri: string, returnTo: string): Promise<{ url: string } | null> {
    const client = this.client;
    if (client === null) return null;
    const state = randomHex(32);
    const codeVerifier = randomHex(32);
    const [stateHash, challenge] = await Promise.all([sha256(state), sha256(codeVerifier)]);
    const now = this.now();
    startSignIn(this.driver, {
      state_hash: hex(stateHash), code_verifier: codeVerifier, redirect_uri: redirectUri, return_to: returnTo, expires_at: now + SIGN_IN_MS,
    }, now);
    return { url: googleSignInUrl({ clientId: client.id, redirectUri, state, codeChallenge: base64Url(challenge) }) };
  }

  private async callback(state: string, code: string | null): Promise<CallbackResult> {
    const signIn = takeSignIn(this.driver, hex(await sha256(state)));
    const client = this.client;
    if (signIn === null || signIn.expires_at <= this.now() || client === null) return { returnTo: null, outcome: 'failed' };
    const end = (outcome: SignInOutcome): CallbackResult => ({ returnTo: signIn.return_to, outcome });
    if (code === null) return end('declined');
    try {
      const tokens = await exchangeCode(this.fetcher, client, { code, codeVerifier: signIn.code_verifier, redirectUri: signIn.redirect_uri });
      if (tokens.refresh_token === undefined) return end('failed');
      // Google lets a person untick single permissions.
      const granted = (tokens.scope ?? '').split(' ');
      if (!GOOGLE_SCOPES.every(scope => granted.includes(scope))) {
        // Give back what was granted, unless that could end a connection still in use.
        if (readConnection(this.driver) === null) await revokeSignIn(this.fetcher, tokens.refresh_token);
        return end('missing_permission');
      }
      const connectionId = randomHex(8);
      saveConnection(this.driver, connectionId, tokens.refresh_token);
      this.access = { connectionId, token: tokens.access_token, expiresAt: this.now() + tokens.expires_in * 1000 };
    } catch (cause) {
      if (!(cause instanceof GoogleError)) throw cause;
      console.error(`google sign-in failed: ${cause.message}`);
      return end('failed');
    }
    await this.refreshAgain();
    return end('connected');
  }

  private async settings(op: { redirectUri: string; calendars?: string[] | undefined; assistants?: boolean | undefined }): Promise<CalendarView> {
    if (op.assistants !== undefined) setAssistants(this.driver, op.assistants);
    if (op.calendars !== undefined) {
      selectCalendars(this.driver, op.calendars);
      await this.refreshAgain();
    }
    return this.read(op.redirectUri);
  }

  private async disconnect(redirectUri: string): Promise<CalendarView & { revoked: boolean }> {
    const connection = readConnection(this.driver);
    // Forget it here first, so that Google being unreachable cannot keep the data.
    deleteConnection(this.driver);
    this.access = null;
    const revoked = connection === null || await revokeSignIn(this.fetcher, connection.refresh_token);
    return { ...this.read(redirectUri), revoked };
  }

  /** One refresh at a time; whoever asks meanwhile waits for the same one. */
  private refresh(): Promise<void> {
    this.refreshing ??= this.refreshNow().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  /** A refresh that starts after now, for a change the running one may have missed. */
  private async refreshAgain(): Promise<void> {
    if (this.refreshing !== null) await this.refreshing.catch(() => undefined);
    return this.refresh();
  }

  private async refreshNow(): Promise<void> {
    const client = this.client;
    const connection = readConnection(this.driver);
    if (connection === null || connection.signed_out === 1 || this.env.MAINTENANCE_READ_ONLY === 'true') return;
    const { connection_id: connectionId } = connection;
    const at = () => new Date(this.now()).toISOString();
    if (client === null) {
      recordProblem(this.driver, connectionId, { problem: 'The server no longer has its Google client ID and secret.', signedOut: false, at: at() });
      return;
    }
    try {
      const calendars = await this.withAccess(client, connection, token => listCalendars(this.fetcher, token));
      const from = new Date(this.now() - CALENDAR_DAYS_BACK * DAY_MS).toISOString();
      const to = new Date(this.now() + CALENDAR_DAYS_AHEAD * DAY_MS).toISOString();
      const read = new Map<string, StoredCalendarEvent[]>();
      let failed: GoogleError | null = null;
      await Promise.all(saveCalendars(this.driver, connectionId, calendars).map(async id => {
        try {
          read.set(id, await this.withAccess(client, connection, token => listEvents(this.fetcher, token, id, from, to)));
        } catch (cause) {
          // The others are still worth keeping, and this one keeps the events it had.
          if (!(cause instanceof GoogleError) || cause.failure !== 'temporary') throw cause;
          failed = cause;
        }
      }));
      saveEvents(this.driver, connectionId, read, { problem: (failed as GoogleError | null)?.message ?? null, at: at() });
    } catch (cause) {
      if (!(cause instanceof GoogleError)) throw cause;
      recordProblem(this.driver, connectionId, { problem: cause.message, signedOut: cause.failure === 'signed_out', at: at() });
    }
  }

  /** Run a request with an access token, and once more with a new one if Google refuses the first. */
  private async withAccess<T>(client: GoogleClient, connection: Connection, request: (token: string) => Promise<T>): Promise<T> {
    const token = await this.accessToken(client, connection);
    try {
      return await request(token);
    } catch (cause) {
      if (!(cause instanceof GoogleError) || cause.status !== 401) throw cause;
      if (this.access?.token === token) this.access = null;
      return request(await this.accessToken(client, connection));
    }
  }

  private async accessToken(client: GoogleClient, { connection_id: connectionId, refresh_token: refreshToken }: Connection): Promise<string> {
    if (this.access?.connectionId === connectionId && this.access.expiresAt > this.now() + 60_000) return this.access.token;
    const tokens = await refreshAccess(this.fetcher, client, refreshToken);
    this.access = { connectionId, token: tokens.access_token, expiresAt: this.now() + tokens.expires_in * 1000 };
    return tokens.access_token;
  }
}
