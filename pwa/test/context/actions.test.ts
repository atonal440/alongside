import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import type { BoundedString, DutyId, MinuteInstant, NonEmptyString, ProjectId, ReminderId, TagId, TaskId } from '@shared/parse';
import { installFetchStub } from '../helpers/fetchStub';
import {
  addStepAction,
  archiveProjectAction,
  createProjectAction,
  deleteProjectAction,
  detachStepAction,
  moveStepAction,
  updateProjectAction,
  registerSyncCallback,
  createTaskAction,
  createLinkAction,
  deleteLinkAction,
  completeTaskAction,
  updateTaskAction,
  deleteTaskAction,
  focusTaskAction,
  createReminderAction,
  dismissReminderAction,
  resumeReminderAction,
  updateReminderAction,
  updateRoutineAction,
  changeRoutineScheduleAction,
  setRoutineNextAction,
  startRoutineEarlyAction,
  skipOccurrenceAction,
  saveTagAction,
  createFilterAction,
  deleteFilterAction,
  updateFilterAction,
  deleteTagAction,
} from '../../src/context/actions';
import type { ReminderTrigger } from '@shared/reminders';
import type { Duty, Reminder } from '../../src/types';
import { sortedFilters } from '../../src/domain/filters';
import type { TagChange, TagTitle } from '../../src/domain/planning';
import type { Schedule } from '../../src/domain/routines';
import type { AppAction } from '../../src/context/reducer';
import type { ApiConfig } from '../../src/api/client';
import { subprojectsOf } from '../../src/domain/projects';
import { stepsOf } from '../../src/utils/steps';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import { closeDb } from '../../src/idb/db';
import { resetPullCache, pullWorkspace } from '../../src/sync/pull';
import { config as syncConfig, dutyImage, dutyRow, projectImage, reminderImage, snapshot, tagImage, taskImage } from '../helpers/syncFixtures';

const config: ApiConfig = syncConfig;
const tid = (id: string) => id as TaskId;

function makeDispatch() {
  const actions: AppAction[] = [];
  return { actions, dispatch: (a: AppAction) => { actions.push(a); } };
}
const lastData = (actions: AppAction[]) => [...actions].reverse().find((a): a is Extract<AppAction, { type: 'SET_DATA' }> => a.type === 'SET_DATA');

// Seed a canonical workspace through the real pull path, then forbid further network use: actions
// must never talk to the server themselves.
async function seed(entities: unknown[]) {
  const stub = installFetchStub();
  stub.respondWith({ method: 'GET', path: '/api/v2/sync/snapshot' }, { type: 'json', status: 200, body: snapshot({ epoch: 1, sequence: 1 }, entities) });
  await pullWorkspace(config, { fresh: true });
  stub.restore();
  return installFetchStub();
}

beforeEach(async () => { closeDb(); await resetIdb(); resetPullCache(); registerSyncCallback(() => {}); });
afterEach(() => { closeDb(); vi.restoreAllMocks(); });

