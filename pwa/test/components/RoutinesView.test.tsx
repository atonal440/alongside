// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { RoutinesView } from '../../src/components/views/RoutinesView';
import { dutyStepsText } from '@shared/dutyTemplate';
import { draftFrom } from '../../src/domain/routineSteps';
import { makeProject, makeTask } from '../helpers/fixtures';
import { dutyRow } from '../helpers/syncFixtures';
import type { Duty } from '../../src/types';

vi.mock('../../src/context/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/context/actions')>();
  return {
    ...original,
    createRoutineAction: vi.fn(async () => 'd_new001'),
    updateRoutineAction: vi.fn(async () => true),
    setRoutineStatusAction: vi.fn(),
    setRoutineNextAction: vi.fn(async () => true),
    startRoutineEarlyAction: vi.fn(async () => true),
    changeRoutineScheduleAction: vi.fn(async () => 'd_new002'),
  };
});

import { changeRoutineScheduleAction, createRoutineAction, setRoutineNextAction, setRoutineStatusAction, startRoutineEarlyAction, updateRoutineAction } from '../../src/context/actions';

const duty = (id: string, extra: Record<string, unknown> = {}) => dutyRow(id, extra) as unknown as Duty;
const WATER = duty('d_water1', { title: 'Water plants', rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', next_occurrence_at: '2030-01-03T12:00:00Z' });

beforeEach(() => { vi.clearAllMocks(); });

describe('RoutinesView', () => {
  test('lists live routines with their rule and hides ended ones until asked', () => {
    renderWithState(<RoutinesView />, { duties: [WATER, duty('d_old001', { title: 'Old habit', status: 'ended', next_occurrence_at: null })] });
    expect(screen.getByText('Water plants')).toBeTruthy();
    expect(screen.getByText('Weekly on Mon, Thu')).toBeTruthy();
    expect(screen.queryByText('Old habit')).toBeNull();
    fireEvent.click(screen.getByText('Show ended (1)'));
    expect(screen.getByText('Old habit')).toBeTruthy();
  });

  test('starts a routine from the form', async () => {
    renderWithState(<RoutinesView />, { duties: [] });
    fireEvent.click(screen.getByText('New routine'));
    fireEvent.change(screen.getByLabelText('What repeats'), { target: { value: 'Stretch' } });
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'weekdays' } });
    fireEvent.change(screen.getByLabelText('Starting'), { target: { value: '2030-01-07' } });
    await waitFor(() => expect((screen.getByText('Start routine') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText('Start routine'));
    await waitFor(() => expect(createRoutineAction).toHaveBeenCalledOnce());
    expect(vi.mocked(createRoutineAction).mock.calls[0]?.[0]).toMatchObject({ title: 'Stretch', taskType: 'action', catchUp: 'next', projectId: null });
    expect(vi.mocked(createRoutineAction).mock.calls[0]?.[1]).toEqual({ rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', dtstart: '2030-01-07T12:00:00Z', timezone: null });
  });

  test('edits steps: their days, order and names, and how early the task shows up', async () => {
    const steps = dutyStepsText([{ title: 'Book the room', notes: 'Hall B', estimateMinutes: 10, dayOffset: -4 }, { title: 'Send notes', notes: null, estimateMinutes: null, dayOffset: 2 }]);
    renderWithState(<RoutinesView />, { duties: [duty('d_water1', { title: 'Meeting', steps, lead_days: 0 })], selectedRoutineId: 'd_water1' });
    expect(screen.getByText('Shows up 4 days before, in time for its first step. Due with its last step, 2 days after.')).toBeTruthy();
    expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Move Send notes up'));
    fireEvent.change(screen.getByLabelText('When Send notes is due'), { target: { value: 'none' } });
    const days = screen.getByLabelText('Days for Book the room') as HTMLInputElement;
    fireEvent.change(days, { target: { value: '' } });
    expect(days.value).toBe('');
    fireEvent.change(days, { target: { value: '3' } });
    fireEvent.blur(days);
    fireEvent.click(screen.getByText('Add a step'));
    expect(screen.getByText('Give every step a name, or remove it.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Step 3'), { target: { value: 'Unlock the door' } });
    fireEvent.change(screen.getByLabelText('When Unlock the door is due'), { target: { value: 'on' } });
    fireEvent.change(screen.getByLabelText(/Show it early by/), { target: { value: '7' } });
    fireEvent.click(screen.getByText('Save changes'));
    await waitFor(() => expect(updateRoutineAction).toHaveBeenCalledOnce());
    expect(vi.mocked(updateRoutineAction).mock.calls[0]?.[1]).toEqual({ title: 'Meeting', notes: null, taskType: 'action', catchUp: 'next', leadDays: 7, steps: [
      { title: 'Send notes', notes: null, estimateMinutes: null, dayOffset: null },
      { title: 'Book the room', notes: 'Hall B', estimateMinutes: 10, dayOffset: -3 },
      { title: 'Unlock the door', notes: null, estimateMinutes: null, dayOffset: 0 },
    ] });
  });

  test('starts from a task, on the occurrence after it', async () => {
    const task = makeTask({ id: 't_meet01', title: 'Committee', notes: 'Hall B', kickoff_note: 'Last minutes first', due_date: '2030-01-07T12:00:00Z', due_all_day: true, priority: 'high' });
    const step = makeTask({ id: 't_step01', title: 'Agenda', parent_id: 't_meet01', due_date: '2030-01-03T12:00:00Z', due_all_day: true });
    renderWithState(<RoutinesView />, { tasks: [task, step], routineDraft: draftFrom(task, [step]) });
    fireEvent.change(screen.getByLabelText('Every'), { target: { value: '2' } });
    await waitFor(() => expect((screen.getByLabelText('Starting') as HTMLInputElement).value).toBe('2030-01-21'));
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Repeat rule (RRULE)'), { target: { value: 'FREQ=DAILY;BYHOUR=9,12,17' } });
    expect((screen.getByLabelText('Starting') as HTMLInputElement).value).toBe('2030-01-08');
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'weekly' } });
    fireEvent.click(screen.getByText('Start routine'));
    await waitFor(() => expect(createRoutineAction).toHaveBeenCalledOnce());
    const [template, schedule] = vi.mocked(createRoutineAction).mock.calls[0]!;
    expect(template).toMatchObject({ title: 'Committee', notes: 'Hall B', kickoffNote: 'Last minutes first', priority: 'high', steps: [{ title: 'Agenda', dayOffset: -4 }] });
    expect(schedule).toEqual({ rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', dtstart: '2030-01-21T12:00:00Z', timezone: null });
  });

  test('changes a schedule after the tasks already made, and not to one its steps rule out', async () => {
    const steps = dutyStepsText([{ title: 'Agenda', notes: null, estimateMinutes: null, dayOffset: -3 }]);
    renderWithState(<RoutinesView />, { duties: [duty('d_water1', { title: 'Meeting', steps, lead_days: 0, last_spawned_at: '2090-01-04T12:00:00Z', next_occurrence_at: '2090-01-05T12:00:00Z' })], selectedRoutineId: 'd_water1' });
    fireEvent.click(screen.getByText('Change schedule'));
    await waitFor(() => expect((screen.getByLabelText('Starting') as HTMLInputElement).value).toBe('2090-01-05'));
    const confirm = () => screen.getByText('End this and start the new schedule') as HTMLButtonElement;
    expect(confirm().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Starting'), { target: { value: '2090-01-04' } });
    expect(screen.getByText(/There is already one for 2090-01-04/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Repeat rule (RRULE)'), { target: { value: 'FREQ=HOURLY;INTERVAL=4' } });
    await waitFor(() => expect(confirm().disabled).toBe(true));
  });

  test('accepts a raw rule and refuses one the engine does not support', async () => {
    renderWithState(<RoutinesView />, { duties: [] });
    fireEvent.click(screen.getByText('New routine'));
    fireEvent.change(screen.getByLabelText('What repeats'), { target: { value: 'Book club' } });
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Repeat rule (RRULE)'), { target: { value: 'FREQ=SECONDLY' } });
    expect(await screen.findByText('That repeat rule is not one Alongside supports.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Repeat rule (RRULE)'), { target: { value: 'FREQ=MONTHLY;BYDAY=2TU' } });
    await waitFor(() => expect((screen.getByText('Start routine') as HTMLButtonElement).disabled).toBe(false));
  });

  test('gives its tasks a priority, an estimate and tags, and saves only what changed', async () => {
    renderWithState(<RoutinesView />, { duties: [duty('d_water1', { title: 'Water plants', estimate_minutes: 20 })], selectedRoutineId: 'd_water1' });
    expect((screen.getByLabelText('Estimate') as HTMLInputElement).value).toBe('20m');
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'low' } });
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'garden' } });
    fireEvent.click(screen.getByText('Save changes'));
    await waitFor(() => expect(updateRoutineAction).toHaveBeenCalledOnce());
    expect(vi.mocked(updateRoutineAction).mock.calls[0]?.[1]).toEqual({ title: 'Water plants', notes: null, taskType: 'action', catchUp: 'next', priority: 'low', tags: { add: [], remove: [], create: ['garden'] } });
  });

  test('edits, pauses and ends an existing routine, ending only after confirming', async () => {
    renderWithState(<RoutinesView />, { duties: [WATER], selectedRoutineId: 'd_water1' });
    fireEvent.change(screen.getByLabelText('What repeats'), { target: { value: 'Water the plants' } });
    fireEvent.click(screen.getByText('Save changes'));
    await waitFor(() => expect(updateRoutineAction).toHaveBeenCalledWith('d_water1', expect.objectContaining({ title: 'Water the plants' }), expect.anything(), expect.anything()));
    fireEvent.click(screen.getByText('Pause'));
    await waitFor(() => expect(setRoutineStatusAction).toHaveBeenCalledWith('d_water1', 'paused', expect.anything(), expect.anything()));
    fireEvent.click(screen.getByText('End routine'));
    expect(setRoutineStatusAction).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('End it'));
    await waitFor(() => expect(setRoutineStatusAction).toHaveBeenCalledWith('d_water1', 'ended', expect.anything(), expect.anything()));
  });

  test('changes a schedule by ending and restarting, starting from the current rule', async () => {
    renderWithState(<RoutinesView />, { duties: [WATER], selectedRoutineId: 'd_water1' });
    fireEvent.click(screen.getByText('Change schedule'));
    expect((screen.getByLabelText('Repeats') as HTMLSelectElement).value).toBe('weekly');
    fireEvent.change(screen.getByLabelText('Repeats'), { target: { value: 'daily' } });
    fireEvent.change(screen.getByLabelText('Starting'), { target: { value: '2030-01-07' } });
    const go = screen.getByText('End this and start the new schedule');
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(go);
    await waitFor(() => expect(changeRoutineScheduleAction).toHaveBeenCalledOnce());
    expect(vi.mocked(changeRoutineScheduleAction).mock.calls[0]?.[1]).toEqual({ rrule: 'FREQ=DAILY', dtstart: '2030-01-07T12:00:00Z', timezone: null });
  });
  test('does not offer a new schedule for a paused routine in an archived project', () => {
    renderWithState(<RoutinesView />, {
      duties: [{ ...WATER, status: 'paused', project_id: 'p_home' } as Duty], selectedRoutineId: 'd_water1',
      projects: [makeProject({ id: 'p_home', title: 'Home', status: 'archived' })],
    });
    expect(screen.getByText('Resume')).toBeTruthy();
    expect(screen.queryByText('Change schedule')).toBeNull();
  });

  test('says when an archived project has stopped a routine, and offers only open projects', () => {
    renderWithState(<RoutinesView />, {
      duties: [{ ...WATER, project_id: 'p_attic' } as Duty], selectedRoutineId: 'd_water1',
      projects: [makeProject({ id: 'p_home', title: 'Home', status: 'archived' }), makeProject({ id: 'p_attic', title: 'Attic', parent_id: 'p_home' }), makeProject({ id: 'p_work', title: 'Work' })],
    });
    expect(screen.getAllByText('Stopped by an archived project', { exact: false })).toHaveLength(2);
    expect(screen.queryByText(/^Next/)).toBeNull();
    expect(screen.queryByText('Change schedule')).toBeNull();
    fireEvent.click(screen.getByText('New routine'));
    expect([...(screen.getByLabelText('Project') as HTMLSelectElement).options].map(o => o.text)).toEqual(['No project', 'Work']);
  });

  test('skips the next one or until a date, and makes it early', async () => {
    renderWithState(<RoutinesView />, { duties: [WATER], selectedRoutineId: 'd_water1' });
    fireEvent.click(screen.getByText('Skip this one'));
    await waitFor(() => expect(setRoutineNextAction).toHaveBeenCalledOnce());
    // Monday after Thursday the 3rd.
    expect(vi.mocked(setRoutineNextAction).mock.calls[0]?.slice(0, 3)).toEqual(['d_water1', '2030-01-03T12:00:00Z', '2030-01-07T12:00:00Z']);
    fireEvent.click(screen.getByText('Skip until…'));
    fireEvent.change(screen.getByLabelText('Nothing before'), { target: { value: '2030-01-03' } });
    expect(screen.getByText(/is already the next one/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nothing before'), { target: { value: '2030-02-01' } });
    fireEvent.click(screen.getByText(/^Make .* the next one$/));
    await waitFor(() => expect(setRoutineNextAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(setRoutineNextAction).mock.calls[1]?.[2]).toBe('2030-02-04T12:00:00Z');
    await waitFor(() => expect(screen.queryByLabelText('Nothing before')).toBeNull());
    fireEvent.click(screen.getByText('Do it early'));
    await waitFor(() => expect(startRoutineEarlyAction).toHaveBeenCalledOnce());
    expect(vi.mocked(startRoutineEarlyAction).mock.calls[0]?.[1]).toBe('2030-01-03T12:00:00Z');
  });

  test('offers to undo a skip, but not a move back to an earlier date', async () => {
    renderWithState(<RoutinesView />, { duties: [{ ...WATER, next_occurrence_at: '2030-02-04T12:00:00Z' as Duty['next_occurrence_at'] }], selectedRoutineId: 'd_water1' });
    fireEvent.click(screen.getByText('Skip until…'));
    fireEvent.change(screen.getByLabelText('Nothing before'), { target: { value: '2030-01-10' } });
    fireEvent.click(screen.getByText(/^Make .* the next one$/));
    await waitFor(() => expect(setRoutineNextAction).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByLabelText('Nothing before')).toBeNull());
    expect(screen.queryByText('Undo')).toBeNull();
  });

  test('a paused routine can be skipped but not done early, and an archived project offers neither', () => {
    const { unmount } = renderWithState(<RoutinesView />, { duties: [{ ...WATER, status: 'paused' }], selectedRoutineId: 'd_water1' });
    expect(screen.getByText('Skip this one')).toBeTruthy();
    expect(screen.queryByText('Do it early')).toBeNull();
    unmount();
    renderWithState(<RoutinesView />, { duties: [{ ...WATER, project_id: 'p_attic1' as Duty['project_id'] }], projects: [makeProject({ id: 'p_attic1', status: 'archived' })], selectedRoutineId: 'd_water1' });
    expect(screen.queryByText('Skip this one')).toBeNull();
  });
});
