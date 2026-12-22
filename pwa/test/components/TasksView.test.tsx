// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { renderWithState } from '../helpers/renderWithState';
import { makeLink, makeProject, makeTask } from '../helpers/fixtures';
import { TasksView } from '../../src/components/tasks/TasksView';
import { MenuDrawer } from '../../src/components/layout/MenuDrawer';
import type { TagId } from '@shared/parse';
import type { Duty, Reminder, Tag } from '../../src/types';
import { dutyRow, reminderRow, tagRow } from '../helpers/syncFixtures';
import { addStepAction, completeTaskAction, deferTaskAction, moveStepAction, reopenProjectAction, reopenTaskAction, updateTaskAction } from '../../src/context/actions';
import { shiftDay, todayKey } from '../../src/domain/board';
import { LAYOUT_STORAGE_KEY } from '../../src/domain/layout';

vi.mock('../../src/context/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/context/actions')>();
  return {
    ...original,
    addStepAction: vi.fn(async () => undefined),
    completeTaskAction: vi.fn(async () => null),
    moveStepAction: vi.fn(async () => undefined),
    reopenProjectAction: vi.fn(async () => undefined),
    reopenTaskAction: vi.fn(async () => undefined),
    deferTaskAction: vi.fn(async () => undefined),
    focusTaskAction: vi.fn(async () => undefined),
    unfocusTaskAction: vi.fn(async () => undefined),
    updateTaskAction: vi.fn(async () => undefined),
  };
});

const TODAY = todayKey(new Date().toISOString());
const dueOn = (offset: number) => ({ due_date: `${shiftDay(TODAY, offset)}T12:00:00Z`, due_all_day: true });

