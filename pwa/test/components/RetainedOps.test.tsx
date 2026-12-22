// @vitest-environment jsdom
import { describe, test, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetIdb } from '../helpers/idb';
import { renderWithState } from '../helpers/renderWithState';
import { closeDb } from '../../src/idb/db';
import { idbRetainOp, idbGetRetainedOps } from '../../src/idb/retainedOps';
import { RetainedOps } from '../../src/components/layout/RetainedOps';
import { makeTask } from '../helpers/fixtures';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import type { CommandId, IsoDateTime } from '@shared/parse';
import type { PendingOp } from '../../src/api/pendingOps';

beforeEach(async () => { closeDb(); await resetIdb(); });

const cmd = (intent: Record<string, unknown>): PendingOp => ({
  op: 'command',
  commandId: 'c_old001' as CommandId,
  intent: intent as PendingOp['intent'],
  base: 1,
  created_at: '2026-10-02T09:00:00.000Z' as IsoDateTime,
  attempts: 0,
});

describe('RetainedOps', () => {
  test('renders nothing when there is nothing retained', async () => {
    const { container } = renderWithState(<RetainedOps />);
    await new Promise(r => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });

  test('lists refused changes and discards on request', async () => {
    await idbRetainOp(cmd({ kind: 'task.complete', id: 't_abc001', successorId: null }), { kind: 'rejected', status: 409, message: 'stale' });
    renderWithState(<RetainedOps />);
    expect(await screen.findByText('Needs attention (1)')).toBeTruthy();
    expect(screen.getByText('stale')).toBeTruthy();
    await userEvent.click(screen.getByText('Discard'));
    await waitFor(async () => expect(await idbGetRetainedOps()).toEqual([]));
    await waitFor(() => expect(screen.queryByText('Needs attention (1)')).toBeNull());
  });

  test('retries a refused command when its target task still exists', async () => {
    await idbRetainOp(cmd({ kind: 'task.content', id: 't_abc001', title: 'Mine', notes: 'n' }), { kind: 'conflict', status: 409, message: 'stale', currentRevision: 2 });
    renderWithState(<RetainedOps />, { tasks: [makeTask({ id: 't_abc001', title: 'Theirs' })] });
    await userEvent.click(await screen.findByText('Retry'));
    await waitFor(async () => expect(await idbGetPendingOps()).toMatchObject([{ op: 'command', intent: { kind: 'task.content', title: 'Mine', notes: 'n' } }]));
    expect(await idbGetRetainedOps()).toEqual([]);
  });

  test('a change held behind a refused edit gets its Retry once that edit is dealt with', async () => {
    await idbRetainOp(cmd({ kind: 'task.content', id: 't_abc001', title: 'Mine' }), { kind: 'conflict', status: 409, message: 'stale', currentRevision: 2 });
    await idbRetainOp(cmd({ kind: 'task.complete', id: 't_abc001', successorId: null }), { kind: 'dependency', dependsOn: 't_abc001', message: 'Held back.' });
    renderWithState(<RetainedOps />, { tasks: [makeTask({ id: 't_abc001' })] });
    expect(await screen.findByText('Held back. Retry or discard that one first.')).toBeTruthy();
    expect(screen.getAllByText('Retry')).toHaveLength(1);
    await userEvent.click(screen.getAllByText('Discard')[0]!);
    expect(await screen.findByText('Held back.')).toBeTruthy();
    // It moved up under the pointer, so the second half of a double click must not reach it.
    expect(screen.getByText('Retry')).toBeDisabled();
    await waitFor(() => expect(screen.getByText('Retry')).toBeEnabled(), { timeout: 2000 });
    await userEvent.click(screen.getByText('Retry'));
    await waitFor(async () => expect(await idbGetPendingOps()).toMatchObject([{ intent: { kind: 'task.complete' } }]));
  });
});
