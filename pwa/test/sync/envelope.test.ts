import { describe, expect, it } from 'vitest';
import { buildEnvelope, type BuildContext, type CommandOp } from '../../src/sync/envelope';
import { parseTaskRow } from '@shared/wire/rows';
import { reminderRow, taskRow } from '../helpers/syncFixtures';
import type { CommandId, IsoDateTime } from '@shared/parse';
import { intentsFromPatch, type Intent } from '../../src/sync/intent';
import { dueMove } from '../../src/domain/board';

const parsedRow = (extra: Record<string, unknown> = {}) => { const r = parseTaskRow(taskRow('t_abc001', { title: 'Server title', notes: 'server notes', session_log: 'log', ...extra })); if (!r.ok) throw new Error('fixture'); return r.value; };
const op = (intent: Intent, base: number | null = 3): CommandOp => ({ op: 'command', commandId: 'c_cmd0001' as CommandId, intent, base, created_at: '2026-10-01T00:00:00.000Z' as IsoDateTime, attempts: 0 });
const ctx = (over: Partial<BuildContext> = {}): BuildContext => ({ row: parsedRow(), structuralRevision: 12, projectRevision: 5, ...over });
const build = (intent: Record<string, unknown>, base: number | null = 3, c: BuildContext = ctx()) => buildEnvelope(op(intent as Intent, base), c);
const command = (intent: Record<string, unknown>, base: number | null = 3, c: BuildContext = ctx()) => { const r = build(intent, base, c); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value.commands[0]!; };