describe('actions queue commands and show canonical + queue', () => {
  test('createTaskAction queues a create, shows it immediately and requests a sync, with no network call', async () => {
    const stub = installFetchStub();
    let syncs = 0;
    registerSyncCallback(() => { syncs++; });
    const { actions, dispatch } = makeDispatch();
    await createTaskAction('Buy milk' as NonEmptyString<200>, config, dispatch);
    stub.restore();
    const ops = await idbGetPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'command', base: null, intent: { kind: 'task.create', title: 'Buy milk', taskType: 'action' } });
    expect((ops[0] as { commandId: string }).commandId).toMatch(/^c_/);
    expect(lastData(actions)?.tasks.map(t => t.title)).toEqual(['Buy milk']);
    expect(syncs).toBe(1);
    expect(stub.calls).toHaveLength(0);
  });

  test('updateTaskAction queues only the patch and the view reflects it', async () => {
    const stub = await seed([taskImage('t_abc001', 1, { title: 'Old' })]);
    const { actions, dispatch } = makeDispatch();
    await updateTaskAction(tid('t_abc001'), { title: 'New' as NonEmptyString<200> }, config, dispatch);
    stub.restore();
    expect(await idbGetPendingOps()).toMatchObject([{ op: 'command', base: 1, intent: { kind: 'task.content', id: 't_abc001', title: 'New' } }]);
    expect(lastData(actions)?.tasks.find(t => t.id === 't_abc001')?.title).toBe('New');
    expect(stub.calls).toHaveLength(0);
  });

  test('a refused local mutation toasts and queues nothing', async () => {
    const stub = await seed([taskImage('t_abc001', 1, { status: 'done' })]);
    const { actions, dispatch } = makeDispatch();
    await focusTaskAction(tid('t_abc001'), config, dispatch);
    stub.restore();
    expect(actions.some(a => a.type === 'SET_TOAST')).toBe(true);
    expect(await idbGetPendingOps()).toHaveLength(0);
  });

  test('an unknown task changes nothing, and an edit to one says so', async () => {
    const stub = await seed([]);
    const { actions, dispatch } = makeDispatch();
    await updateTaskAction(tid('t_missing'), { title: 'x' as NonEmptyString<200> }, config, dispatch);
    expect(await completeTaskAction(tid('t_missing'), config, dispatch)).toBeNull();
    stub.restore();
    expect(actions).toEqual([{ type: 'SET_TOAST', message: 'That task no longer exists.' }]);
    expect(await idbGetPendingOps()).toHaveLength(0);
  });

  test('completeTaskAction queues the completion with successorId: null', async () => {
    const stub = await seed([taskImage('t_once01', 1), taskImage('t_rec001', 1, { due_date: '2026-10-03T12:00:00Z', due_all_day: true, recurrence: 'FREQ=DAILY' })]);
    const { actions, dispatch } = makeDispatch();
    expect(await completeTaskAction(tid('t_once01'), config, dispatch)).toBeNull();
    expect(await completeTaskAction(tid('t_rec001'), config, dispatch)).toBeNull();
    stub.restore();
    const ops = await idbGetPendingOps();
    expect(ops.map(o => o.intent.kind)).toEqual(['task.complete', 'task.complete']);
    expect(ops.map(o => o.intent.kind === 'task.complete' ? o.intent.successorId : 'x')).toEqual([null, null]);
    expect(lastData(actions)?.tasks.every(t => t.status === 'done')).toBe(true);
  });

  test('completing an already-done task toasts and queues nothing', async () => {
    const stub = await seed([taskImage('t_abc001', 1, { status: 'done' })]);
    const { actions, dispatch } = makeDispatch();
    await completeTaskAction(tid('t_abc001'), config, dispatch);
    stub.restore();
    expect(actions.some(a => a.type === 'SET_TOAST')).toBe(true);
    expect(await idbGetPendingOps()).toHaveLength(0);
  });

  test('deleteTaskAction queues a delete and removes the task and its links from view', async () => {
    const link = { entity: 'link', key: JSON.stringify(['t_aaaaa1', 't_bbbbb1', 'blocks']), revision: 1, deletedAt: null, row: { from_task_id: 't_aaaaa1', to_task_id: 't_bbbbb1', link_type: 'blocks' } };
    const stub = await seed([taskImage('t_aaaaa1', 1), taskImage('t_bbbbb1', 1), link]);
    const { actions, dispatch } = makeDispatch();
    await deleteTaskAction(tid('t_aaaaa1'), config, dispatch);
    stub.restore();
    const data = lastData(actions)!;
    expect(data.tasks.map(t => t.id)).toEqual(['t_bbbbb1']);
    expect(data.links).toEqual([]);
    expect(await idbGetPendingOps()).toMatchObject([{ op: 'command', base: 1, intent: { kind: 'task.delete', id: 't_aaaaa1' } }]);
  });

  test('link actions queue link ops and the view follows', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 1), taskImage('t_bbbbb1', 1)]);
    const { actions, dispatch } = makeDispatch();
    await createLinkAction(tid('t_aaaaa1'), tid('t_bbbbb1'), 'blocks', config, dispatch);
    expect(lastData(actions)?.links).toHaveLength(1);
    await deleteLinkAction(tid('t_aaaaa1'), tid('t_bbbbb1'), 'blocks', config, dispatch);
    stub.restore();
    expect(lastData(actions)?.links).toEqual([]);
    expect((await idbGetPendingOps()).map(o => o.op === 'command' ? [o.intent.kind, o.base] : o.op)).toEqual([['link.add', null], ['link.remove', 1]]);
  });

  test('commands on an offline-created task replay in queue order against its temp id', async () => {
    const stub = installFetchStub();
    const { actions, dispatch } = makeDispatch();
    await createTaskAction('Draft' as NonEmptyString<200>, config, dispatch);
    const id = lastData(actions)!.tasks[0]!.id;
    await updateTaskAction(id, { notes: 'details' as BoundedString<10000> }, config, dispatch);
    await completeTaskAction(id, config, dispatch);
    stub.restore();
    expect((await idbGetPendingOps()).map(o => o.op === 'command' ? [o.intent.kind, o.base] : o.op)).toEqual([['task.create', null], ['task.content', 1], ['task.complete', 2]]);
    expect(lastData(actions)?.tasks).toMatchObject([{ id, title: 'Draft', notes: 'details', status: 'done' }]);
    expect(stub.calls).toHaveLength(0);
  });

  test('a multi-field edit becomes one command per family, chained one revision apart', async () => {
    const stub = await seed([taskImage('t_abc001', 4, { title: 'Old' })]);
    const { dispatch } = makeDispatch();
    await updateTaskAction(tid('t_abc001'), { title: 'New' as NonEmptyString<200>, task_type: 'plan' }, config, dispatch);
    stub.restore();
    expect((await idbGetPendingOps()).map(o => o.op === 'command' ? [o.intent.kind, o.base] : o.op)).toEqual([['task.content', 4], ['task.type', 5]]);
  });

  test('two edits to one task chain their guards through the queue', async () => {
    const stub = await seed([taskImage('t_abc001', 4)]);
    const { dispatch } = makeDispatch();
    await updateTaskAction(tid('t_abc001'), { title: 'One' as NonEmptyString<200> }, config, dispatch);
    await updateTaskAction(tid('t_abc001'), { title: 'Two' as NonEmptyString<200> }, config, dispatch);
    stub.restore();
    expect((await idbGetPendingOps()).map(o => o.op === 'command' ? o.base : null)).toEqual([4, 5]);
  });

  test('saving an unchanged edit queues nothing and does not ask for a sync', async () => {
    const stub = await seed([taskImage('t_abc001', 4, { title: 'Same' })]);
    let syncs = 0;
    registerSyncCallback(() => { syncs++; });
    const { dispatch } = makeDispatch();
    await updateTaskAction(tid('t_abc001'), { title: 'Same' as NonEmptyString<200> }, config, dispatch);
    stub.restore();
    expect(await idbGetPendingOps()).toHaveLength(0);
    expect(syncs).toBe(0);
  });

  test('related links are queued in ascending order and removed by whichever order is stored', async () => {
    const stored = { entity: 'link', key: JSON.stringify(['t_zzzzz1', 't_aaaaa1', 'related']), revision: 2, deletedAt: null, row: { from_task_id: 't_zzzzz1', to_task_id: 't_aaaaa1', link_type: 'related' } };
    const stub = await seed([taskImage('t_aaaaa1', 1), taskImage('t_zzzzz1', 1), stored]);
    const { dispatch } = makeDispatch();
    await deleteLinkAction(tid('t_aaaaa1'), tid('t_zzzzz1'), 'related', config, dispatch);
    await createLinkAction(tid('t_zzzzz1'), tid('t_aaaaa1'), 'blocks', config, dispatch);
    await createLinkAction(tid('t_zzzzz1'), tid('t_aaaaa1'), 'related', config, dispatch);
    stub.restore();
    const intents = (await idbGetPendingOps()).map(o => o.op === 'command' ? o.intent : null);
    expect(intents).toMatchObject([
      { kind: 'link.remove', from: 't_zzzzz1', to: 't_aaaaa1', linkType: 'related' },
      { kind: 'link.add', from: 't_zzzzz1', to: 't_aaaaa1', linkType: 'blocks' },
      { kind: 'link.add', from: 't_aaaaa1', to: 't_zzzzz1', linkType: 'related' },
    ]);
  });
});

