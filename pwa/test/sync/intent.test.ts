import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { applyIntentToTask, describeIntent, intentsFromPatch, intentWrites, IntentSchema, linkIdentity, type Intent } from '../../src/sync/intent';
import { makeTask, type FixtureOverrides } from '../helpers/fixtures';
import type { IsoDateTime, MinuteInstant, NonEmptyString, TaskId } from '@shared/parse';
import type { TaskUpdatePatch } from '../../src/domain/taskMutations';

const task = makeTask({ id: 't_abc001', title: 'Old', notes: null, kickoff_note: null, task_type: 'action' });
const patch = (p: FixtureOverrides<TaskUpdatePatch>) => p as TaskUpdatePatch;
const intent = (i: unknown) => i as Intent;

describe('intentsFromPatch', () => {
  it('queues nothing for an unchanged form', () => {
    expect(intentsFromPatch(task, patch({ title: 'Old', notes: null, task_type: 'action' }))).toEqual([]);
  });

  it('splits a multi-field edit into one command per family, only for fields that differ', () => {
    const intents = intentsFromPatch(task, patch({ title: 'New', notes: 'n', kickoff_note: null, task_type: 'plan', project_id: 'p_proj01' }));
    expect(intents).toEqual([
      { kind: 'task.content', id: 't_abc001', title: 'New', notes: 'n' },
      { kind: 'task.type', id: 't_abc001', taskType: 'plan' },
      { kind: 'task.project', id: 't_abc001', projectId: 'p_proj01' },
    ]);
  });

  it('keeps schedule fields together and normalises defer/focus instants to the minute', () => {
    const s = intentsFromPatch(task, patch({ due_date: '2026-10-05T12:00:00Z', due_all_day: true }));
    expect(s).toEqual([{ kind: 'task.schedule', id: 't_abc001', dueDate: '2026-10-05T12:00:00Z', dueAllDay: true }]);
    expect(intentsFromPatch(task, patch({ defer_kind: 'until', defer_until: '2026-10-05T09:30:45.123Z' })))
      .toEqual([{ kind: 'task.defer', id: 't_abc001', defer: { kind: 'until', until: '2026-10-05T09:30:00Z' } }]);
    expect(intentsFromPatch(task, patch({ defer_kind: 'someday', defer_until: null }))).toEqual([{ kind: 'task.defer', id: 't_abc001', defer: { kind: 'someday' } }]);
    expect(intentsFromPatch(task, patch({ focused_until: '2026-10-05T12:00:59.999Z' }))).toEqual([{ kind: 'task.focus', id: 't_abc001', focusedUntil: '2026-10-05T12:00:00Z' }]);
  });

  it('puts only the hard dates that changed in one command, and says which', () => {
    const deadline = '{"kind":"date","date":"2026-10-05","timezone":"UTC"}';
    const dated = makeTask({ id: 't_abc001', deadline });
    expect(intentsFromPatch(dated, patch({ available_from: null, deadline }))).toEqual([]);
    const [only] = intentsFromPatch(dated, patch({ available_from: null, deadline: null }));
    expect(only).toEqual({ kind: 'task.dates', id: 't_abc001', deadline: null });
    expect(describeIntent(only!)).toBe('Change deadline');
    expect(applyIntentToTask(dated, only!, '2026-10-02T10:00:00.000Z' as IsoDateTime)).toMatchObject({ available_from: null, deadline: null });
    expect(intentsFromPatch(task, patch({ available_from: deadline, deadline }))).toEqual([{ kind: 'task.dates', id: 't_abc001', availableFrom: deadline, deadline }]);
  });

  it('a defer change is one command (the server clears focus), focus alone is one command', () => {
    const focused = makeTask({ id: 't_abc001', focused_until: '2026-10-06T00:00:00Z' });
    expect(intentsFromPatch(focused, patch({ defer_kind: 'someday', defer_until: null, focused_until: null }))).toHaveLength(1);
    expect(intentsFromPatch(task, patch({ focused_until: null }))).toEqual([]);
  });
});

