// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { taskQueryText, type TaskQuery } from '@shared/taskQuery';
import type { ProjectId } from '@shared/parse';
import { MenuDrawer } from '../../src/components/layout/MenuDrawer';
import { TasksView } from '../../src/components/tasks/TasksView';
import { createFilterAction, deleteFilterAction, updateFilterAction } from '../../src/context/actions';
import { renderWithState } from '../helpers/renderWithState';
import { makeFilter, makeProject, makeTask } from '../helpers/fixtures';

vi.mock('../../src/context/actions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/context/actions')>(),
  createFilterAction: vi.fn(async () => 'f_new01'),
  updateFilterAction: vi.fn(async () => true),
  deleteFilterAction: vi.fn(async () => undefined),
}));
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

const anything = [expect.anything(), expect.anything()];
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const rowIds = () => [...document.querySelectorAll('[data-task-id]')].map(row => row.getAttribute('data-task-id'));
const saved = (fields: Partial<TaskQuery>, over: Parameters<typeof makeFilter>[0] = {}) =>
  makeFilter({ id: 'f_quick', title: 'Quick ones', position: 1, query_json: taskQueryText({ version: 1, ...fields }), ...over });

const tasks = [
  makeTask({ id: 't_short', title: 'Oil the gate', estimate_minutes: 10 }),
  makeTask({ id: 't_long', title: 'Rebuild the gate', estimate_minutes: 90 }),
  makeTask({ id: 't_later', title: 'Paint', estimate_minutes: 10, defer_kind: 'someday' }),
  makeTask({ id: 't_done1', title: 'Sweep', estimate_minutes: 10, status: 'done' }),
];
const menu = <MenuDrawer onClose={() => undefined} onShowHelp={() => undefined} onNewProject={() => undefined} />;