describe('mutations are serialized', () => {
  test('a refinement started right after a user edit sees that edit and leaves the edited field alone', async () => {
    const stub = await seed([]);
    const { dispatch } = makeDispatch();
    const id = await createTaskAction('call mom' as NonEmptyString<200>, config, dispatch);
    const { refineTaskAction } = await import('../../src/context/actions');
    // Both start at once; the refinement only fills notes when they are still empty.
    const edit = updateTaskAction(id, { notes: 'typed by the user' as BoundedString<10000> }, config, dispatch);
    const refine = refineTaskAction(id, config, dispatch, t => (t.notes ? null : { notes: 'from the model' as BoundedString<10000> }));
    await Promise.all([edit, refine]);
    stub.restore();
    const notes = (await idbGetPendingOps()).flatMap(o => (o as { intent?: { kind: string; notes?: string } }).intent ?? []).filter(i => i.kind === 'task.content').map(i => i.notes);
    expect(notes).toEqual(['typed by the user']);
  });

  test('a refinement started right after a delete queues nothing for the deleted task', async () => {
    const stub = await seed([]);
    const { dispatch } = makeDispatch();
    const id = await createTaskAction('call mom' as NonEmptyString<200>, config, dispatch);
    const { refineTaskAction } = await import('../../src/context/actions');
    const del = deleteTaskAction(id, config, dispatch);
    const refine = refineTaskAction(id, config, dispatch, () => ({ notes: 'from the model' as BoundedString<10000> }));
    await Promise.all([del, refine]);
    stub.restore();
    const kinds = (await idbGetPendingOps()).flatMap(o => (o as { intent?: { kind: string } }).intent?.kind ?? []);
    expect(kinds).toEqual(['task.create', 'task.delete']);
  });
});

