// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useContext } from 'react';
import { AppContext } from '../../src/context/AppContext';
import { ProjectDialog } from '../../src/components/projects/ProjectDialog';
import { archiveProjectAction, createProjectAction, deleteProjectAction, updateProjectAction } from '../../src/context/actions';
import { renderWithState } from '../helpers/renderWithState';
import { makeProject, makeTask } from '../helpers/fixtures';
import type { Project } from '../../src/types';

vi.mock('../../src/context/actions', () => ({
  archiveProjectAction: vi.fn(async () => undefined),
  createProjectAction: vi.fn(async () => 'p_new01'),
  deleteProjectAction: vi.fn(async () => true),
  reopenProjectAction: vi.fn(async () => undefined),
  updateProjectAction: vi.fn(async () => undefined),
}));
beforeEach(() => { vi.clearAllMocks(); });

const home = makeProject({ id: 'p_home', title: 'Home', position: 1 });
const old = makeProject({ id: 'p_old', title: 'Old', position: 2, status: 'archived' });
const work = makeProject({ id: 'p_work', title: 'Work', position: 3 });
const shed = makeProject({ id: 'p_shed', title: 'Shed', parent_id: 'p_home', status: 'archived' });

const select = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const anything = [expect.anything(), expect.anything()];

function setup(project: Project | null, state: Parameters<typeof renderWithState>[1]) {
  const onClose = vi.fn();
  let sync: (projects: Project[]) => void = () => undefined;
  function Harness() {
    const { dispatch } = useContext(AppContext)!;
    sync = projects => dispatch({ type: 'SET_DATA', tasks: [], links: [], duties: [], reminders: [], tags: [], filters: [], planningZone: null, projects });
    return <ProjectDialog project={project} onClose={onClose} />;
  }
  renderWithState(<Harness />, state);
  return { onClose, sync: (projects: Project[]) => sync(projects) };
}

describe('editing', () => {
  test('shows the place a project has, skipping archived neighbours, and can move it last', async () => {
    const { onClose } = setup(home, { projects: [home, old, work] });
    expect(select('Order').selectedOptions[0]?.textContent).toBe('Before Work');
    expect(button('Save').disabled).toBe(true);
    fireEvent.change(select('Order'), { target: { value: '' } });
    fireEvent.click(button('Save'));
    expect(updateProjectAction).toHaveBeenCalledWith('p_home', { place: { parentId: null, beforeId: null } }, ...anything);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  test('archiving counts only what is still open, and deleting is refused with subprojects', () => {
    setup(home, { projects: [home, shed], tasks: [makeTask({ id: 't_a', project_id: 'p_home' }), makeTask({ id: 't_b', project_id: 'p_shed' })] });
    fireEvent.click(button('Delete...'));
    expect(screen.getByText('It has 1 subproject. Move or delete that first.')).toBeTruthy();
    expect(button('Delete').disabled).toBe(true);
    fireEvent.click(button('Back'));
    fireEvent.click(button('Archive...'));
    expect(screen.getByText('It and 1 open task leave your lists. Reopening it brings everything back.')).toBeTruthy();
    fireEvent.click(button('Archive'));
    expect(archiveProjectAction).toHaveBeenCalledWith('p_home', ...anything);
  });

  test('deleting an archived project says what comes back', () => {
    setup(old, { projects: [old], tasks: [makeTask({ id: 't_a', project_id: 'p_old' })] });
    fireEvent.click(button('Delete...'));
    expect(screen.getByText('Its 1 task stays, with no project.')).toBeTruthy();
    expect(screen.getByText('1 open task will be back in your lists.')).toBeTruthy();
    fireEvent.click(button('Delete'));
    expect(deleteProjectAction).toHaveBeenCalledWith('p_old', ...anything);
  });
});

test('a rename does not move a project whose parent disappears meanwhile', async () => {
  const garden = makeProject({ id: 'p_garden', title: 'Garden', parent_id: 'p_home' });
  const { sync } = setup(garden, { projects: [home, work, garden] });
  sync([work, { ...garden, parent_id: work.id }]);
  expect(button('Save').disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Yard' } });
  fireEvent.click(button('Save'));
  expect(updateProjectAction).toHaveBeenCalledWith('p_garden', { title: 'Yard' }, ...anything);
});

test('a new project asks for another place when the one it was to go in disappears', async () => {
  const { sync } = setup(null, { projects: [home, work] });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: ' Garden ' } });
  fireEvent.change(select('Inside'), { target: { value: 'p_home' } });
  await waitFor(() => expect(select('Inside').value).toBe('p_home'));
  sync([work]);
  await waitFor(() => expect(select('Inside').selectedOptions[0]?.textContent).toBe('A project that was deleted'));
  expect(button('Create').disabled).toBe(true);
  fireEvent.change(select('Inside'), { target: { value: '' } });
  fireEvent.click(button('Create'));
  expect(createProjectAction).toHaveBeenCalledWith('Garden', null, ...anything);
});