describe('opening a saved filter', () => {
  test('from the menu, which counts what it finds, lists all of that without tabs', () => {
    renderWithState(<>{menu}<TasksView /></>, { tasks, filters: [saved({ maxEstimateMinutes: 15 }), makeFilter({ id: 'f_newer', title: 'From later', query_json: '{"version":9}' })] });
    expect(button(/^From later/).textContent).toBe('From laterCan’t be read');
    fireEvent.click(button(/^Quick ones/));
    expect(button(/^Quick ones/).textContent).toBe('Quick ones2');
    expect(screen.getByRole('heading', { level: 1, name: 'Quick ones' })).toBeTruthy();
    expect(rowIds()).toEqual(['t_short', 't_later']);
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    fireEvent.click(button(/^All projects/));
    expect(rowIds()).toEqual(['t_short', 't_long']);
  });

  test('shows finished tasks after the others in every layout that has room for them', () => {
    const state = { tasks, filters: [saved({ show: ['done', 'ready'], maxEstimateMinutes: 15 })], openFilterId: 'f_quick' };
    const outline = renderWithState(<TasksView />, state);
    expect(rowIds()).toEqual(['t_short', 't_done1']);
    outline.unmount();
    const columns = renderWithState(<TasksView />, { ...state, taskLayout: 'columns' });
    expect(within(screen.getByRole('region', { name: 'Done' })).getByText('Sweep')).toBeTruthy();
    columns.unmount();
    renderWithState(<TasksView />, { ...state, taskLayout: 'timeline' });
    expect(screen.getByText('1 task it finds is finished or put off, so not on the timeline.')).toBeTruthy();
  });

  test('uses its own order and grouping', () => {
    renderWithState(<TasksView />, { tasks: tasks.slice(0, 2), taskGrouping: 'project', filters: [saved({ sort: 'title', group: 'date' })], openFilterId: 'f_quick' });
    expect(button('By project').getAttribute('aria-pressed')).toBe('false');
    expect(rowIds()).toEqual(['t_short', 't_long']);
    fireEvent.click(button('By project'));
    expect(button('Save changes')).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  test('on an archived project shows its tasks there, where they can’t be moved', () => {
    const projects = { ids: ['p_yard1' as ProjectId], includeSubprojects: true } as TaskQuery['projects'];
    renderWithState(<TasksView />, {
      tasks: [makeTask({ id: 't_yard1', title: 'Rake', project_id: 'p_yard1' })], projects: [makeProject({ id: 'p_yard1', title: 'Yard', status: 'archived' })],
      filters: [saved({ projects: projects!, group: 'project' })], openFilterId: 'f_quick', taskLayout: 'columns',
    });
    const card = within(screen.getByRole('region', { name: 'Yard' })).getByText('Rake').closest('[data-task-id]');
    expect(card?.getAttribute('draggable')).not.toBe('true');
  });

  test('one from a newer app shows its name and what to do', () => {
    renderWithState(<TasksView />, { tasks, filters: [saved({}, { query_json: '{"version":9}' })], openFilterId: 'f_quick' });
    expect(screen.getByText(/newer version of Alongside/)).toBeTruthy();
    expect(rowIds()).toEqual([]);
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
    fireEvent.click(button('Delete filter Quick ones'));
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(button('Delete')).toBeTruthy();
    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('changing a saved filter', () => {
  const state = { tasks, filters: [saved({ maxEstimateMinutes: 15 })], openFilterId: 'f_quick' };

  test('changes can be saved or taken back', async () => {
    renderWithState(<TasksView />, state);
    const box = screen.getByRole('searchbox', { name: 'Filter tasks' });
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    fireEvent.change(box, { target: { value: 'gate ' } });
    expect((box as HTMLInputElement).value).toBe('gate ');
    expect(rowIds()).toEqual(['t_short']);
    fireEvent.click(button('Discard changes'));
    expect(rowIds()).toEqual(['t_short', 't_later']);
    fireEvent.change(box, { target: { value: 'gate ' } });
    fireEvent.click(button('Save changes'));
    expect(updateFilterAction).toHaveBeenCalledWith('f_quick', { query: { version: 1, maxEstimateMinutes: 15, text: 'gate' } }, ...anything);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  });

  test('one that was deleted meanwhile keeps the changes', async () => {
    vi.mocked(updateFilterAction).mockResolvedValueOnce(false);
    renderWithState(<TasksView />, state);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tasks' }), { target: { value: 'gate' } });
    fireEvent.click(button('Save changes'));
    await waitFor(() => expect(button('Save changes').disabled).toBe(false));
    expect(rowIds()).toEqual(['t_short']);
  });

  test('says when a project it leaves out is gone, and can do without it', () => {
    const projects = { ids: ['p_goner' as ProjectId], includeSubprojects: true, exclude: true } as TaskQuery['projects'];
    renderWithState(<TasksView />, { ...state, filters: [saved({ projects: projects! })] });
    expect(screen.getByText(/finds nothing until/)).toBeTruthy();
    expect(rowIds()).toEqual([]);
    fireEvent.click(button('Remove it from the filter'));
    expect(rowIds()).toEqual(['t_short', 't_long', 't_later']);
    expect(button('Save changes')).toBeTruthy();
  });

  test('swapping the only project it leaves out still leaves one out', () => {
    const projects = { ids: ['p_yard1' as ProjectId], includeSubprojects: true, exclude: true } as TaskQuery['projects'];
    renderWithState(<TasksView />, {
      ...state, tasks: [makeTask({ id: 't_yard1', title: 'Rake', project_id: 'p_yard1' }), makeTask({ id: 't_shed1', title: 'Lock up', project_id: 'p_shed1' })],
      projects: [makeProject({ id: 'p_yard1', title: 'Yard' }), makeProject({ id: 'p_shed1', title: 'Shed' })], filters: [saved({ projects: projects! })],
    });
    expect(rowIds()).toEqual(['t_shed1']);
    fireEvent.click(button(/^Filters/));
    const group = within(screen.getByRole('group', { name: 'Not in these projects' }));
    fireEvent.click(group.getByRole('button', { name: 'Yard' }));
    fireEvent.click(group.getByRole('button', { name: 'Shed' }));
    expect(rowIds()).toEqual(['t_yard1']);
  });

  test('it can be renamed, moved and deleted', async () => {
    renderWithState(<TasksView />, { ...state, filters: [...state.filters, saved({}, { id: 'f_other', title: 'Other', position: 2 })] });
    fireEvent.click(button('Edit filter Quick ones'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Short' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Order' }), { target: { value: '' } });
    fireEvent.click(button('Save'));
    expect(updateFilterAction).toHaveBeenCalledWith('f_quick', { title: 'Short', beforeId: null }, ...anything);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button('Edit filter Quick ones'));
    fireEvent.click(button('Delete...'));
    fireEvent.click(button('Delete'));
    expect(deleteFilterAction).toHaveBeenCalledWith('f_quick', ...anything);
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1 })).toBeNull());
  });
});

test('what the list is narrowed to can be saved, with the project it is in', async () => {
  renderWithState(<TasksView />, { tasks, projects: [makeProject({ id: 'p_yard1', title: 'Yard' })], selectedProjectId: 'p_yard1' });
  expect(screen.queryByRole('button', { name: 'Save filter' })).toBeNull();
  fireEvent.click(button('Filters'));
  expect(screen.queryByRole('group', { name: 'Projects' })).toBeNull();
  fireEvent.click(within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name: 'Waiting' }));
  fireEvent.click(button('Save filter'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: ' Stuck ' } });
  fireEvent.click(button('Save'));
  expect(createFilterAction).toHaveBeenCalledWith('Stuck', { version: 1, show: ['waiting'], projects: { ids: ['p_yard1'], includeSubprojects: true }, group: 'date' }, ...anything);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