describe('tags', () => {
  const change = (over: Partial<TagChange>) => ({ tags: { add: [], remove: [], create: [], ...over } });
  const title = (text: string) => text as TagTitle;
  const queued = async () => (await idbGetPendingOps()).map(op => op.intent);

  test('an edit makes its new tags first, reuses a name taken meanwhile, and skips a tag that is gone', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 1, { tag_ids: '["g_homee"]' }), tagImage('g_homee', 1, 'home'), tagImage('g_phone', 1, 'Phone')]);
    const { actions, dispatch } = makeDispatch();
    await updateTaskAction(tid('t_aaaaa1'), change({ add: ['g_gonee' as TagId], create: [title('errand'), title('phone')] }), config, dispatch);
    stub.restore();
    const [made, tagged, ...rest] = await queued();
    expect(rest).toEqual([]);
    expect(made).toMatchObject({ kind: 'tag.create', title: 'errand' });
    const errand = (made as { id: string }).id;
    expect(tagged).toMatchObject({ kind: 'task.tags', add: ['g_phone', errand].sort(), remove: [] });
    expect(lastData(actions)?.tasks[0]?.tag_ids).toBe(JSON.stringify(['g_homee', 'g_phone', errand].sort()));
  });

  test('an edit that would leave too many tags is refused and makes none', async () => {
    const full = Array.from({ length: 20 }, (_, i) => `g_${String(i).padStart(5, '0')}`);
    const stub = await seed([taskImage('t_aaaaa1', 1, { tag_ids: JSON.stringify(full) })]);
    const { actions, dispatch } = makeDispatch();
    expect(await updateTaskAction(tid('t_aaaaa1'), change({ create: [title('errand')] }), config, dispatch)).toBe(false);
    stub.restore();
    expect(await queued()).toEqual([]);
    expect(actions).toContainEqual({ type: 'SET_TOAST', message: 'At most 20 tags.' });
  });

  test('a routine keeps its tags through a new schedule started right after an edit', async () => {
    const stub = await seed([dutyImage('d_water1', 1, { tag_ids: '["g_homee"]', priority: 'low' }), tagImage('g_homee', 1, 'home')]);
    const { dispatch } = makeDispatch();
    const opened = dutyRow('d_water1') as unknown as Duty;
    const template = { title: 'Water' as NonEmptyString<200>, notes: null, taskType: 'action' as const, catchUp: 'next' as const };
    await updateRoutineAction(opened.id, { ...template, estimateMinutes: 20, ...change({ create: [title('garden')] }) }, config, dispatch);
    await changeRoutineScheduleAction(opened, { rrule: 'FREQ=WEEKLY', dtstart: '2026-12-25T12:00:00Z', timezone: null } as Schedule, config, dispatch);
    stub.restore();
    const [made, edit, , restart] = await queued();
    const tagIds = ['g_homee', (made as { id: string }).id].sort();
    expect(edit).toMatchObject({ kind: 'duty.content', title: 'Water', estimateMinutes: 20, tagIds });
    expect(restart).toMatchObject({ kind: 'duty.create', title: 'Water', priority: 'low', estimateMinutes: 20, tagIds });
  });

  test('renaming to a name in use is refused; deleting takes the tag off what carries it', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 3, { tag_ids: '["g_homee"]' }), tagImage('g_homee', 1, 'home'), tagImage('g_phone', 1, 'phone')]);
    const { actions, dispatch } = makeDispatch();
    const id = 'g_homee' as TagId;
    expect(await saveTagAction(id, title('Phone'), config, dispatch)).toBe(false);
    expect(await queued()).toEqual([]);
    expect(await saveTagAction(id, title('Home'), config, dispatch)).toBe(true);
    await Promise.all([deleteTagAction(id, config, dispatch), deleteTagAction(id, config, dispatch)]);
    stub.restore();
    expect(await queued()).toHaveLength(2);
    expect((await queued())[1]).toMatchObject({ kind: 'tag.delete', affected: [{ entity: 'task', id: 't_aaaaa1', expectedRevision: 3 }] });
    expect(lastData(actions)).toMatchObject({ tasks: [{ tag_ids: '[]' }], tags: [{ title: 'phone' }] });
  });
});

