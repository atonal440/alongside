import { describe, expect, it } from 'vitest';
import type { Result } from '@shared/result';
import type { Task } from '@shared/types';
import { parseIsoDateTime, type IsoDateTime } from '@shared/parse';
import type { AppError } from '../../src/domain/errors';
import { completeTaskPlan } from '../../src/domain/ops/task';
import { pendingTaskFromRow, taskFromRow } from '../../src/domain/task';

function expectOk<T, E>(result: Result<T, E>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Expected ok result.');
  return result.value;
}

function taskRow(overrides: Partial<Task> = {}): Task {
  return {
    id: 't_abc12',
    title: 'Water the tomatoes',
    notes: null,
    status: 'pending',
    due_date: null,
    recurrence: null,
    created_at: '2026-05-15T12:00:00.000Z',
    updated_at: '2026-05-15T12:00:00.000Z',
    defer_until: null,
    defer_kind: 'none',
    task_type: 'action',
    project_id: null,
    kickoff_note: null,
    session_log: null,
    focused_until: null,
    due_all_day: null,
    duty_id: null,
    occurrence_at: null,
    available_from: null,
    deadline: null,
    parent_id: null,
    position: null,
    ...overrides,
  };
}

function timestamp(): IsoDateTime {
  return expectOk(parseIsoDateTime('2026-05-15T13:00:00.000Z'));
}

describe('task defer/focus lifecycle codec', () => {
  it('rejects defer_until when defer_kind is none', () => {
    const result = taskFromRow(taskRow({
      defer_kind: 'none',
      defer_until: '2026-05-16T09:00:00.000Z',
    }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContainEqual(expect.objectContaining({
        path: ['defer_until'],
        code: 'invalid_state',
      }));
    }
  });

  it('rejects defer_until when defer_kind is someday', () => {
    const result = taskFromRow(taskRow({
      defer_kind: 'someday',
      defer_until: '2026-05-16T09:00:00.000Z',
    }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContainEqual(expect.objectContaining({
        path: ['defer_until'],
        code: 'invalid_state',
      }));
    }
  });

  it('rejects until deferrals without a timestamp', () => {
    const result = taskFromRow(taskRow({ defer_kind: 'until', defer_until: null }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContainEqual(expect.objectContaining({
        path: ['defer_until'],
        code: 'required',
      }));
    }
  });

  it('rejects focused deferred tasks', () => {
    const result = taskFromRow(taskRow({
      defer_kind: 'someday',
      focused_until: '2026-05-16T09:00:00.000Z',
    }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContainEqual(expect.objectContaining({
        path: ['focused_until'],
        code: 'invalid_state',
      }));
    }
  });

  it('rejects done tasks with active focus or deferral fields', () => {
    const result = taskFromRow(taskRow({
      status: 'done',
      defer_kind: 'someday',
      focused_until: '2026-05-16T09:00:00.000Z',
    }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: ['defer_kind'], code: 'invalid_state' }),
        expect.objectContaining({ path: ['focused_until'], code: 'invalid_state' }),
      ]));
    }
  });
});

describe('completeTaskPlan', () => {
  it('plans completion as a single task update', () => {
    const task = expectOk(pendingTaskFromRow(taskRow()));
    const plan = expectOk(completeTaskPlan(task, { completedAt: timestamp() }));

    expect(plan.ops).toEqual([{
      kind: 'task.update',
      id: 't_abc12',
      patch: {
        status: 'done',
        defer_kind: 'none',
        defer_until: null,
        focused_until: null,
        updated_at: '2026-05-15T13:00:00.000Z',
      },
    }]);
  });

  it('rejects completing a done task at the lifecycle boundary', () => {
    const result = pendingTaskFromRow(taskRow({ status: 'done' }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result.error as AppError).kind).toBe('invalid_transition');
    }
  });
});