const press = (key: string) => act(() => {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const cursorId = () => document.querySelector('.cursor')?.getAttribute('data-task-id');
const rowIds = () => [...document.querySelectorAll('[data-task-id]')].map(row => row.getAttribute('data-task-id'));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('priority, estimate and tags', () => {
  const tags = [tagRow('g_phone', 'phone'), tagRow('g_homee', 'home')] as unknown as Tag[];
  const state = {
    tags,
    tasks: [
      makeTask({ id: 't_call', title: 'Call', priority: 'high', estimate_minutes: 15, tag_ids: '["g_phone"]' }),
      makeTask({ id: 't_tidy', title: 'Tidy', priority: 'normal', estimate_minutes: 90, tag_ids: '["g_homee"]' }),
    ],
  };

  test('show as chips, leaving out a normal priority', () => {
    renderWithState(<TasksView />, state);
    const chips = (id: string) => [...document.querySelectorAll(`[data-task-id=${id}] .chip`)].map(chip => chip.textContent);
    expect(chips('t_call')).toEqual(['High', '15m', '@phone']);
    expect(chips('t_tidy')).toEqual(['1h 30m', '@home']);
  });

  test('narrow the list from the filter panel, which Escape closes', () => {
    renderWithState(<TasksView />, state);
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: '@phone' }));
    expect(rowIds()).toEqual(['t_call']);
    fireEvent.click(screen.getByRole('button', { name: '@home' }));
    expect(rowIds().sort()).toEqual(['t_call', 't_tidy']);
    fireEvent.click(screen.getByRole('button', { name: '1h' }));
    expect(rowIds()).toEqual(['t_call']);
    press('Escape');
    expect(screen.queryByRole('group', { name: 'Filter by' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filters: @home, @phone, up to 1h' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rowIds().sort()).toEqual(['t_call', 't_tidy']);
  });

  test('a filter by a tag that has been deleted no longer narrows the list', () => {
    renderWithState(<TasksView />, { ...state, planningFilter: { tagIds: ['g_gonee' as TagId], priorities: [], maxEstimateMinutes: null } });
    expect(rowIds()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
  });

  test('the details spell them out', () => {
    renderWithState(<TasksView />, { ...state, detailTaskId: 't_tidy' });
    expect(document.querySelector('.detail-meta')?.textContent).toContain('Normal priority- Takes 1h 30m@home');
  });
});

describe('outline', () => {
  test('lists open tasks by day, and j, k and o walk and open them', () => {
    renderWithState(<TasksView />, {
      tasks: [
        makeTask({ id: 't_late', title: 'Late one', ...dueOn(-2) }),
        makeTask({ id: 't_now', title: 'Now one', ...dueOn(0) }),
        makeTask({ id: 't_later', title: 'Later one', ...dueOn(20) }),
      ],
    });
    expect(rowIds()).toEqual(['t_late', 't_now', 't_later']);
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    expect(rowIds()).toEqual(['t_late', 't_now']);
    expect(cursorId()).toBeUndefined();
    press('j');
    press('j');
    expect(cursorId()).toBe('t_now');
    press('k');
    expect(cursorId()).toBe('t_late');
    press('o');
    expect(screen.getByRole('dialog', { name: 'Task details' })).toBeTruthy();
    press('Escape');
    expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull();
  });

  test('x completes the current step of a task with steps, and leaves a done task alone', () => {
    renderWithState(<TasksView />, {
      tasks: [
        makeTask({ id: 't_parent', title: 'Parent', ...dueOn(0) }),
        makeTask({ id: 't_step1', title: 'Step one', parent_id: 't_parent', position: 1 }),
        makeTask({ id: 't_done', title: 'Done one', status: 'done' }),
      ],
    });
    expect(screen.getByRole('button', { name: 'Mark Parent done' })).toHaveProperty('disabled', true);
    press('j');
    press('x');
    expect(completeTaskAction).toHaveBeenCalledWith('t_step1', expect.anything(), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: /^Done ?\d/ }));
    press('j');
    expect(cursorId()).toBe('t_done');
    press('x');
    expect(reopenTaskAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Done one' }));
    expect(reopenTaskAction).toHaveBeenCalledWith('t_done', expect.anything(), expect.anything());
  });
});

test('a filter on a project that no longer exists hides nothing', () => {
  renderWithState(<TasksView />, { tasks: [makeTask({ id: 't_a' })], selectedProjectId: 'p_gone' });
  expect(rowIds()).toEqual(['t_a']);
});

describe('cursor', () => {
  const three = ['t_a', 't_b', 't_c'].map((id, i) => makeTask({ id, title: id, ...dueOn(i) }));

  test('keys leave a task alone once it is no longer listed, and j carries on from its place', () => {
    renderWithState(<TasksView />, { tasks: three });
    press('j');
    press('j');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 't_' } });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 't_c' } });
    press('x');
    expect(completeTaskAction).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    press('x');
    expect(completeTaskAction).toHaveBeenCalledWith('t_b', expect.anything(), expect.anything());
  });

  test('with details open, j moves them along with the cursor, and x finishes and closes them', () => {
    renderWithState(<TasksView />, { tasks: three, taskLayout: 'columns' });
    press('j');
    press('o');
    const entries = history.length;
    press('j');
    expect(cursorId()).toBe('t_b');
    expect(history.length).toBe(entries);
    expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 't_b' })).toBeTruthy();
    press('x');
    expect(completeTaskAction).toHaveBeenCalledWith('t_b', expect.anything(), expect.anything());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(history.length).toBe(entries);
  });

  test('d opens the defer dialog, which owns the keys until Escape', () => {
    renderWithState(<TasksView />, { tasks: three });
    press('j');
    press('d');
    expect(screen.getByRole('dialog', { name: 'Defer t_a' })).toBeTruthy();
    press('x');
    expect(completeTaskAction).not.toHaveBeenCalled();
    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('columns', () => {
  function drag(id: string, section: string) {
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: '', types: ['application/x-alongside-task'] };
    fireEvent.dragStart(document.querySelector(`[data-task-id="${id}"]`)!, { dataTransfer });
    fireEvent.drop(screen.getByRole('group', { name: section }), { dataTransfer });
  }

  test('dropping a card on another column moves its due date, and back in place does nothing', () => {
    renderWithState(<TasksView />, { taskLayout: 'columns', tasks: [makeTask({ id: 't_a', ...dueOn(0) })] });
    drag('t_a', 'Due today');
    expect(updateTaskAction).not.toHaveBeenCalled();
    drag('t_a', 'Open');
    expect(updateTaskAction).toHaveBeenCalledWith('t_a', { due_date: null, due_all_day: null }, expect.anything(), expect.anything());
  });

  test('Someday and Deferred defer a card and leave its date alone', () => {
    renderWithState(<TasksView />, {
      taskLayout: 'columns',
      tasks: [
        makeTask({ id: 't_a', title: 'Movable', ...dueOn(0) }),
        makeTask({ id: 't_some', defer_kind: 'someday' }),
        makeTask({ id: 't_until', defer_kind: 'until', defer_until: `${shiftDay(TODAY, 30)}T12:00:00Z` }),
      ],
    });
    drag('t_a', 'Someday');
    expect(deferTaskAction).toHaveBeenCalledWith('t_a', { kind: 'someday' }, expect.anything(), expect.anything());
    drag('t_a', 'Deferred');
    expect(screen.getByRole('dialog', { name: 'Defer Movable' })).toBeTruthy();
    expect(updateTaskAction).not.toHaveBeenCalled();
  });

  test('a task that has not opened yet does not take a new day', () => {
    const available_from = JSON.stringify({ kind: 'date', date: shiftDay(TODAY, 30), timezone: 'UTC' });
    renderWithState(<TasksView />, { taskLayout: 'columns', tasks: [makeTask({ id: 't_a', available_from })] });
    drag('t_a', 'Tomorrow');
    expect(updateTaskAction).not.toHaveBeenCalled();
  });
});

describe('timeline', () => {
  test('shows reminders, which open their task, and coming routine tasks, which the keys pass over', () => {
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const instant = `${noon.toISOString().slice(0, 16)}:00Z`;
    const next = `${TODAY}T12:00:00Z`;
    renderWithState(<TasksView />, {
      taskLayout: 'timeline',
      tasks: [makeTask({ id: 't_aaaaa1', title: 'Call the bank', ...dueOn(3) })],
      reminders: [reminderRow('r_a', { trigger_json: `{"kind":"at","at":"${instant}"}` }) as unknown as Reminder],
      duties: [dutyRow('d_a', { title: 'Water plants', status: 'active', rrule: 'FREQ=DAILY', timezone: null, dtstart: next, next_occurrence_at: next }) as unknown as Duty],
    });
    expect(screen.getByRole('button', { name: 'Coming from a routine: Water plants' })).toBeTruthy();
    expect(rowIds()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /^Reminder at .*: Call the bank$/ }));
    expect(screen.getByRole('dialog', { name: 'Task details' })).toBeTruthy();
  });

  test('puts timed tasks on the hour grid and the rest in the anytime list', () => {
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    renderWithState(<TasksView />, {
      taskLayout: 'timeline',
      tasks: [
        makeTask({ id: 't_timed', title: 'Lunch call', due_date: noon.toISOString(), due_all_day: false }),
        makeTask({ id: 't_any', title: 'Sometime today', ...dueOn(0) }),
      ],
    });
    expect(document.querySelector('.timeline [data-task-id="t_timed"]')).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: 'Without a time' })).getByText('Sometime today')).toBeTruthy();
    expect(document.querySelectorAll('.day-tab')).toHaveLength(7);
  });
});

