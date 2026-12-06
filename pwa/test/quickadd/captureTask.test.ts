import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import type { BoundedString, NonEmptyString } from '@shared/parse';
import { installFetchStub } from '../helpers/fetchStub';
import { deleteTaskAction, registerSyncCallback, updateTaskAction } from '../../src/context/actions';
import type { AppAction } from '../../src/context/reducer';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import { closeDb } from '../../src/idb/db';
import { resetPullCache } from '../../src/sync/pull';
import { captureTask, type CaptureDeps } from '../../src/quickadd/capture';
import type { QuickAddParse } from '../../src/quickadd/parse';
import { config } from '../helpers/syncFixtures';

const NOW = new Date(2026, 11, 5, 21, 46);
const parsed = (over: Partial<QuickAddParse>): QuickAddParse => ({ date: null, time: null, recurrence: null, approx: false, rest: '', spans: [], ...over });

function makeDispatch() {
  const actions: AppAction[] = [];
  return { actions, dispatch: (a: AppAction) => { actions.push(a); } };
}
const lastData = (actions: AppAction[]) => [...actions].reverse().find((a): a is Extract<AppAction, { type: 'SET_DATA' }> => a.type === 'SET_DATA');
const toasts = (actions: AppAction[]) => actions.flatMap(a => (a.type === 'SET_TOAST' && a.message ? [a.message] : []));
const intents = async () => (await idbGetPendingOps()).map(o => (o as { intent: { kind: string } }).intent);

beforeEach(async () => { closeDb(); await resetIdb(); resetPullCache(); registerSyncCallback(() => {}); });
afterEach(() => { closeDb(); vi.restoreAllMocks(); });

describe('captureTask', () => {
  test('queues the task as typed before anything is read, then applies the date, time and title as an edit', async () => {
    const stub = installFetchStub();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const deps: CaptureDeps = {
      parse: async () => { await gate; return parsed({ date: '2026-12-06', time: '17:00', rest: 'call mom' }); },
      interpret: async () => ({ title: 'Call Mom', notes: 'about the trip', task_type: 'plan' }),
    };
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow at 5pm', config, dispatch, deps, NOW);
    expect(handle.accepted).toBe(true);

    // Nothing has been read yet, and the task is already queued with the typed text.
    await vi.waitFor(async () => expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'call mom tomorrow at 5pm' }]));
    release();
    await handle.refined;

    expect(await intents()).toMatchObject([
      { kind: 'task.create', title: 'call mom tomorrow at 5pm', taskType: 'action' },
      { kind: 'task.content', title: 'Call Mom', notes: 'about the trip' },
      { kind: 'task.type', taskType: 'plan' },
      { kind: 'task.schedule', dueAllDay: false },
    ]);
    expect(lastData(actions)?.tasks).toMatchObject([{ title: 'Call Mom', notes: 'about the trip', task_type: 'plan', due_all_day: false }]);
    expect(toasts(actions)[0]).toMatch(/^Added “Call Mom” · due /);
    stub.restore();
    expect(stub.calls).toHaveLength(0);
  });

  test('plain text queues one create and nothing more', async () => {
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('buy milk', config, dispatch, { parse: async () => parsed({ rest: 'buy milk' }), interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'buy milk' }]);
    expect(toasts(actions)).toEqual([]);
  });

  test('fields the user changed while the text was being read are left as they made them', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow', config, dispatch, {
      parse: async () => { await gate; return parsed({ date: '2026-12-06', rest: 'call mom' }); },
      interpret: async () => ({ title: 'Call Mom', notes: 'about the trip', task_type: 'plan' }),
    }, NOW);
    await vi.waitFor(async () => expect(await intents()).toHaveLength(1));
    const id = (await idbGetPendingOps()).map(o => (o as { intent: { id: string } }).intent.id)[0]!;
    await updateTaskAction(id, { title: 'Phone Mom' as NonEmptyString<200>, notes: 'mine' as BoundedString<10000> }, config, dispatch);
    release();
    await handle.refined;
    // The title and notes stay the user's; the type and due date, which they left alone, are filled in.
    expect(lastData(actions)?.tasks[0]).toMatchObject({ title: 'Phone Mom', notes: 'mine', task_type: 'plan', due_all_day: true });
    expect(lastData(actions)?.tasks[0]?.due_date).not.toBeNull();
    expect(toasts(actions)).toEqual([]);
  });

  test('a task deleted while it was being read is not touched', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow', config, dispatch, {
      parse: async () => { await gate; return parsed({ date: '2026-12-06', rest: 'call mom' }); },
      interpret: async () => null,
    }, NOW);
    await vi.waitFor(async () => expect(await intents()).toHaveLength(1));
    const id = (await idbGetPendingOps()).map(o => (o as { intent: { id: string } }).intent.id)[0]!;
    await deleteTaskAction(id, config, dispatch);
    release();
    await handle.refined;
    expect((await intents()).map(i => i.kind)).toEqual(['task.create', 'task.delete']);
  });

  test('a repeat stays in the title and the user is told why', async () => {
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('water plants every sunday', config, dispatch, { parse: async () => parsed({ recurrence: 'FREQ=WEEKLY;BYDAY=SU', rest: 'water plants' }), interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'water plants every sunday' }]);
    expect(toasts(actions)[0]).toMatch(/not in the web app yet/);
  });

  test('empty and over-long text is refused with a toast and queues nothing', async () => {
    const { actions, dispatch } = makeDispatch();
    expect(captureTask('   ', config, dispatch, { parse: async () => parsed({}), interpret: async () => null }, NOW).accepted).toBe(false);
    expect(captureTask('x'.repeat(201), config, dispatch, { parse: async () => parsed({}), interpret: async () => null }, NOW).accepted).toBe(false);
    expect(await intents()).toEqual([]);
    expect(toasts(actions)).toHaveLength(2);
  });

  test('a parser that fails to load leaves the typed task alone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow', config, dispatch, { parse: async () => { throw new Error('offline'); }, interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'call mom tomorrow' }]);
  });
});