describe('buildEnvelope', () => {
  it('creates with a null revision guard, the current aggregate revision and the client ID', () => {
    expect(command({ kind: 'task.create', id: 't_new001', title: 'Hi', notes: null, kickoffNote: null, taskType: 'action' }, null, ctx({ row: null })))
      .toMatchObject({ kind: 'task.create', id: 't_new001', expectedRevision: null, expectedStructuralRevision: 12, values: { title: 'Hi', project: null } });
  });

  it('guards edits with the revision they were made against, not the current one', () => {
    expect(command({ kind: 'task.focus', id: 't_abc001', focusedUntil: '2026-10-05T12:00:00Z' }, 3, ctx())).toMatchObject({ kind: 'task.focus.set', expectedRevision: 3 });
  });

  it('a content edit fills the unchanged fields from the current row', () => {
    expect(command({ kind: 'task.content', id: 't_abc001', title: 'Mine' })).toMatchObject({ kind: 'task.content.set', values: { title: 'Mine', notes: 'server notes', kickoffNote: null, sessionLog: 'log' } });
    expect(command({ kind: 'task.content', id: 't_abc001', notes: null })).toMatchObject({ values: { title: 'Server title', notes: null } });
  });

  it('schedule edits merge with the current schedule', () => {
    const c = ctx({ row: parsedRow({ due_date: '2026-10-05T12:00:00Z', due_all_day: true, recurrence: null }) });
    expect(command({ kind: 'task.schedule', id: 't_abc001', dueAllDay: false }, 3, c)).toEqual(expect.objectContaining({ kind: 'task.due.set', values: { dueDate: '2026-10-05T12:00:00Z', dueAllDay: false } }));
    expect(command({ kind: 'task.schedule', id: 't_abc001', dueDate: null, dueAllDay: null }, 3, c)).toMatchObject({ kind: 'task.due.set', values: { dueDate: null, dueAllDay: null } });
  });

  it('changing one hard date sends the other as the server has it, and refuses when that one is unreadable', () => {
    const start = '{"kind":"date","date":"2026-10-01","timezone":"UTC"}';
    const c = ctx({ row: parsedRow({ available_from: start }) });
    expect(command({ kind: 'task.dates', id: 't_abc001', deadline: '{"kind":"date","date":"2026-10-05","timezone":"UTC"}' }, 3, c))
      .toMatchObject({ kind: 'task.dates.set', values: { availableFrom: { kind: 'date', date: '2026-10-01', timezone: 'UTC' }, deadline: { kind: 'date', date: '2026-10-05', timezone: 'UTC' } } });
    expect(command({ kind: 'task.dates', id: 't_abc001', availableFrom: null }, 3, c)).toMatchObject({ values: { availableFrom: null, deadline: null } });
    const broken = build({ kind: 'task.dates', id: 't_abc001', deadline: null }, 3, ctx({ row: { ...parsedRow({}), available_from: 'soon' as never } }));
    expect(broken.ok).toBe(false);
  });

  it('refuses a queued schedule edit that still carries a retired recurrence instead of sending a different edit', () => {
    const result = build({ kind: 'task.schedule', id: 't_abc001', recurrence: 'FREQ=WEEKLY' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error[0]).toMatchObject({ code: 'recurrence_retired' });
  });

  it('maps type, project (with the project revision), defer, reopen, delete and complete', () => {
    expect(command({ kind: 'task.type', id: 't_abc001', taskType: 'plan' })).toMatchObject({ kind: 'task.type.set', taskType: 'plan' });
    expect(command({ kind: 'task.project', id: 't_abc001', projectId: 'p_proj01' })).toMatchObject({ kind: 'task.project.set', expectedStructuralRevision: 12, project: { id: 'p_proj01', expectedRevision: 5 } });
    expect(command({ kind: 'task.project', id: 't_abc001', projectId: null })).toMatchObject({ project: null });
    expect(command({ kind: 'task.defer', id: 't_abc001', defer: { kind: 'someday' } })).toMatchObject({ kind: 'task.defer.set', defer: { kind: 'someday' } });
    expect(command({ kind: 'task.reopen', id: 't_abc001' })).toMatchObject({ kind: 'task.reopen' });
    expect(command({ kind: 'task.delete', id: 't_abc001' })).toMatchObject({ kind: 'task.delete', expectedStructuralRevision: 12 });
  });

  it('completion always carries successor: null', () => {
    expect(command({ kind: 'task.complete', id: 't_abc001', successorId: 't_next01' })).toMatchObject({ kind: 'task.complete', successor: null });
    const legacy = ctx({ row: parsedRow({ due_date: '2026-10-05T12:00:00Z', due_all_day: true, recurrence: 'FREQ=DAILY' }) });
    expect(command({ kind: 'task.complete', id: 't_abc001', successorId: 't_next01' }, 3, legacy)).toMatchObject({ kind: 'task.complete', successor: null });
  });

  it('links use the aggregate guard, and related links are written in ascending order', () => {
    expect(command({ kind: 'link.add', from: 't_zzz001', to: 't_aaa001', linkType: 'related' }, 0)).toMatchObject({ kind: 'link.add', from: 't_aaa001', to: 't_zzz001', expectedRevision: 0, expectedStructuralRevision: 12 });
    expect(command({ kind: 'link.remove', from: 't_aaa001', to: 't_bbb001', linkType: 'blocks' }, 2)).toMatchObject({ kind: 'link.remove', expectedRevision: 2 });
  });

  it('refuses commands it cannot guard or aim', () => {
    expect(build({ kind: 'task.focus', id: 't_abc001', focusedUntil: null }, null)).toMatchObject({ ok: false, error: [{ code: 'missing_base' }] });
    expect(build({ kind: 'task.focus', id: 't_abc001', focusedUntil: null }, 3, ctx({ row: null }))).toMatchObject({ ok: false, error: [{ code: 'task_missing' }] });
    expect(build({ kind: 'task.content', id: 't_abc001', title: '' }).ok).toBe(false);
  });

  it('uses the op command ID and a single standalone command', () => {
    const r = build({ kind: 'task.reopen', id: 't_abc001' });
    if (!r.ok) throw new Error('x');
    expect(r.value.commandId).toBe('c_cmd0001');
    expect(r.value.commands).toHaveLength(1);
    expect(r.value.expectedStructuralRevision).toBeUndefined();
  });
});

describe('a due date moved by drag', () => {
  it('builds a valid command, whether set or cleared', () => {
    const row = parsedRow({ due_date: '2026-10-05T12:00:00Z', due_all_day: true });
    for (const [day, values] of [['2026-10-09', { dueDate: expect.stringContaining('2026-10-09'), dueAllDay: true }], [null, { dueDate: null, dueAllDay: null }]] as const) {
      const intents = intentsFromPatch(row, dueMove(row, day)!);
      expect(intents).toHaveLength(1);
      expect(command(intents[0]! as never, 3, ctx({ row }))).toMatchObject({ kind: 'task.due.set', values });
    }
  });
});

describe('buildEnvelope for routines', () => {
  const dutyRowParsed = { id: 'd_abc001', title: 'Water plants', notes: 'n', kickoff_note: 'start here', task_type: 'action', project_id: 'p_proj01',
    rrule: 'FREQ=DAILY', dtstart: '2026-10-01T12:00:00Z', timezone: null, status: 'active', catch_up: 'next', last_spawned_at: null,
    next_occurrence_at: '2026-10-02T12:00:00Z', created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z' };
  const dctx = (over: Partial<BuildContext> = {}): BuildContext => ({ row: null, duty: dutyRowParsed as never, structuralRevision: 12, projectRevision: 5, ...over });

  it('creates a routine with its schedule, project revision and the aggregate guard', () => {
    expect(command({ kind: 'duty.create', id: 'd_new001', title: 'Stretch', notes: null, kickoffNote: null, taskType: 'action', projectId: 'p_proj01', catchUp: 'next',
      rrule: 'FREQ=DAILY', dtstart: '2026-12-08T17:30:00Z', timezone: 'America/Los_Angeles' }, null, dctx({ duty: null })))
      .toMatchObject({ kind: 'duty.create', id: 'd_new001', expectedRevision: null, expectedStructuralRevision: 12,
        values: { title: 'Stretch', project: { id: 'p_proj01', expectedRevision: 5 }, catchUp: 'next', schedule: { rrule: 'FREQ=DAILY', dtstart: '2026-12-08T17:30:00Z', timezone: 'America/Los_Angeles' } } });
  });

  it('a template edit keeps the server kickoff note and project', () => {
    expect(command({ kind: 'duty.content', id: 'd_abc001', title: 'Water the plants', notes: null, taskType: 'plan', catchUp: 'all' }, 4, dctx()))
      .toMatchObject({ kind: 'duty.content.set', expectedRevision: 4, values: { title: 'Water the plants', notes: null, kickoffNote: 'start here', taskType: 'plan',
        project: { id: 'p_proj01', expectedRevision: 5 }, catchUp: 'all' } });
  });

  it('maps status changes and refuses a template edit for a routine the server does not have', () => {
    expect(command({ kind: 'duty.status', id: 'd_abc001', status: 'paused' }, 4, dctx())).toMatchObject({ kind: 'duty.status.set', expectedRevision: 4, status: 'paused' });
    expect(build({ kind: 'duty.content', id: 'd_abc001', title: 'x', notes: null, taskType: 'action', catchUp: 'next' }, 4, dctx({ duty: null })).ok).toBe(false);
  });
});

describe('buildEnvelope for reminders', () => {
  const at9 = { kind: 'at', at: '2026-12-24T09:00:00Z' };
  const c = ctx({ row: null, reminder: reminderRow('r_abc001', { title: 'Old', notes: 'keep', past_due: 'skip', expires_after_minutes: 60 }) as never });

  it('creates on a task, with no revision to guard', () => {
    expect(command({ kind: 'reminder.create', id: 'r_new001', taskId: 't_abc001', title: null, trigger: at9 }, null, c)).toMatchObject({
      kind: 'reminder.create', expectedRevision: null, expectedStructuralRevision: 12, values: { taskId: 't_abc001', title: null, trigger: at9, pastDue: 'send_now' } });
  });

  it('keeps the policy, expiry and notes that the PWA does not edit', () => {
    expect(command({ kind: 'reminder.trigger', id: 'r_abc001', trigger: at9 }, 3, c)).toMatchObject({ kind: 'reminder.trigger.set', expectedRevision: 3, values: { trigger: at9, pastDue: 'skip', expiresAfterMinutes: 60 } });
    expect(command({ kind: 'reminder.title', id: 'r_abc001', title: 'New' }, 3, c)).toMatchObject({ kind: 'reminder.content.set', values: { title: 'New', notes: 'keep' } });
    expect(build({ kind: 'reminder.title', id: 'r_abc001', title: 'New' }, 3, ctx({ reminder: null })).ok).toBe(false);
  });

  it('only ever creates planning settings, never replaces them', () => {
    expect(command({ kind: 'planning.zone', timezone: 'Europe/Oslo' }, null, c)).toMatchObject({ kind: 'planning.set', expectedRevision: null, values: { timezone: 'Europe/Oslo', workingHours: [], bufferMinutes: 0 } });
  });
});
