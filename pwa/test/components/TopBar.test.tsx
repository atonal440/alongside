// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithState } from '../helpers/renderWithState';
import { TopBar } from '../../src/components/layout/TopBar';
import { captureTask } from '../../src/quickadd/capture';

vi.mock('../../src/quickadd/capture', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/quickadd/capture')>(),
  captureTask: vi.fn(() => ({ accepted: true, refined: Promise.resolve() })),
}));

beforeEach(() => { vi.clearAllMocks(); });
const box = () => screen.getByLabelText('Add a task');
const sent = () => vi.mocked(captureTask).mock.calls.map(call => [call[0], call[3]]);

describe('TopBar capture preview', () => {
  test('says what a repeat will create, and nothing for other text', async () => {
    renderWithState(<TopBar onMenu={() => {}} menuOpen={false} />);
    await userEvent.type(box(), 'water plants tomorrow');
    expect(screen.queryByRole('button', { name: 'Keep as a task' })).toBeNull();
    await userEvent.clear(box());
    await userEvent.type(box(), 'water plants every sunday');
    expect(box()).toHaveAccessibleDescription(/^Adds the routine water plants · Weekly on Sun · first /);
    await userEvent.type(box(), '{Enter}');
    expect(sent()).toEqual([['water plants every sunday', { projectId: null, asTask: false, names: { projects: [], tags: [] } }]]);
  });

  test('keeping it as a task lasts for that text only', async () => {
    renderWithState(<TopBar onMenu={() => {}} menuOpen={false} />);
    await userEvent.type(box(), 'water plants every sunday');
    await userEvent.click(screen.getByRole('button', { name: 'Keep as a task' }));
    expect(box()).toHaveAccessibleDescription(/plain task/);
    await userEvent.keyboard('{Enter}');
    await userEvent.type(box(), 'stretch every day{Enter}');
    expect(sent().map(([, into]) => (into as { asTask: boolean }).asTask)).toEqual([true, false]);
  });
});
