import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import type { BoundedString, NonEmptyString, TaskId } from '@shared/parse';
import { installFetchStub } from '../helpers/fetchStub';
import { deleteTaskAction, registerSyncCallback, updateTaskAction } from '../../src/context/actions';
import type { AppAction } from '../../src/context/reducer';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import { closeDb } from '../../src/idb/db';
import { resetPullCache } from '../../src/sync/pull';
import { captureTask, type CaptureDeps } from '../../src/quickadd/capture';
import type { QuickAddParse } from '@shared/quickadd/parser';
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
      parse: () => parsed({ date: '2026-12-06', time: '17:00', rest: 'call mom' }),
      interpret: async () => { await gate; return { title: 'Call Mom', notes: 'about the trip', task_type: 'plan' }; },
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
    const handle = captureTask('buy milk', config, dispatch, { parse: () => parsed({ rest: 'buy milk' }), interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'buy milk' }]);
    expect(toasts(actions)).toEqual([]);
  });

  test('fields the user changed while the text was being read are left as they made them', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow', config, dispatch, {
      parse: () => parsed({ date: '2026-12-06', rest: 'call mom' }),
      interpret: async () => { await gate; return { title: 'Call Mom', notes: 'about the trip', task_type: 'plan' }; },
    }, NOW);
    await vi.waitFor(async () => expect(await intents()).toHaveLength(1));
    const id = (await idbGetPendingOps()).map(o => (o as { intent: { id: TaskId } }).intent.id)[0]!;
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
      parse: () => parsed({ date: '2026-12-06', rest: 'call mom' }),
      interpret: async () => { await gate; return null; },
    }, NOW);
    await vi.waitFor(async () => expect(await intents()).toHaveLength(1));
    const id = (await idbGetPendingOps()).map(o => (o as { intent: { id: TaskId } }).intent.id)[0]!;
    await deleteTaskAction(id, config, dispatch);
    release();
    await handle.refined;
    expect((await intents()).map(i => i.kind)).toEqual(['task.create', 'task.delete']);
  });

  test('a repeat stays in the title and the user is told why', async () => {
    const { actions, dispatch } = makeDispatch();
    const handle = captureTask('water plants every sunday', config, dispatch, { parse: () => parsed({ recurrence: 'FREQ=WEEKLY;BYDAY=SU', rest: 'water plants' }), interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'water plants every sunday' }]);
    expect(toasts(actions)[0]).toMatch(/created in Routines/);
  });

  test('marks become the task’s project, priority, estimate and tags, making tags that are new', async () => {
    const { actions, dispatch } = makeDispatch();
    const plain = { parse: (text: string) => parsed({ rest: text }), interpret: async () => null };
    await captureTask('book flights @travel', config, dispatch, plain, NOW).refined;
    await captureTask('buy adapter !high ~1h30m @Travel @errand', config, dispatch, plain, NOW).refined;
    const data = lastData(actions)!;
    expect(data.tags.map(tag => tag.title)).toEqual(['travel', 'errand']);
    const [travel, errand] = data.tags.map(tag => tag.id);
    expect(data.tasks.find(t => t.title === 'buy adapter')).toMatchObject({ priority: 'high', estimate_minutes: 90, tag_ids: JSON.stringify([errand, travel].sort()) });
    expect((await intents()).map(i => i.kind)).toEqual(['task.create', 'tag.create', 'task.content', 'task.tags', 'task.create', 'tag.create', 'task.content', 'task.priority', 'task.estimate', 'task.tags']);
    expect(toasts(actions)).toEqual(['Added “book flights” · new tag @travel', 'Added “buy adapter” · high priority · takes 1h 30m · @travel · new tag @errand']);
  });

  test('empty and over-long text is refused with a toast and queues nothing', async () => {
    const { actions, dispatch } = makeDispatch();
    expect(captureTask('   ', config, dispatch, { parse: () => parsed({}), interpret: async () => null }, NOW).accepted).toBe(false);
    expect(captureTask('x'.repeat(201), config, dispatch, { parse: () => parsed({}), interpret: async () => null }, NOW).accepted).toBe(false);
    expect(await intents()).toEqual([]);
    expect(toasts(actions)).toHaveLength(2);
  });

  test('a parser that throws leaves the typed task alone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dispatch } = makeDispatch();
    const handle = captureTask('call mom tomorrow', config, dispatch, { parse: () => { throw new Error('offline'); }, interpret: async () => null }, NOW);
    await handle.refined;
    expect(await intents()).toMatchObject([{ kind: 'task.create', title: 'call mom tomorrow' }]);
  });
});
