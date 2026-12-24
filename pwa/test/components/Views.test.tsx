// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { makeLink, makeTask } from '../helpers/fixtures';
import { Toast } from '../../src/components/common/Toast';
import { TaskDetail } from '../../src/components/task/TaskDetail';
import type { TaskActions } from '../../src/components/tasks/types';
import { EditView } from '../../src/components/views/EditView';
import { parseHistoryState } from '../../src/hooks/useHistory';

const noActions: TaskActions = {
  open: () => undefined,
  toggle: () => undefined,
  completeStep: () => undefined,
  edit: () => undefined,
  toggleFocus: () => undefined,
  defer: () => undefined, remind: () => undefined, dismissReminder: () => undefined, resumeReminder: () => undefined,
  putInSomeday: () => undefined, moveToDay: () => undefined, moveToProject: () => undefined,
  addStep: () => undefined, moveStep: () => undefined, detachStep: () => undefined,
};

describe('Toast XSS safety', () => {
  test('renders HTML-like toast messages as plain text, never injected markup', () => {
    const { container } = renderWithState(<Toast />, { toastMessage: '<img src=x onerror=alert(1)>' });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('live PWA views', () => {
  test('TaskDetail does not duplicate the due date when a task is overdue', () => {
    const overdue = makeTask({ id: 't_1', title: 'Late task', due_date: '2020-01-01T12:00:00Z', due_all_day: true });
    renderWithState(<TaskDetail task={overdue} actions={noActions} />, { tasks: [overdue] });
    expect(screen.getByText(/Overdue ·/)).toBeTruthy();
    expect(screen.queryByText(/- Due /)).toBeNull();
  });

  test('TaskDetail offers to skip only what a routine made, and asks first', () => {
    const made = makeTask({ id: 't_1', title: 'Water', duty_id: 'd_water1', occurrence_at: '2030-01-01T12:00:00Z' });
    const plain = makeTask({ id: 't_2', title: 'Plain' });
    const { unmount } = renderWithState(<TaskDetail task={plain} actions={noActions} />, { tasks: [plain] });
    expect(screen.queryByText('Skip this one')).toBeNull();
    unmount();
    const step = makeTask({ id: 't_3', title: 'Fill the can', parent_id: 't_1', status: 'done' });
    renderWithState(<TaskDetail task={made} actions={noActions} />, { tasks: [made, step] });
    fireEvent.click(screen.getByText('Skip this one'));
    expect(screen.getByText('Finish as it is')).toBeTruthy();
    fireEvent.click(screen.getByText('Keep'));
    expect(screen.getByText('Skip this one')).toBeTruthy();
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
    expect(parseHistoryState({ view: 'tasks', projectId: null, detailId: null, editId: null })).toEqual({ view: 'tasks', projectId: null, filterId: null, detailId: null, editId: null });
    expect(parseHistoryState({ view: 'suggest', projectId: null, detailId: null, editId: null })).toBeNull();
    expect(parseHistoryState({ view: 'review', projectId: null, detailId: null, editId: null })).toBeNull();
    expect(parseHistoryState({ view: 'tasks', projectId: null, detailId: 123, editId: null })).toBeNull();
    expect(parseHistoryState(null)).toBeNull();
  });
});