describe('reminder actions', () => {
  const later = { kind: 'at', at: '2026-12-25T09:00:00Z' } as ReminderTrigger;

  test('a new time on a paused reminder also resumes it, each command guarded by the one before', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 1), reminderImage('r_first1', 4, { status: 'paused', title: 'Call Bob' })]);
    const { actions, dispatch } = makeDispatch();
    const reminder = { id: 'r_first1', status: 'paused' } as Reminder;
    await updateReminderAction(reminder, { trigger: later }, config, dispatch);
    stub.restore();
    expect((await idbGetPendingOps()).map(op => [op.intent.kind, op.base])).toEqual([['reminder.trigger', 4], ['reminder.status', 5]]);
    expect(lastData(actions)?.reminders[0]).toMatchObject({ status: 'active', title: 'Call Bob' });
  });

  test('two quick writes to a reminder are guarded in turn', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 1)]);
    const { dispatch } = makeDispatch();
    const id = await createReminderAction(tid('t_aaaaa1'), { trigger: later, title: null }, config, dispatch);
    const reminder = { id, status: 'active' } as Reminder;
    await Promise.all(['One', 'Two'].map(title => updateReminderAction(reminder, { title: title as NonEmptyString<200> }, config, dispatch)));
    stub.restore();
    expect((await idbGetPendingOps()).map(op => op.base)).toEqual([null, 1, 2]);
  });

  test('a second tap on a state change queues nothing', async () => {
    const stub = await seed([taskImage('t_aaaaa1', 1), reminderImage('r_first1', 1)]);
    const { dispatch } = makeDispatch();
    const id = 'r_first1' as ReminderId;
    await Promise.all([dismissReminderAction(id, config, dispatch), dismissReminderAction(id, config, dispatch)]);
    await resumeReminderAction(id, config, dispatch);
    stub.restore();
    expect((await idbGetPendingOps()).map(op => op.intent.kind)).toEqual(['reminder.acknowledge']);
  });
});

