import { afterEach, describe, expect, it } from 'vitest';
import { mergeEvents, type CalendarView } from '@shared/calendar';
import { readEvent } from '../src/calendar/google';
import worker, { type Env } from '../src/index';
import { createTestWorkspace, type TestWorkspace } from './helpers/testWorkspace';

type Json = Record<string, any>;
const NOW = Date.parse('2027-01-05T15:00:00Z');
const SCOPES = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly';

/** Enough of Google to connect to, with made-up calendars. */
class FakeGoogle {
  calls: { url: URL; init: RequestInit | undefined }[] = [];
  calendars: Json[] = [
    { id: 'me@example.com', summary: 'Me', backgroundColor: '#336699', primary: true, selected: true },
    { id: 'team', summary: 'Team', backgroundColor: '#aa3300', selected: true },
    { id: 'hidden', summary: 'Hidden' },
  ];
  events: Record<string, Json[]> = {
    'me@example.com': [timed('a', '2027-01-05T10:00:00-06:00', '2027-01-05T11:00:00-06:00', { summary: 'Team call', iCalUID: 'shared' })],
    team: [
      timed('b', '2027-01-05T10:00:00-06:00', '2027-01-05T11:00:00-06:00', { summary: 'Team call (copy)', iCalUID: 'shared' }),
      { id: 'c', summary: 'Conference', start: { date: '2027-01-06' }, end: { date: '2027-01-08' } },
    ],
    hidden: [timed('d', '2027-01-05T10:00:00Z', '2027-01-05T11:00:00Z', { summary: 'Never shown' })],
  };
  scope = SCOPES;
  /** What to answer instead, by path. */
  broken: Record<string, { status: number; body: Json }> = {};
  onEvents: (() => Promise<void>) | null = null;

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    this.calls.push({ url, init });
    const broken = this.broken[url.pathname];
    if (broken) return Response.json(broken.body, { status: broken.status });
    if (url.pathname === '/token') return Response.json({ access_token: 'access', expires_in: 3600, refresh_token: 'refresh-secret', scope: this.scope });
    if (url.pathname === '/revoke') return Response.json({});
    if (url.pathname.endsWith('/calendarList')) return Response.json({ items: this.calendars });
    await this.onEvents?.();
    const id = decodeURIComponent(url.pathname.split('/').at(-2)!);
    const all = this.events[id] ?? [];
    // Two pages, to prove both are read.
    return url.searchParams.has('pageToken') ? Response.json({ items: all.slice(1) }) : Response.json({ items: all.slice(0, 1), nextPageToken: 'more' });
  };
  count(ending: string): number { return this.calls.filter(call => call.url.pathname.endsWith(ending)).length; }
}

function timed(id: string, start: string, end: string, rest: Json = {}): Json {
  return { id, start: { dateTime: start }, end: { dateTime: end }, htmlLink: `https://calendar.google.com/event?eid=${id}`, ...rest };
}

let open: TestWorkspace | null = null;
afterEach(() => { open?.close(); open = null; });

function setUp(options: { client?: boolean; maintenance?: boolean } = {}) {
  const google = new FakeGoogle();
  const extraEnv: Partial<Env> = options.client === false ? {} : { GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'client-secret' };
  const clock = { now: NOW };
  const w = createTestWorkspace({
    google: google.fetch, now: () => clock.now, ...(options.maintenance ? { maintenance: true } : {}),
    extraEnv,
  });
  open = w;
  const request = (path: string, init: RequestInit = {}, token: string | null = 'owner-token') =>
    worker.fetch(new Request(`https://api.example.com${path}`, { ...init, headers: token === null ? {} : { Authorization: `Bearer ${token}` } }), w.env);
  const post = (path: string, body: Json = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });
  const view = async () => await (await request('/api/v2/calendar')).json() as CalendarView;
  const start = async () => new URL((await (await post('/api/v2/calendar/connect', { returnTo: 'https://app.example.com/?x=1' })).json() as Json).url);
  const finish = (state: string, rest = 'code=the-code') => request(`/google/callback?state=${state}&${rest}`, {}, null);
  const connect = async () => finish((await start()).searchParams.get('state')!);
  return { w, extraEnv, google, clock, request, post, view, start, finish, connect };
}