describe('applyIntentToTask', () => {
  it('mirrors the server transitions', () => {
    const at = '2026-10-02T10:00:00.000Z' as IsoDateTime;
    expect(applyIntentToTask(task, { kind: 'task.content', id: task.id, title: 'New' as NonEmptyString<200> }, at)).toMatchObject({ title: 'New', notes: null, updated_at: at });
    expect(applyIntentToTask(task, { kind: 'task.defer', id: task.id, defer: { kind: 'someday' } }, at)).toMatchObject({ defer_kind: 'someday', defer_until: null, focused_until: null });
    expect(applyIntentToTask(task, { kind: 'task.focus', id: task.id, focusedUntil: '2026-10-02T12:00:00Z' as MinuteInstant }, at)).toMatchObject({ focused_until: '2026-10-02T12:00:00Z', defer_kind: 'none' });
    expect(applyIntentToTask(task, { kind: 'task.complete', id: task.id, successorId: null }, at)).toMatchObject({ status: 'done', focused_until: null });
    expect(applyIntentToTask({ ...task, status: 'done' }, { kind: 'task.reopen', id: task.id }, at).status).toBe('pending');
  });
});

describe('intent identity and schema', () => {
  it('lists the identities each intent writes', () => {
    expect(intentWrites(intent({ kind: 'task.content', id: 't_aaaa1', title: 'x' }))).toEqual(['task:t_aaaa1']);
    expect(intentWrites(intent({ kind: 'task.complete', id: 't_aaaa1', successorId: 't_bbbb1' }))).toEqual(['task:t_aaaa1', 'task:t_bbbb1']);
    expect(intentWrites(intent({ kind: 'link.add', from: 't_aaaa1', to: 't_bbbb1', linkType: 'blocks' }))).toEqual([linkIdentity('t_aaaa1', 't_bbbb1', 'blocks')]);
  });

  it('parses every valid intent shape and rejects malformed or unknown ones', () => {
    const ok = (i: unknown) => v.safeParse(IntentSchema, i).success;
    expect(ok({ kind: 'task.content', id: 't_aaaa1', title: 'x' })).toBe(true);
    expect(ok({ kind: 'task.defer', id: 't_aaaa1', defer: { kind: 'until', until: '2026-10-05T09:30:00Z' } })).toBe(true);
    expect(ok({ kind: 'link.add', from: 't_aaaa1', to: 't_bbbb1', linkType: 'blocks' })).toBe(true);
    expect(ok({ kind: 'link.add', from: 't_aaaa1', to: 't_bbbb1', linkType: 'parent' })).toBe(false);
    expect(ok({ kind: 'task.nope', id: 't_aaaa1' })).toBe(false);
    expect(ok({ kind: 'task.defer', id: 't_aaaa1', defer: { kind: 'until' } })).toBe(false);
    // Branded schema rejections
    expect(ok({ kind: 'task.content', id: 't_a', title: 'x' })).toBe(false);
    expect(ok({ kind: 'task.content', id: 'p_wrong', title: 'x' })).toBe(false);
    expect(ok({ kind: 'task.content', id: 't_aaaa1', title: '   ' })).toBe(false);
    expect(ok({ kind: 'task.type', id: 't_aaaa1', taskType: 'chore' })).toBe(false);
    expect(ok({ kind: 'task.defer', id: 't_aaaa1', defer: { kind: 'until', until: 'not-a-date' } })).toBe(false);
    expect(ok({ kind: 'task.focus', id: 't_aaaa1', focusedUntil: '2026-10-05' })).toBe(false);
    expect(describeIntent({ kind: 'task.create', id: 't_aaaa1' as TaskId, title: 'Hi' as NonEmptyString<200>, notes: null, kickoffNote: null, taskType: 'action' })).toBe('Create “Hi”');
  });
});
