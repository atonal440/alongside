// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { makeLink, makeTask } from '../helpers/fixtures';
import { Toast } from '../../src/components/common/Toast';
import { SuggestView } from '../../src/components/views/SuggestView';
import { AllView } from '../../src/components/views/AllView';
import { DetailView } from '../../src/components/views/DetailView';
import { EditView } from '../../src/components/views/EditView';
import { parseHistoryState } from '../../src/hooks/useHistory';

describe('Toast XSS safety', () => {
  test('renders HTML-like toast messages as plain text, never injected markup', () => {
    const { container } = renderWithState(<Toast />, { toastMessage: '<img src=x onerror=alert(1)>' });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('live PWA views', () => {
  test('SuggestView renders quick-add bar and top ready task', () => {
    renderWithState(<SuggestView />, { tasks: [makeTask({ id: 't_1', title: 'Top priority' })] });
    expect(screen.getByPlaceholderText('Add a task...')).toBeTruthy();
    expect(screen.getByText('Top priority')).toBeTruthy();
  });

  test('AllView renders filter counts and task rows', () => {
    renderWithState(<AllView />, {
      tasks: [
        makeTask({ id: 't_1', title: 'Active task' }),
        makeTask({ id: 't_2', title: 'Done task', status: 'done' }),
      ],
    });
    expect(screen.getByText('Active task')).toBeTruthy();
    expect(screen.getByText('All Tasks')).toBeTruthy();
  });

  test('DetailView does not duplicate the due date when a task is overdue', () => {
    const overdue = makeTask({ id: 't_1', title: 'Late task', due_date: '2020-01-01T12:00:00Z', due_all_day: true });
    renderWithState(<DetailView />, { tasks: [overdue], detailTaskId: 't_1' });
    expect(screen.getByText(/Overdue ·/)).toBeTruthy();
    expect(screen.queryByText(/- Due /)).toBeNull();
  });

  test('EditView labels related links as Related instead of Blocks/Blocked by', () => {
    const a = makeTask({ id: 't_1', title: 'Task A' });
    const b = makeTask({ id: 't_2', title: 'Task B' });
    const rel = makeLink({ from_task_id: 't_1', to_task_id: 't_2', link_type: 'related' });
    renderWithState(<EditView />, { tasks: [a, b], links: [rel], editingTaskId: 't_1' });
    expect(screen.getByText('Related: Task B')).toBeTruthy();
    expect(screen.queryByText(/Blocks: Task B/)).toBeNull();
  });
});

describe('parseHistoryState', () => {
  test('accepts valid navigation state and rejects malformed or retired view names', () => {
    expect(parseHistoryState({ view: 'suggest', detailId: null, editId: null })).toEqual({ view: 'suggest', detailId: null, editId: null });
    expect(parseHistoryState({ view: 'review', detailId: null, editId: null })).toBeNull();
    expect(parseHistoryState({ view: 'suggest', detailId: 123, editId: null })).toBeNull();
    expect(parseHistoryState(null)).toBeNull();
  });
});
