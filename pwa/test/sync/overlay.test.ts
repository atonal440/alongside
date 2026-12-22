import { describe, expect, it } from 'vitest';
import { canonicalFromSnapshot } from '../../src/sync/canonical';
import { overlayPendingOps } from '../../src/sync/overlay';
import type { CommandId, IsoDateTime } from '@shared/parse';
import type { PendingOp } from '../../src/api/pendingOps';
import { dutyImage, planningImage, projectImage, reminderImage, snapshot, taskImage } from '../helpers/syncFixtures';

const at = '2026-10-02T09:00:00.000Z' as IsoDateTime;
const cmd = (intent: Record<string, unknown>): PendingOp => ({ op: 'command', commandId: 'c_x00001' as CommandId, base: 1, created_at: at, attempts: 0, intent: intent as PendingOp['intent'] });
const base = () => canonicalFromSnapshot(snapshot({ epoch: 1, sequence: 5 }, [
  taskImage('t_aaaaa1', 1), taskImage('t_bbbbb1', 1), projectImage('p_first1', 1),
  { entity: 'link', key: JSON.stringify(['t_aaaaa1', 't_bbbbb1', 'blocks']), revision: 1, deletedAt: null, row: { from_task_id: 't_aaaaa1', to_task_id: 't_bbbbb1', link_type: 'blocks' } },
]));

describe('overlayPendingOps', () => {
  it('returns canonical state untouched for an empty queue', () => {
    const view = overlayPendingOps(base(), []);
    expect(view.tasks.map(t => t.id).sort()).toEqual(['t_aaaaa1', 't_bbbbb1']);
    expect(view.projects).toHaveLength(1);
    expect(view.links).toHaveLength(1);
    expect(view.outcomes).toEqual([]);
  });

  it('keeps a parent open and present while it has subtasks', () => {
    const tree = canonicalFromSnapshot(snapshot({ epoch: 1, sequence: 5 }, [taskImage('t_parent', 1), taskImage('t_child1', 1, { parent_id: 't_parent' })]));
    const view = overlayPendingOps(tree, [
      cmd({ kind: 'task.complete', id: 't_parent', successorId: null }),
      cmd({ kind: 'task.delete', id: 't_parent' }),
      cmd({ kind: 'task.complete', id: 't_child1', successorId: null }),
      cmd({ kind: 'task.complete', id: 't_parent', successorId: null }),
    ]);
    expect(view.outcomes.map(o => o.kind)).toEqual(['skipped', 'skipped', 'applied', 'applied']);
    expect(view.tasks.find(t => t.id === 't_parent')?.status).toBe('done');
  });

  it('replays create, edit, schedule, defer and completion intents in order without mutating base', () => {
    const b = base();
    const view = overlayPendingOps(b, [
      cmd({ kind: 'task.create', id: 't_new0001', title: 'New', notes: null, kickoffNote: 'k', taskType: 'plan' }),
      cmd({ kind: 'task.content', id: 't_new0001', notes: 'details' }),
      cmd({ kind: 'task.focus', id: 't_aaaaa1', focusedUntil: '2026-10-03T12:00:00Z' }),
      cmd({ kind: 'task.complete', id: 't_bbbbb1', successorId: null }),
    ]);
    expect(view.outcomes.every(o => o.kind === 'applied')).toBe(true);
    expect(view.tasks.find(t => t.id === 't_new0001')).toMatchObject({ title: 'New', notes: 'details', kickoff_note: 'k', task_type: 'plan' });
    expect(view.tasks.find(t => t.id === 't_aaaaa1')?.focused_until).toBe('2026-10-03T12:00:00Z');
    expect(view.tasks.find(t => t.id === 't_bbbbb1')?.status).toBe('done');
    expect(b.entities.get('task:t_aaaaa1')?.row).toMatchObject({ focused_until: null });
  });

  it('deletes cascade to links; link intents respect existing state and endpoints', () => {
    const link = { from: 't_aaaaa1', to: 't_bbbbb1', linkType: 'blocks' as const };
    const dup = overlayPendingOps(base(), [cmd({ kind: 'link.add', ...link }), cmd({ kind: 'link.remove', ...link }), cmd({ kind: 'link.remove', ...link })]);
    expect(dup.outcomes.map(o => (o.kind === 'skipped' ? o.reason : 'applied'))).toEqual(['link_exists', 'applied', 'link_missing']);
    const del = overlayPendingOps(base(), [cmd({ kind: 'task.delete', id: 't_bbbbb1' }), cmd({ kind: 'link.add', ...link, linkType: 'related' })]);
    expect(del.links).toEqual([]);
    expect(del.outcomes[1]).toMatchObject({ kind: 'skipped', reason: 'endpoint_missing' });
  });

  it('skips intents for missing tasks and duplicate creates without blocking later ones', () => {
    const view = overlayPendingOps(base(), [
      cmd({ kind: 'task.reopen', id: 't_gone001' }),
      cmd({ kind: 'task.create', id: 't_aaaaa1', title: 'dup', notes: null, kickoffNote: null, taskType: 'action' }),
      cmd({ kind: 'task.type', id: 't_aaaaa1', taskType: 'plan' }),
    ]);
    expect(view.outcomes.map(o => (o.kind === 'skipped' ? o.reason : 'applied'))).toEqual(['task_missing', 'task_exists', 'applied']);
  });
});