describe('menu', () => {
  test('switches the layout and remembers it on this device', () => {
    renderWithState(<><MenuDrawer onClose={() => undefined} onShowHelp={() => undefined} onNewProject={() => undefined} /><TasksView /></>, {
      tasks: [makeTask({ id: 't_a', title: 'Alpha', ...dueOn(0) })],
      projects: [makeProject({ id: 'p_home', title: 'Home' })],
    });
    fireEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('columns');
    expect(document.querySelector('.columns')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Home/ }));
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
    expect(rowIds()).toEqual([]);
  });
  test('counts what choosing a project will list, subprojects included', () => {
    renderWithState(<MenuDrawer onClose={() => undefined} onShowHelp={() => undefined} onNewProject={() => undefined} />, {
      tasks: [makeTask({ id: 't_a', project_id: 'p_attic' }), makeTask({ id: 't_b', project_id: 'p_shelf' })],
      projects: [
        makeProject({ id: 'p_home', title: 'Home' }),
        makeProject({ id: 'p_attic', title: 'Attic', parent_id: 'p_home' }),
        makeProject({ id: 'p_shelf', title: 'Shelf', parent_id: 'p_home', status: 'archived' }),
      ],
    });
    expect(screen.getByRole('button', { name: /^Home/ }).textContent).toBe('Home1');
  });

  test('keeps archived projects behind a toggle, to open or reopen', () => {
    renderWithState(<><MenuDrawer onClose={() => undefined} onShowHelp={() => undefined} onNewProject={() => undefined} /><TasksView /></>, {
      tasks: [makeTask({ id: 't_a', project_id: 'p_attic' })],
      projects: [
        makeProject({ id: 'p_home', title: 'Home', status: 'archived' }),
        makeProject({ id: 'p_attic', title: 'Attic', parent_id: 'p_home' }),
        makeProject({ id: 'p_shelf', title: 'Shelf', parent_id: 'p_home', status: 'archived' }),
      ],
    });
    expect(rowIds()).toEqual([]);
    expect(screen.queryByRole('button', { name: /Attic|Home/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Archived/ }));
    // Reopening this one alone would bring nothing back.
    expect(screen.queryByRole('button', { name: 'Reopen Shelf' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Home' }));
    expect(reopenProjectAction).toHaveBeenCalledWith('p_home', expect.anything(), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(rowIds()).toEqual(['t_a']);
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Reopen Home' }));
    expect(reopenProjectAction).toHaveBeenCalledTimes(2);
  });

  test('shows projects as a tree that folds, and remembers what is folded', () => {
    const menu = <MenuDrawer onClose={() => undefined} onShowHelp={() => undefined} onNewProject={() => undefined} />;
    const projects = [
      makeProject({ id: 'p_home', title: 'Home', position: 2 }),
      makeProject({ id: 'p_attic', title: 'Attic', parent_id: 'p_home' }),
      makeProject({ id: 'p_work', title: 'Work', position: 1 }),
    ];
    const titles = () => [...document.querySelectorAll('.menu-project .menu-item-title')].map(t => t.textContent);
    const { unmount } = renderWithState(menu, { projects });
    expect(titles()).toEqual(['Work', 'Home', 'Attic']);
    fireEvent.click(screen.getByRole('button', { name: 'Subprojects of Home' }));
    expect(titles()).toEqual(['Work', 'Home']);
    unmount();
    renderWithState(menu, { projects });
    expect(titles()).toEqual(['Work', 'Home']);
  });
});

describe('projects', () => {
  const projects = [
    makeProject({ id: 'p_home', title: 'Home' }),
    makeProject({ id: 'p_garden', title: 'Garden', parent_id: 'p_home' }),
    makeProject({ id: 'p_work', title: 'Work' }),
  ];
  const tasks = [
    makeTask({ id: 't_seeds', title: 'Seeds', project_id: 'p_garden', ...dueOn(0) }),
    makeTask({ id: 't_sow', title: 'Sow', project_id: 'p_garden', parent_id: 't_seeds', ...dueOn(1) }),
    makeTask({ id: 't_rent', title: 'Rent', project_id: 'p_home', ...dueOn(-1) }),
    makeTask({ id: 't_stray', title: 'Stray' }),
  ];

  test('p groups the outline by project, with a dated step only under its parent', () => {
    renderWithState(<TasksView />, { projects, tasks });
    expect(rowIds()).toEqual(['t_rent', 't_seeds', 't_sow', 't_stray']);
    press('p');
    expect(screen.getAllByRole('region').map(r => r.getAttribute('aria-label')).filter(l => l !== null)).toEqual(['Home', 'Home / Garden', 'No project']);
    expect(rowIds()).toEqual(['t_rent', 't_seeds', 't_stray']);
    expect(screen.getByRole('button', { name: 'By project' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Seeds' }));
    expect(screen.getByRole('button', { name: 'Sow' })).toBeTruthy();
  });

  test('columns by project take a dropped card into that project, and hold steps in place', () => {
    renderWithState(<TasksView />, { projects, tasks: [...tasks, makeTask({ id: 't_done', status: 'done' }), makeTask({ id: 't_left', title: 'Left', parent_id: 't_done' })], taskLayout: 'columns', taskGrouping: 'project' });
    expect([...document.querySelectorAll('.column-title')].map(t => t.firstChild?.textContent)).toEqual(['Home', 'Work', 'No project']);
    expect(document.querySelector('[data-task-id="t_left"]')?.getAttribute('draggable')).toBe('false');
    const dataTransfer = { types: ['application/x-alongside-task'], getData: () => 't_stray' };
    fireEvent.drop(screen.getByRole('group', { name: 'Garden' }), { dataTransfer });
    expect(updateTaskAction).toHaveBeenCalledWith('t_stray', { project_id: 'p_garden' }, expect.anything(), expect.anything());
  });

  test('the header says where a project is and what is in it, and leads to its subprojects', () => {
    renderWithState(<TasksView />, { projects, tasks, duties: [dutyRow('d_mow', { title: 'Mow', project_id: 'p_garden' }) as unknown as Duty], selectedProjectId: 'p_home' });
    const header = screen.getByRole('banner');
    expect(header.querySelector('.project-facts')?.textContent).toContain('2 open1 overdueNext: Today');
    expect(within(header).getByRole('button', { name: 'Routine: Mow' })).toBeTruthy();
    fireEvent.click(within(header).getByRole('button', { name: 'Garden, 1 open task' }));
    expect(rowIds()).toEqual(['t_seeds', 't_sow']);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Project path' })).getByRole('button', { name: 'Home' }));
    expect(rowIds()).toHaveLength(3);
  });

  test('x finishes the innermost current step', () => {
    renderWithState(<TasksView />, { tasks: [
      makeTask({ id: 't_top', title: 'Top' }), makeTask({ id: 't_mid', title: 'Mid', parent_id: 't_top' }), makeTask({ id: 't_leaf', title: 'Leaf', parent_id: 't_mid' }),
    ] });
    press('j');
    press('x');
    expect(completeTaskAction).toHaveBeenCalledWith('t_leaf', expect.anything(), expect.anything());
  });

  test('steps of a step that waits its turn wait too, and a half-typed step stays with its task', () => {
    renderWithState(<TasksView />, { tasks: [
      makeTask({ id: 't_top', title: 'Top', ...dueOn(0) }), makeTask({ id: 't_one', title: 'One', parent_id: 't_top', position: 1 }),
      makeTask({ id: 't_two', title: 'Two', parent_id: 't_top', position: 2 }), makeTask({ id: 't_under', title: 'Under', parent_id: 't_two' }),
      makeTask({ id: 't_other', title: 'Other', ...dueOn(1) }),
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Top' }));
    expect(screen.getAllByRole<HTMLButtonElement>('button', { name: /^(Mark step|Step)/ }).map(check => check.disabled)).toEqual([false, true, true]);
    press('j');
    press('o');
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a step' }), { target: { value: 'Half' } });
    press('j');
    expect(screen.getByRole('heading', { name: 'Other' })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Add a step' }).value).toBe('');
  });

  test('details add and reorder steps, and name the archived project hiding a blocker', () => {
    renderWithState(<TasksView />, {
      projects: [makeProject({ id: 'p_old', title: 'Old', status: 'archived' })],
      tasks: [
        makeTask({ id: 't_top', title: 'Top' }),
        makeTask({ id: 't_one', title: 'One', parent_id: 't_top', position: 1 }), makeTask({ id: 't_two', title: 'Two', parent_id: 't_top', position: 2 }),
        makeTask({ id: 't_wait', title: 'Hidden one', project_id: 'p_old' }),
      ],
      links: [makeLink({ from_task_id: 't_wait', to_task_id: 't_top' })],
      detailTaskId: 't_top',
    });
    const details = within(screen.getByRole('dialog', { name: 'Task details' }));
    expect(details.getByText('(in archived Old)')).toBeTruthy();
    fireEvent.click(details.getByRole('button', { name: 'Move Two up' }));
    expect(moveStepAction).toHaveBeenCalledWith('t_two', -1, expect.anything(), expect.anything());
    fireEvent.change(details.getByRole('textbox', { name: 'Add a step' }), { target: { value: ' Three ' } });
    fireEvent.click(details.getByRole('button', { name: 'Add' }));
    expect(addStepAction).toHaveBeenCalledWith('t_top', 'Three', expect.anything(), expect.anything());
  });
});
