// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeTask } from '../helpers/fixtures';
import { renderWithState } from '../helpers/renderWithState';
import { EditView } from '../../src/components/views/EditView';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { useAppState } from '../../src/hooks/useAppState';
import type { Tag, Task } from '../../src/types';
import { tagRow } from '../helpers/syncFixtures';

vi.mock('../../src/context/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/context/actions')>();
  return {
    ...original,
    updateTaskAction: vi.fn(),
    deleteTaskAction: vi.fn(),
    createLinkAction: vi.fn(),
    deleteLinkAction: vi.fn(),
  };
});

import { updateTaskAction } from '../../src/context/actions';

const TASK = makeTask({ id: 't_edit01', title: 'Write tests', recurrence: null, due_date: null });

beforeEach(async () => {
  closeDb();
  await resetIdb();
  vi.clearAllMocks();
});

/** Stands in for a sync that replaces the workspace while the form is open. */
function Sync({ tasks }: { tasks: Task[] }) {
  const { dispatch } = useAppState();
  return <button onClick={() => dispatch({ type: 'SET_DATA', tasks, projects: [], links: [], duties: [], reminders: [], tags: [], planningZone: null })}>sync</button>;
}

function renderEditView(task: Task = TASK, afterSync: Task[] = [task]) {
  return renderWithState(<><EditView /><Sync tasks={afterSync} /></>, {
    tasks: [task],
    editingTaskId: task.id,
  });
}

const savedPatch = () => (updateTaskAction as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];

describe('EditView — valid form', () => {
  test('saving a valid form calls updateTaskAction with typed patch', async () => {
    renderEditView();
    const titleInput = screen.getByLabelText(/title/i);
    fireEvent.change(titleInput, { target: { value: 'Updated title' } });
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(updateTaskAction).toHaveBeenCalledOnce();
    const [, patch] = (updateTaskAction as ReturnType<typeof vi.fn>).mock.calls[0] ?? [];
    expect(patch.title).toBe('Updated title');
  });

  test('emptying the notes sets notes: null in patch', async () => {
    renderEditView(makeTask({ ...TASK, notes: 'Old notes' }));
    fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(updateTaskAction).toHaveBeenCalledOnce();
    const [, patch] = (updateTaskAction as ReturnType<typeof vi.fn>).mock.calls[0] ?? [];
    expect(patch.notes).toBeNull();
  });
});

describe('EditView: priority, estimate and tags', () => {
  const TAGS = [tagRow('g_phone', 'phone'), tagRow('g_homee', 'home')] as unknown as Tag[];
  const open = () => renderWithState(<EditView />, { tasks: [makeTask({ ...TASK, tag_ids: '["g_homee"]' })], editingTaskId: TASK.id, tags: TAGS });

  test('saves only what changed, with tags picked, typed and taken off', async () => {
    open();
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'urgent' } });
    fireEvent.change(screen.getByLabelText('Estimate'), { target: { value: '1.5h' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add tag phone' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove tag home' }));
    await userEvent.type(screen.getByLabelText('Tags'), 'errand{Enter}quick');
    expect(screen.getByRole('button', { name: 'Remove new tag errand' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(savedPatch()).toEqual({ priority: 'urgent', estimate_minutes: 90, tags: { add: ['g_phone'], remove: ['g_homee'], create: ['errand', 'quick'] } });
  });

  test('a refused edit keeps the editor and its text open', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce(false);
    open();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Rewritten' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Rewritten');
  });

  test('an estimate that can’t be read is reported and nothing is saved', async () => {
    open();
    fireEvent.change(screen.getByLabelText('Estimate'), { target: { value: 'a while' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateTaskAction).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Write a time such as 45m');
  });
});

describe('EditView — validation errors', () => {
  test('clearing the title shows inline error and does NOT call updateTaskAction', async () => {
    renderEditView();
    const titleInput = screen.getByLabelText(/title/i);
    fireEvent.change(titleInput, { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(updateTaskAction).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  test('has no recurrence field: repeating work is a duty, not a task field', () => {
    renderEditView();
    expect(screen.queryByLabelText(/recurrence/i)).toBeNull();
  });
});

describe('EditView — only what changed is saved', () => {
  test('saving an undated task sends no due date change', async () => {
    renderEditView(makeTask({ ...TASK, due_all_day: null }));
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'Updated title' } });
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(savedPatch()).toEqual({ title: 'Updated title' });
  });

  test('clearing the due date clears the all-day flag with it', async () => {
    renderEditView(makeTask({ ...TASK, due_date: '2026-07-01T12:00:00Z', due_all_day: true }));
    fireEvent.change(screen.getByLabelText(/due date/i), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(savedPatch()).toEqual({ due_date: null, due_all_day: null });
  });

  test('a change synced in while the form is open is not overwritten by untouched fields', async () => {
    const opened = makeTask({ ...TASK, notes: 'Old notes', due_date: '2026-07-01T09:30:00Z', due_all_day: false });
    renderEditView(opened, [makeTask({ ...opened, notes: 'From the phone', due_date: '2026-07-09T12:00:00Z', due_all_day: true })]);
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'Updated title' } });
    await userEvent.click(screen.getByRole('button', { name: 'sync' }));
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(savedPatch()).toEqual({ title: 'Updated title' });
  });

  test('unsaved text survives the task being deleted elsewhere', async () => {
    renderEditView(TASK, []);
    fireEvent.change(screen.getByLabelText(/session note/i), { target: { value: 'Half a thought' } });
    await userEvent.click(screen.getByRole('button', { name: 'sync' }));
    expect(screen.getByLabelText(/session note/i)).toHaveValue('Half a thought');
    expect(screen.getByRole('alert')).toHaveTextContent(/no longer exists/i);
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
  });
});