describe('overlayPendingOps for routines', () => {
  const withDuty = () => canonicalFromSnapshot(snapshot({ epoch: 1, sequence: 5 }, [dutyImage('d_water1', 2)]));
  it('lists routines and replays create, edit, pause and end', () => {
    const view = overlayPendingOps(withDuty(), [
      cmd({ kind: 'duty.create', id: 'd_new001', title: 'Stretch', notes: null, kickoffNote: null, taskType: 'action', projectId: null, catchUp: 'next',
        rrule: 'FREQ=WEEKLY;BYDAY=MO', dtstart: '2026-12-08T12:00:00Z', timezone: null }),
      cmd({ kind: 'duty.content', id: 'd_water1', title: 'Water plants', notes: 'n', taskType: 'plan', catchUp: 'all' }),
      cmd({ kind: 'duty.status', id: 'd_water1', status: 'paused' }),
      cmd({ kind: 'duty.status', id: 'd_water1', status: 'ended' }),
    ]);
    expect(view.outcomes.every(o => o.kind === 'applied')).toBe(true);
    expect(view.duties.find(d => d.id === 'd_new001')).toMatchObject({ status: 'active', next_occurrence_at: '2026-12-14T12:00:00Z' });
    expect(view.duties.find(d => d.id === 'd_water1')).toMatchObject({ title: 'Water plants', task_type: 'plan', catch_up: 'all', status: 'ended', next_occurrence_at: null });
  });

  it('skips status changes the worker refuses, but not a template edit to an ended routine', () => {
    const view = overlayPendingOps(withDuty(), [
      cmd({ kind: 'duty.status', id: 'd_gone01', status: 'paused' }),
      cmd({ kind: 'duty.status', id: 'd_water1', status: 'active' }),
      cmd({ kind: 'duty.status', id: 'd_water1', status: 'ended' }),
      cmd({ kind: 'duty.status', id: 'd_water1', status: 'active' }),
      cmd({ kind: 'duty.content', id: 'd_water1', title: 'x', notes: null, taskType: 'action', catchUp: 'next' }),
    ]);
    expect(view.outcomes.map(o => (o.kind === 'skipped' ? o.reason : o.kind))).toEqual(['duty_missing', 'invalid', 'applied', 'invalid', 'applied']);
  });
});

describe('overlayPendingOps for reminders', () => {
  const at9 = { kind: 'at', at: '2026-12-24T09:00:00Z' };
  const withReminder = (extra: Record<string, unknown> = {}) => canonicalFromSnapshot(snapshot({ epoch: 1, sequence: 5 }, [taskImage('t_aaaaa1', 1), reminderImage('r_first1', 1, extra)]));

  it('replays create, move, reword, dismiss and remove', () => {
    const view = overlayPendingOps(withReminder({ snoozed_until: '2026-12-24T09:10:00Z', snoozed_fire_at: '2026-12-24T09:00:00Z' }), [
      cmd({ kind: 'reminder.create', id: 'r_new001', taskId: 't_aaaaa1', title: 'Call', trigger: at9 }),
      cmd({ kind: 'reminder.trigger', id: 'r_first1', trigger: { kind: 'at', at: '2026-12-25T09:00:00Z' } }),
      cmd({ kind: 'reminder.title', id: 'r_first1', title: 'Ring' }),
      cmd({ kind: 'reminder.acknowledge', id: 'r_first1' }),
      cmd({ kind: 'reminder.trigger', id: 'r_first1', trigger: at9 }),
      cmd({ kind: 'reminder.status', id: 'r_new001', status: 'cancelled' }),
    ]);
    expect(view.outcomes.every(o => o.kind === 'applied')).toBe(true);
    // Moving a dismissed reminder re-arms it, as the worker does.
    expect(view.reminders.find(r => r.id === 'r_first1')).toMatchObject({ title: 'Ring', status: 'active', snoozed_until: null, trigger_json: '{"kind":"at","at":"2026-12-24T09:00:00Z"}' });
    expect(view.reminders.find(r => r.id === 'r_new001')).toMatchObject({ title: 'Call', status: 'cancelled', task_id: 't_aaaaa1' });
  });

  it('skips what the worker would refuse', () => {
    const view = overlayPendingOps(withReminder({ status: 'cancelled' }), [
      cmd({ kind: 'reminder.create', id: 'r_first1', taskId: 't_aaaaa1', title: null, trigger: at9 }),
      cmd({ kind: 'reminder.create', id: 'r_new001', taskId: 't_gone01', title: null, trigger: at9 }),
      cmd({ kind: 'reminder.trigger', id: 'r_first1', trigger: at9 }),
      cmd({ kind: 'reminder.acknowledge', id: 'r_gone01' }),
    ]);
    expect(view.outcomes.map(o => (o.kind === 'skipped' ? o.reason : o.kind))).toEqual(['reminder_exists', 'task_missing', 'invalid', 'reminder_missing']);
  });

  it('reads the workspace time zone, and sets it only when there is none', () => {
    const zone = cmd({ kind: 'planning.zone', timezone: 'Europe/Oslo' });
    expect(overlayPendingOps(base(), []).planningZone).toBeNull();
    expect(overlayPendingOps(base(), [zone]).planningZone).toBe('Europe/Oslo');
    const set = canonicalFromSnapshot(snapshot({ epoch: 1, sequence: 5 }, [planningImage('America/New_York')]));
    expect(overlayPendingOps(set, [zone])).toMatchObject({ planningZone: 'America/New_York', outcomes: [{ kind: 'skipped' }] });
  });
});