describe('steps', () => {
  const steps = [
    taskImage('t_parent', 1), taskImage('t_one001', 1, { parent_id: 't_parent', position: 1 }),
    taskImage('t_two001', 1, { parent_id: 't_parent', position: 2 }), taskImage('t_tre001', 1, { parent_id: 't_parent', position: 3 }),
  ];
  const order = (actions: AppAction[]) => stepsOf({ id: tid('t_parent') }, lastData(actions)?.tasks ?? []).map(t => t.title);

  test('a new step goes last, whether or not the others have positions', async () => {
    await seed(steps);
    const { actions, dispatch } = makeDispatch();
    await addStepAction(tid('t_parent'), 'Four' as NonEmptyString<200>, config, dispatch);
    await addStepAction(tid('t_parent'), 'Five' as NonEmptyString<200>, config, dispatch);
    expect(order(actions).slice(0, 3)).toEqual(['t_one001', 't_two001', 't_tre001']);
    expect(order(actions).slice(3).sort()).toEqual(['Five', 'Four']);
    expect(await idbGetPendingOps()).toMatchObject([{ intent: { kind: 'task.create', parentId: 't_parent' } }, { intent: { kind: 'task.create', parentId: 't_parent' } }]);
  });

  test('a step moves one place at a time, stops at the end, and can leave', async () => {
    await seed(steps);
    const { actions, dispatch } = makeDispatch();
    await moveStepAction(tid('t_tre001'), -1, config, dispatch);
    expect(order(actions)).toEqual(['t_one001', 't_tre001', 't_two001']);
    await moveStepAction(tid('t_two001'), 1, config, dispatch);
    expect(await idbGetPendingOps()).toHaveLength(1);
    await detachStepAction(tid('t_tre001'), config, dispatch);
    expect(order(actions)).toEqual(['t_one001', 't_two001']);
  });
});

