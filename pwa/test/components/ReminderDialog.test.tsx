// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import type { Timezone } from '@shared/parse';
import { TasksView } from '../../src/components/tasks/TasksView';
import { createReminderAction, dismissReminderAction, removeReminderAction, resumeReminderAction, setWorkspaceZoneAction, updateReminderAction } from '../../src/context/actions';
import { shiftDay, todayKey } from '../../src/domain/board';
import type { AppState } from '../../src/context/reducer';
import type { Reminder } from '../../src/types';
import { makeTask } from '../helpers/fixtures';
import { renderWithState } from '../helpers/renderWithState';
import { reminderRow } from '../helpers/syncFixtures';

vi.mock('../../src/context/actions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/context/actions')>(),
  createReminderAction: vi.fn(async () => 'r_new001'),
  updateReminderAction: vi.fn(async () => undefined),
  removeReminderAction: vi.fn(async () => undefined),
  resumeReminderAction: vi.fn(async () => undefined),
  dismissReminderAction: vi.fn(async () => undefined),
  setWorkspaceZoneAction: vi.fn(async () => undefined),
}));

const TODAY = todayKey(new Date().toISOString());
const task = makeTask({ id: 't_a', title: 'Alpha', due_date: `${shiftDay(TODAY, 3)}T12:00:00.000Z`, due_all_day: true });
const at = (day: string) => JSON.stringify({ kind: 'at', at: `${day}T09:00:00Z` });
const reminder = (extra: Record<string, unknown>) => reminderRow('r_first1', { task_id: 't_a', ...extra }) as unknown as Reminder;
const show = (state: Partial<AppState> = {}) =>
  renderWithState(<TasksView />, { tasks: [task], detailTaskId: 't_a', cursorTaskId: 't_a', planningZone: 'UTC' as Timezone, ...state });
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

beforeEach(() => { vi.clearAllMocks(); });

describe('Remind me', () => {
  test('r opens it on the due date, and saving sends a reminder that follows it', async () => {
    show();
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true })); });
    expect(screen.getByRole('dialog', { name: 'Remind me about Alpha' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Exactly when'), { target: { value: 'd:-1' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '08:30' } });
    fireEvent.change(screen.getByLabelText(/^Message/), { target: { value: ' Pack ' } });
    await click('Set reminder');
    expect(createReminderAction).toHaveBeenCalledWith('t_a',
      { title: 'Pack', trigger: { kind: 'task_date', role: 'target', offset: { kind: 'calendar_days', days: -1, localTime: '08:30' } } }, expect.anything(), expect.anything());
    expect(screen.queryByRole('dialog', { name: /Remind me/ })).toBeNull();
  });

  test('a quick time saves at once', async () => {
    show();
    await click('Remind me');
    await click('Tomorrow morning');
    expect(createReminderAction).toHaveBeenCalledWith('t_a', { title: null, trigger: { kind: 'at', at: expect.any(String) } }, expect.anything(), expect.anything());
  });

  test('a time that has passed cannot be set', async () => {
    show();
    await click('Remind me');
    fireEvent.change(screen.getByLabelText('When'), { target: { value: 'at' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: shiftDay(TODAY, -1) } });
    expect(screen.getByRole('alert').textContent).toMatch(/already passed/);
    expect(screen.getByRole('button', { name: 'Set reminder' })).toHaveProperty('disabled', true);
  });

  test('following an all-day date without a workspace time zone offers to set one', async () => {
    show({ planningZone: null });
    await click('Remind me');
    fireEvent.change(screen.getByLabelText('When'), { target: { value: 'target' } });
    expect(screen.getByRole('button', { name: 'Set reminder' })).toHaveProperty('disabled', true);
    await click(/^Use /);
    expect(setWorkspaceZoneAction).toHaveBeenCalled();
  });
});

describe('a time zone', () => {
  test('is also asked for when a day offset follows a timed due date', async () => {
    show({ planningZone: null, tasks: [{ ...task, due_all_day: false }] });
    await click('Remind me');
    expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
    fireEvent.change(screen.getByLabelText('Exactly when'), { target: { value: 'd:-1' } });
    expect(screen.getByRole('button', { name: /^Use / })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set reminder' })).toHaveProperty('disabled', true);
  });
});

describe('a reminder on the details', () => {
  test('rewording one whose time has passed is allowed, and it can be removed', async () => {
    const past = reminder({ trigger_json: at(shiftDay(TODAY, -1)) });
    show({ reminders: [past] });
    await click(/^Change reminder: Was due/);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(/^Message/), { target: { value: 'New words' } });
    await click('Save');
    expect(updateReminderAction).toHaveBeenCalledWith(past, { title: 'New words' }, expect.anything(), expect.anything());
    await click(/^Change reminder: Was due/);
    await click('Remove');
    expect(removeReminderAction).toHaveBeenCalledWith('r_first1', expect.anything(), expect.anything());
  });

  test('only one whose time has passed can be dismissed', async () => {
    const { unmount } = show({ reminders: [reminder({ trigger_json: at(shiftDay(TODAY, 2)) })] });
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    unmount();
    show({ reminders: [reminder({ trigger_json: at(shiftDay(TODAY, -1)) })] });
    await click('Dismiss');
    expect(dismissReminderAction).toHaveBeenCalledWith('r_first1', expect.anything(), expect.anything());
  });

  test('a snoozed one opens on the time it will ring', async () => {
    const day = shiftDay(TODAY, 2);
    show({ reminders: [reminder({ trigger_json: at(day), snoozed_fire_at: `${day}T09:00:00Z`, snoozed_until: `${day}T18:30:00Z` })] });
    await click(/^Change reminder: Snoozed until/);
    const rings = screen.getByText(/^Rings in the Android app/).textContent;
    expect(rings).toContain(new Date(`${day}T18:30:00Z`).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
  });

  test('a paused one can be reworded without resuming it, or resumed from the list', async () => {
    const paused = reminder({ status: 'paused', trigger_json: at(shiftDay(TODAY, -1)) });
    show({ reminders: [paused] });
    await click('Resume');
    expect(resumeReminderAction).toHaveBeenCalledWith('r_first1', expect.anything(), expect.anything());
    await click('Change reminder: Paused');
    fireEvent.change(screen.getByLabelText(/^Message/), { target: { value: 'Later' } });
    await click('Save');
    expect(updateReminderAction).toHaveBeenCalledWith(paused, { title: 'Later' }, expect.anything(), expect.anything());
  });
});
