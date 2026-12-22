// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeProject, makeTask } from '../helpers/fixtures';
import { renderWithState } from '../helpers/renderWithState';
import { EditView } from '../../src/components/views/EditView';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { useAppState } from '../../src/hooks/useAppState';
import type { Project, Tag, Task } from '../../src/types';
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
  return <button onClick={() => dispatch({ type: 'SET_DATA', tasks, projects: [], links: [], duties: [], reminders: [], tags: [], filters: [], planningZone: null })}>sync</button>;
}

function renderEditView(task: Task = TASK, afterSync: Task[] = [task], projects: Project[] = []) {
  return renderWithState(<><EditView /><Sync tasks={afterSync} /></>, {
    tasks: [task],
    projects,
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

describe('EditView — project, kind and dates', () => {
  const HOME = makeProject({ id: 'p_home01', title: 'Home' });
  const YARD = makeProject({ id: 'p_yard01', title: 'Yard', parent_id: 'p_home01' });
  const OLD = makeProject({ id: 'p_old001', title: 'Old', status: 'archived' });
  const save = () => userEvent.click(screen.getByRole('button', { name: /save/i }));
  const projectNames = () => [...(screen.getByLabelText('Project') as HTMLSelectElement).options].map(o => o.textContent?.trim());

  test('a task moves to a subproject and becomes a plan', async () => {
    renderEditView(TASK, [TASK], [HOME, YARD, OLD]);
    expect(projectNames()).toEqual(['No project', 'Home', 'Yard']);
    await userEvent.selectOptions(screen.getByLabelText('Project'), 'p_yard01');
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'plan');
    await save();
    expect(savedPatch()).toEqual({ project_id: 'p_yard01', task_type: 'plan' });
  });

  test('a task in an archived project shows it, and saving something else leaves it there', async () => {
    renderEditView(makeTask({ ...TASK, project_id: 'p_old001' }), [], [HOME, OLD]);
    expect(projectNames()).toEqual(['No project', 'Old (archived)', 'Home']);
    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: 'New' } });
    expect(screen.getByLabelText('Project')).toHaveValue('p_old001');
  });

  test("a step's project can't be changed here", () => {
    renderEditView(makeTask({ ...TASK, project_id: 'p_home01', parent_id: 't_parent1' }), undefined, [HOME]);
    expect(screen.getByLabelText('Project')).toBeDisabled();
    expect(screen.getByLabelText('Project')).toHaveAccessibleDescription(/same project as its task/);
  });

  test('a time is only offered with a day, and only the date that changed is saved', async () => {
    renderEditView();
    expect(screen.getByLabelText(/^due time/i)).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^deadline(?! time)/i), { target: { value: '2026-07-03' } });
    fireEvent.change(screen.getByLabelText(/^deadline time/i), { target: { value: '09:00' } });
    await save();
    expect(Object.keys(savedPatch())).toEqual(['deadline']);
    expect(JSON.parse(savedPatch().deadline)).toMatchObject({ kind: 'instant', at: new Date(2026, 6, 3, 9).toISOString().replace('.000', '') });
  });

  test('a half-typed date is not saved as no date', async () => {
    renderEditView(makeTask({ ...TASK, deadline: '{"kind":"date","date":"2026-07-03","timezone":"UTC"}' }));
    const deadline = screen.getByLabelText(/^deadline(?! time)/i);
    fireEvent.change(deadline, { target: { value: '' } });
    // jsdom never reports a half-typed date itself.
    Object.defineProperty(deadline, 'validity', { value: { badInput: true } });
    await save();
    expect(updateTaskAction).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Finish this date/);
  });

  test('a refused save keeps the editor open', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce(false);
    renderEditView();
    fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: 'Long notes' } });
    await save();
    expect(updateTaskAction).toHaveBeenCalledOnce();
    expect(screen.getByLabelText(/notes/i)).toHaveValue('Long notes');
    await save();
    expect(updateTaskAction).toHaveBeenCalledTimes(2);
  });

  test('a deadline before the start is explained and not saved', async () => {
    renderEditView();
    fireEvent.change(screen.getByLabelText(/^start date/i), { target: { value: '2026-07-05' } });
    fireEvent.change(screen.getByLabelText(/^deadline(?! time)/i), { target: { value: '2026-07-03' } });
    await save();
    expect(updateTaskAction).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/after the start/);
  });
});