describe('projects', () => {
  const pid = (id: string) => id as ProjectId;
  const titled = (title: string) => title as NonEmptyString<200>;
  const top = (actions: AppAction[]) => subprojectsOf(lastData(actions)?.projects ?? [], null).map(p => p.id);

  test('are created last, and placed before another, numbering those that had no position', async () => {
    await seed([projectImage('p_aaaaa', 1), projectImage('p_bbbbb', 1), projectImage('p_ccccc', 1)]);
    const { actions, dispatch } = makeDispatch();
    const id = await createProjectAction(titled('New'), null, config, dispatch);
    expect(top(actions)).toEqual(['p_aaaaa', 'p_bbbbb', 'p_ccccc', id]);
    await updateProjectAction(pid('p_ccccc'), { title: titled('Sea'), place: { parentId: null, beforeId: pid('p_bbbbb') } }, config, dispatch);
    expect(top(actions)).toEqual(['p_aaaaa', 'p_ccccc', 'p_bbbbb', id]);
    expect(lastData(actions)?.projects.find(p => p.id === 'p_ccccc')?.title).toBe('Sea');
  });

  test('go under another project first, whatever becomes of numbering the ones there', async () => {
    await seed([projectImage('p_aaaaa', 1), projectImage('p_bbbbb', 1, { parent_id: 'p_aaaaa' }), projectImage('p_ccccc', 1)]);
    const { actions, dispatch } = makeDispatch();
    await updateProjectAction(pid('p_ccccc'), { place: { parentId: pid('p_aaaaa'), beforeId: null } }, config, dispatch);
    expect((await idbGetPendingOps()).map(op => op.intent)).toMatchObject([
      { id: 'p_ccccc', parentId: 'p_aaaaa', position: null }, { id: 'p_bbbbb', position: 1 }, { id: 'p_ccccc', position: 2, after: 'p_bbbbb' },
    ]);
    expect(subprojectsOf(lastData(actions)?.projects ?? [], 'p_aaaaa').map(p => p.id)).toEqual(['p_bbbbb', 'p_ccccc']);
  });

  test('archive once, and refuse deletion while they have subprojects', async () => {
    await seed([projectImage('p_aaaaa', 1), projectImage('p_bbbbb', 1, { parent_id: 'p_aaaaa' }), taskImage('t_task01', 1, { project_id: 'p_bbbbb' })]);
    const { actions, dispatch } = makeDispatch();
    expect(await deleteProjectAction(pid('p_aaaaa'), config, dispatch)).toBe(false);
    expect(await idbGetPendingOps()).toHaveLength(0);
    await Promise.all([archiveProjectAction(pid('p_aaaaa'), config, dispatch), archiveProjectAction(pid('p_aaaaa'), config, dispatch)]);
    expect(await idbGetPendingOps()).toHaveLength(1);
    expect(await deleteProjectAction(pid('p_bbbbb'), config, dispatch)).toBe(true);
    expect(lastData(actions)?.tasks[0]?.project_id).toBeNull();
  });
});

describe('saved filters', () => {
  const name = (title: string) => title as NonEmptyString<200>;
  const titles = (actions: AppAction[]) => sortedFilters(lastData(actions)!.filters).map(filter => filter.title);

  test('new ones go last, and one can be put before another', async () => {
    const stub = await seed([]);
    const { actions, dispatch } = makeDispatch();
    const first = await createFilterAction(name('First'), { version: 1 }, config, dispatch);
    await createFilterAction(name('Second'), { version: 1, text: 'a' }, config, dispatch);
    const third = await createFilterAction(name('Third'), { version: 1 }, config, dispatch);
    expect(titles(actions)).toEqual(['First', 'Second', 'Third']);
    await updateFilterAction(third, { title: name('3rd'), beforeId: first }, config, dispatch);
    expect(titles(actions)).toEqual(['3rd', 'First', 'Second']);
    await updateFilterAction(third, { beforeId: null }, config, dispatch);
    expect(titles(actions)).toEqual(['First', 'Second', '3rd']);
    stub.restore();
  });

  test('changing what one asks leaves its name, and changing a deleted one says so', async () => {
    const stub = await seed([]);
    const { actions, dispatch } = makeDispatch();
    const id = await createFilterAction(name('Calls'), { version: 1 }, config, dispatch);
    await updateFilterAction(id, { query: { version: 1, text: 'call' } }, config, dispatch);
    expect(lastData(actions)!.filters).toMatchObject([{ title: 'Calls', query_json: '{"version":1,"text":"call"}' }]);
    await deleteFilterAction(id, config, dispatch);
    expect(titles(actions)).toEqual([]);
    const queued = (await idbGetPendingOps()).length;
    await updateFilterAction(id, { title: name('X') }, config, dispatch);
    expect(actions.at(-1)).toEqual({ type: 'SET_TOAST', message: 'That filter was deleted on another device.' });
    expect(await idbGetPendingOps()).toHaveLength(queued);
    stub.restore();
  });
});

