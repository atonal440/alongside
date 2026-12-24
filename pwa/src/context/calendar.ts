import type { Dispatch } from 'react';
import type { CalendarView } from '@shared/calendar';
import { api } from '../api/endpoints';
import type { ApiConfig } from '../api/client';
import type { ApiResult } from '../api/result';
import type { AppAction } from './reducer';

// One request at a time, so a slow read that started before a change can't put the old settings back on screen.
let chain: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = chain.then(work);
  chain = turn.catch(() => undefined);
  return turn;
}

function why(result: Exclude<ApiResult<unknown>, { kind: 'ok' }>): string {
  switch (result.kind) {
    case 'http': return result.body.error;
    case 'network': return 'The server could not be reached.';
    case 'unconfigured': return 'Connect to a server first.';
    case 'contract': return 'The server sent something this version cannot read. Reload the app to update it.';
  }
}

const show = (dispatch: Dispatch<AppAction>, config: ApiConfig, view: CalendarView) => dispatch({ type: 'SET_CALENDAR', apiBase: config.apiBase, view });
const say = (dispatch: Dispatch<AppAction>, notice: string | null) => dispatch({ type: 'SET_CALENDAR_NOTICE', notice });

/** Read the events again. What was shown stays when that fails: offline, or a server from before there was a calendar. */
export const refreshCalendar = (dispatch: Dispatch<AppAction>, config: ApiConfig): Promise<void> => inTurn(async () => {
  const result = await api.calendar(config);
  if (result.kind === 'ok') show(dispatch, config, result.value);
});

export const changeCalendarSettings = (dispatch: Dispatch<AppAction>, config: ApiConfig, change: { calendars?: string[]; assistants?: boolean }): Promise<void> => inTurn(async () => {
  const result = await api.calendarSettings(change, config);
  if (result.kind === 'ok') show(dispatch, config, result.value);
  say(dispatch, result.kind === 'ok' ? null : `Not saved. ${why(result)}`);
});

export const disconnectCalendar = (dispatch: Dispatch<AppAction>, config: ApiConfig): Promise<void> => inTurn(async () => {
  const result = await api.calendarDisconnect(config);
  if (result.kind !== 'ok') return say(dispatch, `Not disconnected. ${why(result)}`);
  show(dispatch, config, result.value);
  say(dispatch, result.value.revoked
    ? 'Google Calendar is disconnected and its events are deleted from Alongside.'
    : 'The events are deleted from Alongside, but Google did not confirm that access ended. Remove Alongside at myaccount.google.com/permissions to be sure.');
});

/** Go to Google's sign-in page, which comes back to `returnTo`. */
export const connectCalendar = (dispatch: Dispatch<AppAction>, config: ApiConfig, returnTo: string, leave: (url: string) => void): Promise<void> => inTurn(async () => {
  const result = await api.calendarConnect(returnTo, config);
  if (result.kind === 'ok') leave(result.value.url);
  else say(dispatch, why(result));
});