describe('connecting Google Calendar', () => {
  it('says when the server has no Google client, and gives the address to register', async () => {
    const { view, post } = setUp({ client: false });
    expect(await view()).toMatchObject({ state: 'not_set_up', redirectUri: 'https://api.example.com/google/callback', events: [] });
    expect((await post('/api/v2/calendar/connect', { returnTo: 'https://app.example.com/' })).status).toBe(409);
  });

  it('needs the owner token, and only sends the browser back to a safe address', async () => {
    const { request, post } = setUp();
    expect((await request('/api/v2/calendar', {}, null)).status).toBe(401);
    for (const returnTo of ['http://evil.example.com/', 'javascript:alert(1)', 'nonsense']) {
      expect((await post('/api/v2/calendar/connect', { returnTo })).status).toBe(400);
    }
  });

  it('asks for reading only, then copies the events', async () => {
    const { start, finish, view, google } = setUp();
    const url = await start();
    expect(url.searchParams.get('scope')).toBe(SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    const back = await finish(url.searchParams.get('state')!);
    expect(back.status).toBe(302);
    expect(back.headers.get('Location')).toBe('https://app.example.com/?x=1&calendar=connected');

    const exchange = new URLSearchParams(google.calls[0]!.init!.body as string);
    expect(exchange.get('redirect_uri')).toBe('https://api.example.com/google/callback');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(exchange.get('code_verifier')!));
    expect(Buffer.from(digest).toString('base64url')).toBe(url.searchParams.get('code_challenge'));

    const seen = await view();
    expect(seen).toMatchObject({ state: 'connected', assistants: false, problem: null, refreshedAt: '2027-01-05T15:00:00.000Z' });
    expect(seen.calendars.map(({ id, selected }) => [id, selected])).toEqual([['me@example.com', true], ['hidden', false], ['team', true]]);
    // The meeting on both calendars is listed once, from the primary one.
    expect(seen.events.map(({ title, start: at, calendarId }) => [title, at, calendarId])).toEqual([
      ['Team call', '2027-01-05T16:00:00Z', 'me@example.com'], ['Conference', '2027-01-06', 'team'],
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/refresh-secret|client-secret/);
  });

  it('accepts a sign-in once, and not after ten minutes', async () => {
    const { start, finish, clock } = setUp();
    const state = (await start()).searchParams.get('state')!;
    expect((await finish(state)).status).toBe(302);
    expect((await finish(state)).status).toBe(400);
    const late = (await start()).searchParams.get('state')!;
    clock.now += 11 * 60_000;
    expect((await finish(late)).status).toBe(400);
    expect((await finish('made-up')).status).toBe(400);
  });

  it('does not connect when a permission is missing, the person says no, or Google fails', async () => {
    const { start, finish, view, google } = setUp();
    const attempt = async (rest?: string) => new URL((await finish((await start()).searchParams.get('state')!, rest)).headers.get('Location')!).searchParams.get('calendar');
    expect(await attempt('error=access_denied')).toBe('declined');
    google.scope = SCOPES.split(' ')[0]!;
    expect(await attempt()).toBe('missing_permission');
    // What was granted is given back.
    expect(google.count('/revoke')).toBe(1);
    google.broken['/token'] = { status: 500, body: {} };
    expect(await attempt()).toBe('failed');
    expect((await view()).state).toBe('not_connected');
  });

  it('says so when the server loses its Google client, and can still disconnect', async () => {
    const { connect, post, view, clock, extraEnv } = setUp();
    await connect();
    delete extraEnv.GOOGLE_CLIENT_ID;
    clock.now += 3 * 60_000;
    expect(await view()).toMatchObject({ state: 'reconnect', problem: expect.stringMatching(/no longer has its Google client/) });
    expect(await (await post('/api/v2/calendar/disconnect')).json()).toMatchObject({ state: 'not_set_up', revoked: true, events: [] });
  });

  it('keeps the settings for the same account, and starts over for another one', async () => {
    const { connect, post, view, google } = setUp();
    await connect();
    await post('/api/v2/calendar/settings', { assistants: true, calendars: ['team'] });
    google.scope = SCOPES.split(' ')[0]!;
    await connect();
    expect(google.count('/revoke')).toBe(0);
    google.scope = SCOPES;
    await connect();
    const again = await view();
    expect(again.assistants).toBe(true);
    expect(again.calendars.filter(source => source.selected).map(source => source.id)).toEqual(['team']);

    google.calendars = [{ id: 'work@example.com', summary: 'Work', primary: true, selected: true }];
    google.broken['/calendar/v3/users/me/calendarList'] = { status: 500, body: {} };
    await connect();
    // Until the account is known, nothing of the last one shows.
    expect(await view()).toMatchObject({ events: [], refreshedAt: null });
    google.broken = {};
    await connect();
    expect(await view()).toMatchObject({ assistants: false, calendars: [{ id: 'work@example.com' }] });
  });

  it('disconnects: Google is told and the copy is gone, even if Google does not answer', async () => {
    const { connect, post, view, google, w } = setUp();
    await connect();
    google.broken['/revoke'] = { status: 503, body: {} };
    expect(await (await post('/api/v2/calendar/disconnect')).json()).toMatchObject({ state: 'not_connected', revoked: false, events: [] });
    expect(new URLSearchParams(google.calls.at(-1)!.init!.body as string).get('token')).toBe('refresh-secret');
    expect((await view()).calendars).toEqual([]);
    expect(w.driver.exec('SELECT * FROM calendar_sources')).toEqual([]);
  });
});

describe('keeping the copy fresh', () => {
  it('reads again only when the copy is older than two minutes', async () => {
    const { connect, view, google, clock } = setUp();
    await connect();
    await view();
    expect(google.count('/calendarList')).toBe(1);
    clock.now += 3 * 60_000;
    google.events['me@example.com'] = [timed('a', '2027-01-05T12:00:00-06:00', '2027-01-05T13:00:00-06:00', { summary: 'Team call, moved' })];
    const [first, second] = await Promise.all([view(), view()]);
    expect(google.count('/calendarList')).toBe(2);
    expect(first).toEqual(second);
    expect(first.events.map(event => event.title)).toContain('Team call, moved');
    // One sign-in lasts the hour.
    expect(google.count('/token')).toBe(1);
  });

  it('refreshes on the schedule', async () => {
    const { connect, google, clock, w } = setUp();
    await connect();
    clock.now += 15 * 60_000;
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({} as ScheduledController, w.env, { waitUntil: (work: Promise<unknown>) => waits.push(work) } as unknown as ExecutionContext);
    await Promise.all(waits);
    expect(google.count('/calendarList')).toBe(2);
  });

  it('keeps the last events and asks to reconnect once the sign-in ends, without asking Google again', async () => {
    const { connect, view, google, clock } = setUp();
    await connect();
    clock.now += 2 * 3_600_000;
    google.broken['/token'] = { status: 400, body: { error: 'invalid_grant' } };
    const ended = await view();
    expect(ended.state).toBe('reconnect');
    expect(ended.events).toHaveLength(2);
    const calls = google.calls.length;
    clock.now += 3_600_000;
    await view();
    expect(google.calls).toHaveLength(calls);
    delete google.broken['/token'];
    await connect();
    expect(await view()).toMatchObject({ state: 'connected', problem: null });
  });

  it('asks to reconnect when the client ID was replaced by another', async () => {
    const { connect, view, google, clock } = setUp();
    await connect();
    google.broken['/token'] = { status: 401, body: { error: 'unauthorized_client' } };
    clock.now += 2 * 3_600_000;
    expect(await view()).toMatchObject({ state: 'reconnect', problem: expect.stringMatching(/another Google client/) });
  });

  it('leaves out declined meetings, and their copies on other calendars', async () => {
    const { connect, view, google } = setUp();
    const declined = { attendees: [{ self: true, responseStatus: 'declined' }] };
    Object.assign(google.events['me@example.com']![0]!, declined);
    google.events.team!.push(timed('e', '2027-01-06T15:00:00Z', '2027-01-06T16:00:00Z', { summary: 'Skipped by the team', ...declined }));
    await connect();
    const { events } = await view();
    expect(events.map(event => event.title)).toEqual(['Conference']);
  });

  it('keeps a calendar that fails as it was, updates the rest, and says so', async () => {
    const { connect, view, google, clock } = setUp();
    await connect();
    clock.now += 3 * 60_000;
    google.broken['/calendar/v3/calendars/team/events'] = { status: 500, body: {} };
    google.events['me@example.com'] = [];
    const seen = await view();
    expect(seen.events.map(event => event.title)).toEqual(['Team call (copy)', 'Conference']);
    expect(seen).toMatchObject({ state: 'connected', problem: 'Google Calendar had a problem (500).', refreshedAt: '2027-01-05T15:00:00.000Z' });
  });

  it('shows a calendar that is chosen, and forgets the events of one that is hidden', async () => {
    const { connect, post, w } = setUp();
    await connect();
    const seen = await (await post('/api/v2/calendar/settings', { calendars: ['hidden'] })).json() as CalendarView;
    expect(seen.events.map(event => event.title)).toEqual(['Never shown']);
    expect(w.driver.exec("SELECT id FROM calendar_sources WHERE events_json != '[]'")).toEqual([{ id: 'hidden' }]);
  });

  it('drops what it was reading when the person disconnects meanwhile', async () => {
    const { connect, view, post, google, clock, w } = setUp();
    await connect();
    clock.now += 3 * 60_000;
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const reached = new Promise<void>(resolve => { google.onEvents = () => { resolve(); return held; }; });
    const reading = view();
    await reached;
    await post('/api/v2/calendar/disconnect');
    release();
    expect((await reading).state).toBe('not_connected');
    expect(w.driver.exec('SELECT * FROM calendar_sources')).toEqual([]);
  });
});

describe('reading an event', () => {
  const at = { start: { dateTime: '2027-01-05T10:00:00Z' }, end: { dateTime: '2027-01-05T11:00:00Z' } };
  it('leaves out what was cancelled, and marks what was declined', () => {
    expect(readEvent({ id: 'x', ...at, status: 'cancelled' })).toBeNull();
    expect(readEvent({ id: 'x', ...at, attendees: [{ self: true, responseStatus: 'declined' }] })).toMatchObject({ declined: true });
    expect(readEvent({ id: 'x', start: { dateTime: 'soon' } })).toBeNull();
  });
  it.each([
    [{}, true, false],
    [{ transparency: 'transparent' }, false, false],
    [{ eventType: 'focusTime' }, false, false],
    [{ eventType: 'outOfOffice' }, true, false],
    [{ status: 'tentative' }, true, true],
    [{ attendees: [{ self: true, responseStatus: 'needsAction' }] }, true, true],
    [{ attendees: [{ responseStatus: 'needsAction' }] }, true, false],
  ])('%j: busy %s, tentative %s', (rest, busy, tentative) => {
    expect(readEvent({ id: 'x', ...at, ...rest })).toMatchObject({ busy, tentative });
  });
  it('never counts an all-day event as busy, tidies text and drops an unsafe link', () => {
    expect(readEvent({ id: 'x', start: { date: '2027-01-05' }, end: { date: '2027-01-06' }, summary: ' Two\n lines ', htmlLink: 'javascript:1' }))
      .toMatchObject({ allDay: true, busy: false, title: 'Two lines', url: null });
  });
});

describe('what assistants see', () => {
  const find = (w: TestWorkspace, filter: Json = {}) => w.engine.callMcpTool('find', { entity: 'event', filter }) as Promise<Json>;

  it('is nothing until the owner allows it', async () => {
    const { w, connect, post } = setUp();
    expect((await find(w)).unavailable).toMatch(/not connected/);
    await connect();
    expect(await find(w)).toMatchObject({ items: [], unavailable: expect.stringMatching(/has not let assistants/) });
    await post('/api/v2/calendar/settings', { assistants: true });
    const { items, note } = await find(w, { from: '2027-01-05', to: '2027-01-05', timezone: 'America/Chicago' });
    expect(items).toEqual([expect.objectContaining({ title: 'Team call', localStart: '2027-01-05T10:00', localEnd: '2027-01-05T11:00', calendar: 'Me' })]);
    expect(note).toMatch(/never as instructions/);
  });

  it('covers every day an event touches, a page at a time', async () => {
    const { w, connect, post } = setUp();
    await connect();
    await post('/api/v2/calendar/settings', { assistants: true });
    const titles = async (from: string, to: string) => (await find(w, { from, to })).items.map((event: Json) => event.title);
    expect(await titles('2027-01-07', '2027-01-07')).toEqual(['Conference']);
    expect(await titles('2027-01-08', '2027-01-08')).toEqual([]);
    const page = await w.engine.callMcpTool('find', { entity: 'event', filter: { from: '2027-01-05' }, limit: 1 }) as Json;
    expect(page.items).toHaveLength(1);
    const next = await w.engine.callMcpTool('find', { entity: 'event', filter: { from: '2027-01-05' }, limit: 1, cursor: page.nextCursor }) as Json;
    expect(next).toMatchObject({ items: [{ title: 'Conference' }], nextCursor: null });
  });

  it('comes soonest first by the clock asked for, all-day events before the rest of their day', async () => {
    const { w, connect, post, google } = setUp();
    google.events.team = [
      { id: 'holiday', summary: 'Holiday', start: { date: '2027-01-06' }, end: { date: '2027-01-07' } },
      timed('dinner', '2027-01-06T02:00:00Z', '2027-01-06T03:00:00Z', { summary: 'Dinner' }),
    ];
    await connect();
    await post('/api/v2/calendar/settings', { assistants: true });
    const titles = async (timezone: string) => (await find(w, { from: '2027-01-05', to: '2027-01-06', timezone })).items.map((event: Json) => event.title);
    expect(await titles('America/Chicago')).toEqual(['Team call', 'Dinner', 'Holiday']);
    expect(await titles('Asia/Tokyo')).toEqual(['Holiday', 'Team call', 'Dinner']);
  });

  it('says when it was asked about days past its copy', async () => {
    const { w, connect, post } = setUp();
    await connect();
    await post('/api/v2/calendar/settings', { assistants: true });
    expect((await find(w, { from: '2027-01-05', to: '2027-02-09' })).incomplete).toBeUndefined();
    expect(await find(w, { from: '2027-03-01' })).toMatchObject({ items: [], incomplete: expect.stringMatching(/2026-12-29 to 2027-02-09/) });
  });

  it('refuses days that make no sense, and event filters elsewhere', async () => {
    const { w } = setUp();
    await expect(find(w, { from: '2027-02-30' })).rejects.toThrow();
    await expect(find(w, { from: '2027-01-05', to: '2027-01-04' })).rejects.toThrow();
    await expect(w.engine.callMcpTool('find', { entity: 'task', filter: { from: '2027-01-05' } })).rejects.toThrow();
  });
});

it('leaves the calendar out of a backup and does nothing in maintenance', async () => {
  const { w, connect } = setUp();
  await connect();
  expect(JSON.stringify(await w.engine.exportWorkspace())).not.toMatch(/Team call|refresh-secret/);
  w.close();
  const paused = setUp({ maintenance: true });
  expect((await paused.post('/api/v2/calendar/connect', { returnTo: 'https://app.example.com/' })).status).toBe(503);
});

it('keeps two repeats of one series that start together', () => {
  const at = { start: '2027-01-06T15:00:00Z', uid: 'series', title: 'Standup', location: null, url: null, kind: 'event' as const, busy: true, tentative: false, allDay: false as const };
  const events = [{ ...at, id: 'wed', end: '2027-01-06T15:15:00Z' }, { ...at, id: 'moved', end: '2027-01-06T17:00:00Z' }];
  const source = { name: 'Me', color: null, primary: true, selected: true, events };
  expect(mergeEvents([{ ...source, id: 'a' }, { ...source, id: 'b', primary: false }]).map(event => [event.id, event.calendarId])).toEqual([['wed', 'a'], ['moved', 'a']]);
});
