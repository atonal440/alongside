// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { makeTask } from '../helpers/fixtures';
import { AllView } from '../../src/components/views/AllView';
import { completeTaskAction, reopenTaskAction } from '../../src/context/actions';

vi.mock('../../src/context/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/context/actions')>();
  return {
    ...original,
    completeTaskAction: vi.fn(async () => null),
    reopenTaskAction: vi.fn(async () => undefined),
    deferTaskAction: vi.fn(async () => undefined),
    focusTaskAction: vi.fn(async () => undefined),
    unfocusTaskAction: vi.fn(async () => undefined),
  };
});

const press = (key: string) => act(() => {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const selectedRowId = () => document.querySelector('.list-row.selected')?.getAttribute('data-task-id');
const rowIds = () => [...document.querySelectorAll('.list-row')].map(row => row.getAttribute('data-task-id'));

beforeEach(() => vi.clearAllMocks());

describe('AllView keyboard shortcuts', () => {
  test('j and k move the cursor through the list', () => {
    renderWithState(<AllView />, { tasks: [makeTask({ id: 't_a', title: 'Alpha' }), makeTask({ id: 't_b', title: 'Bravo' })] });
    const [first, second] = rowIds();
    expect(selectedRowId()).toBe(first);
    press('j');
    expect(selectedRowId()).toBe(second);
    press('k');
    expect(selectedRowId()).toBe(first);
  });

  test('x on an open task with steps completes its current step', () => {
    renderWithState(<AllView />, {
      tasks: [
        makeTask({ id: 't_parent', title: 'Parent' }),
        makeTask({ id: 't_step1', title: 'Step one', parent_id: 't_parent', position: 1 }),
      ],
    });
    fireEvent.click(screen.getByText('Parent')); // opening a task moves the cursor to it
    expect(selectedRowId()).toBe('t_parent');
    press('x');
    expect(completeTaskAction).toHaveBeenCalledWith('t_step1', expect.anything(), expect.anything());
  });

  test('x on a done task reopens it even while one of its steps is still open', () => {
    renderWithState(<AllView />, {
      statusFilter: 'done',
      tasks: [
        makeTask({ id: 't_parent', title: 'Parent', status: 'done' }),
        makeTask({ id: 't_step1', title: 'Step one', parent_id: 't_parent', position: 1 }),
      ],
    });
    expect(selectedRowId()).toBe('t_parent');
    press('x');
    expect(reopenTaskAction).toHaveBeenCalledWith('t_parent', expect.anything(), expect.anything());
    expect(completeTaskAction).not.toHaveBeenCalled();
  });

  test('/ focuses the filter, but not while the Defer menu is open', () => {
    renderWithState(<AllView />, { tasks: [makeTask({ id: 't_a', title: 'Alpha' })] });
    const filter = screen.getByPlaceholderText('Filter tasks, or Enter to add...');
    press('d');
    expect(screen.getByRole('dialog')).toBeTruthy();
    press('/');
    expect(document.activeElement).not.toBe(filter);
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    press('/');
    expect(document.activeElement).toBe(filter);
  });
});
