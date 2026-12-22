// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { makeProject, makeTask } from '../helpers/fixtures';
import { dutyRow, tagRow } from '../helpers/syncFixtures';
import { TagsView } from '../../src/components/views/TagsView';
import { useAppState } from '../../src/hooks/useAppState';
import { deleteTagAction, saveTagAction } from '../../src/context/actions';
import type { Duty, Tag } from '../../src/types';

vi.mock('../../src/context/actions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/context/actions')>(),
  saveTagAction: vi.fn(async () => true),
  deleteTagAction: vi.fn(async () => undefined),
}));

const STATE = {
  currentView: 'tags' as const,
  tags: [tagRow('g_phone', 'phone'), tagRow('g_homee', 'home')] as unknown as Tag[],
  tasks: [
    makeTask({ id: 't_a', tag_ids: '["g_phone"]' }),
    makeTask({ id: 't_b', tag_ids: '["g_phone"]', status: 'done' }),
  ],
  duties: [dutyRow('d_water1', { tag_ids: '["g_phone"]' }) as unknown as Duty],
};

function Where() {
  const { state } = useAppState();
  return <output>{state.currentView} {state.outlineScope} {state.filterDraft?.tags?.any?.join()}</output>;
}

beforeEach(() => { vi.clearAllMocks(); });

describe('TagsView', () => {
  test('lists tags by name with what carries them, and shows a tag’s tasks', () => {
    renderWithState(<><TagsView /><Where /></>, STATE);
    expect(screen.getAllByRole('button', { name: /^Show tasks/ }).map(b => b.textContent)).toEqual(['@home0 open tasks', '@phone1 open task, 1 routine']);
    fireEvent.click(screen.getByRole('button', { name: 'Show tasks tagged phone' }));
    expect(screen.getByRole('status').textContent).toBe('tasks open g_phone');
  });

  test('opens the list its tasks are in, whichever was open before', () => {
    const deferred = makeTask({ id: 't_c', tag_ids: '["g_homee"]', defer_kind: 'someday' });
    renderWithState(<><TagsView /><Where /></>, { ...STATE, tasks: [...STATE.tasks, deferred], outlineScope: 'done' });
    fireEvent.click(screen.getByText('0 open tasks, 1 deferred'));
    expect(screen.getByRole('status').textContent).toBe('tasks deferred g_homee');
    fireEvent.click(screen.getByText('1 open task, 1 routine'));
    expect(screen.getByRole('status').textContent).toBe('tasks open g_phone');
  });

  test('leaves out tasks that an archived project hides, as the list it opens does', () => {
    const garden = makeProject({ id: 'p_old', status: 'archived' });
    const hidden = makeTask({ id: 't_c', tag_ids: '["g_homee"]', project_id: 'p_old' });
    renderWithState(<TagsView />, { ...STATE, projects: [garden], tasks: [...STATE.tasks, hidden] });
    expect(screen.getByRole('button', { name: 'Show tasks tagged home' }).textContent).toBe('@home0 open tasks');
  });

  test('adds and renames, refusing a name that can’t be one', async () => {
    renderWithState(<TagsView />, STATE);
    const box = screen.getByLabelText('New tag') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'x'.repeat(51) } });
    fireEvent.click(screen.getByText('Add'));
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.change(box, { target: { value: '@errand' } });
    fireEvent.click(screen.getByText('Add'));
    await waitFor(() => expect(box.value).toBe(''));
    expect(saveTagAction).toHaveBeenCalledWith(null, 'errand', expect.anything(), expect.anything());

    fireEvent.click(screen.getByRole('button', { name: 'Rename home' }));
    fireEvent.change(screen.getByLabelText('New name for home'), { target: { value: 'house' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(saveTagAction).toHaveBeenCalledWith('g_homee', 'house', expect.anything(), expect.anything()));
  });

  test('deletes only after saying what it comes off, finished tasks included', () => {
    renderWithState(<TagsView />, STATE);
    fireEvent.click(screen.getByRole('button', { name: 'Delete phone' }));
    expect(screen.getByText(/It comes off 2 tasks and 1 routine, which stay/)).toBeTruthy();
    expect(deleteTagAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Delete it'));
    expect(deleteTagAction).toHaveBeenCalledWith('g_phone', expect.anything(), expect.anything());
  });
});
