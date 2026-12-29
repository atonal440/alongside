// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { DataCard } from '../../src/components/views/DataCard';
import { registerSyncCallback } from '../../src/context/actions';
import { installFetchStub, type FetchStub } from '../helpers/fetchStub';
import { renderWithState } from '../helpers/renderWithState';

const POINTS = {
  contractVersion: 2, available: true, earliest: '2026-12-01T00:00:00.000Z', migrations: [], newer: [],
  points: [{ bookmark: '0000000a-00000001', at: '2026-12-20T10:00:00.000Z', reason: 'migration', migrations: ['011_duty_sets'], reapplies: ['011_duty_sets'], newer: [] }],
};
const EXPORT = {
  version: 2, exported_at: '2026-12-01T00:00:00.000Z', tasks: [], projects: [], links: [], duties: [], reminders: [], tags: [], filters: [],
  preferences: [], planning_settings: null, action_log: [], command_audit: [],
};
const COUNTS = { tasks: 0, projects: 0, links: 0, duties: 0, reminders: 0, tags: 0, filters: 0, preferences: 0, planning_settings: 0, action_log: 0 };
const restoreResult = (applied: boolean) => ({
  contractVersion: 2, mode: applied ? 'apply' : 'preflight', applied, previousCursor: { epoch: 1, sequence: 5 },
  resultingCursor: applied ? { epoch: 2, sequence: 5 } : null, replaces: { ...COUNTS, tasks: 4 }, restores: COUNTS,
  notRestored: { command_audit: 0 }, requiredStatements: 9, limit: null, nextEpoch: 2,
});

let stub: FetchStub;
const sync = vi.fn();
const json = (path: string, body: unknown, status = 200) => stub.respondWith({ path }, { type: 'json', status, body });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const status = (text: string | RegExp) => waitFor(() => expect(screen.getByRole('status').textContent).toMatch(text));

beforeEach(() => {
  stub = installFetchStub();
  sync.mockClear();
  registerSyncCallback(sync);
  json('/restore-points', POINTS);
});
afterEach(() => { stub.restore(); registerSyncCallback(null); vi.restoreAllMocks(); });

const chooseFile = (text: string) => fireEvent.change(screen.getByLabelText('Downloaded file'), {
  target: { files: [Object.assign(new File([text], 'copy.json'), { text: async () => text })] }, // jsdom has no File.text().
});

describe('DataCard', () => {
  test('downloads what the server sent, with parts this build does not know', async () => {
    const saved: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { saved.push(blob); return 'blob:x'; }, revokeObjectURL: () => undefined }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderWithState(<DataCard />);
    json('/export', { ...EXPORT, future: [1] });
    click('Download everything');
    await status(/^Saved alongside-.*\.json\.$/);
    expect(saved).toHaveLength(1);
    const text = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(saved[0]!); });
    expect(JSON.parse(String(text))).toEqual({ ...EXPORT, future: [1] });
  });

  test('goes back to a restore point after a warning, then syncs and lists the undo', async () => {
    renderWithState(<DataCard />);
    await screen.findByText('Before the database change: duty sets');
    click(/^Go back to .*duty sets$/);
    expect(screen.getByRole('dialog').textContent).toContain('revert its pull request first');
    json('/rollback', { contractVersion: 2, rolledBack: true, undo: { bookmark: '0000000a-00000009' } });
    json('/restore-points', { ...POINTS, points: [{ ...POINTS.points[0], bookmark: '0000000a-00000009', reason: 'rollback', migrations: [] }, ...POINTS.points] });
    click('Go back');
    await status(/^Went back to/);
    expect(await screen.findByText('Before going back')).toBeTruthy();
    expect(stub.calls.find(call => call.path.endsWith('/rollback'))!.body).toEqual({ contractVersion: 2, target: { bookmark: '0000000a-00000001' } });
    expect(sync).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('says so when the answer to going back is lost', async () => {
    renderWithState(<DataCard />);
    await screen.findByText('Before the database change: duty sets');
    click(/^Go back to .*duty sets$/);
    stub.networkError({ path: '/rollback' });
    json('/restore-points', POINTS);
    click('Go back');
    await status(/^Couldn't confirm going back\. No answer/);
    expect(sync).toHaveBeenCalled();
  });

  test('shows no list, rather than an old one, when it cannot be loaded after going back', async () => {
    renderWithState(<DataCard />);
    await screen.findByText('Before the database change: duty sets');
    click(/^Go back to .*duty sets$/);
    json('/rollback', { contractVersion: 2, rolledBack: true, undo: { bookmark: '0000000a-00000009' } });
    json('/restore-points', {}, 500);
    click('Go back');
    await status(/^Went back to .* could not be loaded/);
    expect(screen.queryByText('Before the database change: duty sets')).toBeNull();
  });

  test('passes on what the server says to do next', async () => {
    renderWithState(<DataCard />);
    await screen.findByText('Before the database change: duty sets');
    click(/^Go back to .*duty sets$/);
    json('/rollback', { contractVersion: 2, error: { code: 'rollback_unfinished', path: [], message: 'Not finished.', retryable: false, recoveryHint: 'Wait 15 minutes.' } }, 500);
    json('/restore-points', POINTS);
    click('Go back');
    await status(/Not finished\. Wait 15 minutes\.$/);
  });

  test('checks a file first, and replaces everything only when confirmed', async () => {
    renderWithState(<DataCard />);
    json('/sync/snapshot', { contractVersion: 2, cursor: { epoch: 1, sequence: 5 }, structuralRevision: 0, entities: [] });
    json('/restore', restoreResult(false));
    chooseFile(JSON.stringify(EXPORT));
    expect((await screen.findByRole('dialog')).textContent).toContain('Tasks: 4 now, 0 in the file');
    expect(sync).not.toHaveBeenCalled();
    json('/restore', restoreResult(true));
    json('/restore-points', POINTS);
    click('Replace everything');
    await status('Restored from the file.');
    expect(stub.calls.filter(call => call.path.endsWith('/restore')).map(call => call.body)).toMatchObject([
      { mode: 'preflight', expectedCursor: { epoch: 1, sequence: 5 } }, { mode: 'apply', expectedCursor: { epoch: 1, sequence: 5 } }]);
  });

  test('refuses a file that is not a download', async () => {
    renderWithState(<DataCard />);
    chooseFile('hello');
    await status('copy.json is not an Alongside download');
    expect(stub.calls.every(call => call.path.endsWith('/restore-points'))).toBe(true);
  });
});
