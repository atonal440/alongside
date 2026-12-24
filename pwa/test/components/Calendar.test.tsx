// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { TasksView } from '../../src/components/tasks/TasksView';
import { CalendarCard } from '../../src/components/views/CalendarCard';
import { SettingsView } from '../../src/components/views/SettingsView';
import { logOut } from '../../src/domain/session';
import { useAppState } from '../../src/hooks/useAppState';
import { useCalendar } from '../../src/hooks/useCalendar';
import { useHistory } from '../../src/hooks/useHistory';
import { idbGetCalendar, idbPutCalendar } from '../../src/idb/calendar';
import { closeDb } from '../../src/idb/db';
import { localDateOf, localTimeOf } from '../../src/utils/design';
import { allDayEvent, at, calendarView, timedEvent } from '../helpers/calendar';
import { installFetchStub, type FetchStub } from '../helpers/fetchStub';
import { resetIdb } from '../helpers/idb';
import { renderWithState } from '../helpers/renderWithState';

const API = 'http://test.example';
let stub: FetchStub;
beforeEach(async () => { closeDb(); await resetIdb(); stub = installFetchStub(); history.replaceState(null, '', '/'); });
afterEach(() => stub.restore());
const answer = (path: string, body: unknown, status = 200) => stub.respondWith({ path }, { type: 'json', status, body });

describe('events on the timeline', () => {
  const today = localDateOf(new Date().toISOString());
  const events = [
    timedEvent('Dentist', at(today, '10:00'), at(today, '10:30'), { url: 'https://calendar.google.com/x' }),
    allDayEvent('Public holiday', today, today),
  ];

  test('show beside the tasks and open in Google Calendar', () => {
    renderWithState(<TasksView />, { taskLayout: 'timeline', calendar: calendarView({ events }) });
    const link = screen.getByRole('link', { name: `Calendar: Dentist, ${localTimeOf(at(today, '10:00'))} to ${localTimeOf(at(today, '10:30'))}, Home` });
    expect(link).toHaveAttribute('href', 'https://calendar.google.com/x');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('group', { name: 'All day' })).toHaveTextContent('Public holiday');
  });

  test('that load later and start early leave the view at the same time', () => {
    let app!: ReturnType<typeof useAppState>;
    function Shell() { app = useAppState(); return <TasksView />; }
    const { container } = renderWithState(<Shell />, { taskLayout: 'timeline' });
    const timeline = container.querySelector('.timeline')!;
    timeline.scrollTop = 100;
    act(() => app.dispatch({ type: 'SET_CALENDAR', apiBase: API, view: calendarView({ events: [timedEvent('Early', at(today, '05:00'), at(today, '06:00'))] }) }));
    expect(timeline.scrollTop).toBe(100 + 2 * 48);
  });

  test('say so when they have stopped updating', () => {
    renderWithState(<TasksView />, { taskLayout: 'timeline', calendar: calendarView({ state: 'reconnect', events }) });
    expect(screen.getByRole('button', { name: /stopped updating/ })).toBeInTheDocument();
  });
});

describe('the settings card', () => {
  test('shows the redirect address while the server has no Google client', () => {
    renderWithState(<CalendarCard />, { calendar: calendarView({ state: 'not_set_up', calendars: [] }) });
    expect(screen.getByText('http://test.example/google/callback')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('says why connecting failed', async () => {
    answer('/connect', { contractVersion: 2, error: { code: 'not_set_up', path: [], message: 'No Google client yet.', retryable: false, recoveryHint: 'x' } }, 409);
    renderWithState(<CalendarCard />, { calendar: calendarView({ state: 'not_connected', calendars: [] }) });
    await userEvent.click(screen.getByRole('button', { name: 'Connect Google Calendar' }));
    expect(stub.calls[0]!.body).toEqual({ returnTo: `${location.origin}/` });
    expect(await screen.findByText('No Google client yet.')).toBeInTheDocument();
  });

  test('sends every calendar to show, and follows the server\'s answer', async () => {
    const both = calendarView().calendars.map(source => ({ ...source, selected: true }));
    answer('/settings', calendarView({ calendars: both }));
    renderWithState(<CalendarCard />, { calendar: calendarView() });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Chess club' }));
    expect(stub.calls[0]!.body).toEqual({ calendars: ['c_home', 'c_club'] });
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Chess club' })).toBeChecked());
  });

  test('a change that did not reach the server is not shown as made', async () => {
    stub.networkError({ path: '/settings' });
    renderWithState(<CalendarCard />, { calendar: calendarView() });
    await userEvent.click(screen.getByRole('checkbox', { name: /assistants/ }));
    expect(await screen.findByText('Not saved. The server could not be reached.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /assistants/ })).not.toBeChecked();
  });

  test('disconnecting says when Google did not confirm it', async () => {
    answer('/disconnect', { ...calendarView({ state: 'not_connected', calendars: [], refreshedAt: null }), revoked: false });
    renderWithState(<CalendarCard />, { calendar: calendarView() });
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/myaccount.google.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Google Calendar' })).toBeInTheDocument();
  });
});

describe('useCalendar', () => {
  let app: ReturnType<typeof useAppState>;
  function Shell() {
    useHistory();
    useCalendar();
    app = useAppState();
    return app.state.currentView === 'settings' ? <SettingsView /> : null;
  }

  test('shows the stored copy, then the server\'s, and stores that', async () => {
    await idbPutCalendar(API, calendarView({ assistants: true }));
    stub.networkError({ path: '/api/v2/calendar' });
    renderWithState(<Shell />);
    await waitFor(() => expect(stub.calls).toHaveLength(1));
    expect(app.state.calendar?.assistants).toBe(true);

    answer('/api/v2/calendar', calendarView());
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(app.state.calendar?.assistants).toBe(false));
    await waitFor(async () => expect((await idbGetCalendar(API))?.assistants).toBe(false));
  });

  test('an older server without a calendar is not an error', async () => {
    answer('/api/v2/calendar', { error: 'Not found' }, 404);
    renderWithState(<Shell />);
    await waitFor(() => expect(stub.calls).toHaveLength(1));
    expect(app.state).toMatchObject({ calendar: null, calendarNotice: null, toastMessage: null });
  });

  test('coming back from Google opens Settings with the outcome and cleans the address', async () => {
    history.replaceState(null, '', '/?calendar=missing_permission');
    answer('/api/v2/calendar', calendarView({ state: 'not_connected', calendars: [] }));
    renderWithState(<Shell />);
    expect(await screen.findByText(/tick both calendar permissions/)).toBeInTheDocument();
    expect(location.search).toBe('');
    expect(await screen.findByRole('button', { name: 'Connect Google Calendar' })).toBeInTheDocument();
  });

  test('logging out removes the events from this device, and a late answer does not bring them back', async () => {
    answer('/api/v2/calendar', calendarView());
    renderWithState(<Shell />);
    await waitFor(async () => expect(await idbGetCalendar(API)).not.toBeNull());
    const leaving = logOut(app.dispatch);
    // An answer that lands while the stores are being cleared.
    await idbPutCalendar(API, calendarView({ assistants: true }));
    await act(() => leaving);
    act(() => app.dispatch({ type: 'SET_CALENDAR', apiBase: API, view: calendarView() }));
    expect(app.state.calendar).toBeNull();
    await waitFor(async () => expect(await idbGetCalendar(API)).toBeNull());
  });
});