describe('skipping a routine', () => {
  const did = 'd_water1' as DutyId;
  const at = (value: string) => value as MinuteInstant;
  const daily = { rrule: 'FREQ=DAILY', next_occurrence_at: '2090-01-02T12:00:00Z', dtstart: '2090-01-02T12:00:00Z' };

  test('moves the next one once, does nothing if it has moved on or has a task, and makes one early with the date after it', async () => {
    await seed([dutyImage('d_water1', 1, daily), taskImage('t_task01', 1, { duty_id: 'd_water1', occurrence_at: '2090-01-05T12:00:00Z' })]);
    const { actions, dispatch } = makeDispatch();
    expect(await Promise.all(([['02', '06'], ['02', '03'], ['06', '05'], ['06', '04']] as const).map(([from, to]) => setRoutineNextAction(did, at(`2090-01-${from}T12:00:00Z`), at(`2090-01-${to}T12:00:00Z`), config, dispatch)))).toEqual([true, false, false, false]);
    expect(await startRoutineEarlyAction(did, at('2090-01-02T12:00:00Z'), config, dispatch)).toBe(false);
    expect(await startRoutineEarlyAction(did, at('2090-01-06T12:00:00Z'), config, dispatch)).toBe(true);
    expect((await idbGetPendingOps()).map(op => op.intent)).toMatchObject([
      { kind: 'duty.next', notBefore: '2090-01-06T12:00:00Z', next: '2090-01-06T12:00:00Z' },
      { kind: 'duty.start', occurrenceAt: '2090-01-06T12:00:00Z', next: '2090-01-07T12:00:00Z', ends: false },
    ]);
    expect(lastData(actions)?.tasks.find(t => t.id !== 't_task01')).toMatchObject({ due_date: '2090-01-06T12:00:00Z', due_all_day: true, duty_id: 'd_water1' });
  });
  test('making the last one early ends the routine here too', async () => {
    await seed([dutyImage('d_water1', 1, { ...daily, rrule: 'FREQ=DAILY;COUNT=1' })]);
    const { actions, dispatch } = makeDispatch();
    expect(await startRoutineEarlyAction(did, at('2090-01-02T12:00:00Z'), config, dispatch)).toBe(true);
    expect(lastData(actions)?.duties).toMatchObject([{ status: 'ended', next_occurrence_at: null }]);
  });

  const tree = () => [
    dutyImage('d_water1', 1, daily), taskImage('t_root01', 1, { duty_id: 'd_water1', occurrence_at: '2090-01-01T12:00:00Z' }),
    taskImage('t_doneaa', 1, { parent_id: 't_root01', status: 'done' }), taskImage('t_openaa', 1, { parent_id: 't_root01' }), taskImage('t_openbb', 1, { parent_id: 't_openaa' }),
    taskImage('t_mixeda', 1, { parent_id: 't_root01' }), taskImage('t_mixedb', 1, { parent_id: 't_mixeda', status: 'done' }),
  ];
  test('drops an open one with all its steps', async () => {
    await seed(tree());
    const { actions, dispatch } = makeDispatch();
    expect(await skipOccurrenceAction(tid('t_root01'), 'drop', config, dispatch)).toBe(true);
    expect(lastData(actions)?.tasks).toEqual([]);
    expect(await skipOccurrenceAction(tid('t_root01'), 'drop', config, dispatch)).toBe(false);
  });
  test('finishes one as it is, keeping what was done', async () => {
    await seed(tree());
    const { actions, dispatch } = makeDispatch();
    await skipOccurrenceAction(tid('t_root01'), 'finish', config, dispatch);
    expect(lastData(actions)?.tasks.map(t => [t.id, t.status]).sort()).toEqual([['t_doneaa', 'done'], ['t_mixeda', 'done'], ['t_mixedb', 'done'], ['t_root01', 'done']]);
  });
});
