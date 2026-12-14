import type { Result } from '@shared/result';
import { ok } from '@shared/result';
import type { IsoDateTime } from '../../parse';
import type { AppError } from '../errors';
import type { Plan } from '../Op';
import type { PendingTaskDomain } from '../task';

export type TaskPlanResult = Result<Plan, AppError>;

export interface CompleteTaskPlanInput {
  completedAt: IsoDateTime;
}

export function completeTaskPlan(task: PendingTaskDomain, input: CompleteTaskPlanInput): TaskPlanResult {
  return ok({
    ops: [{
      kind: 'task.update',
      id: task.id,
      patch: {
        status: 'done',
        defer_kind: 'none',
        defer_until: null,
        focused_until: null,
        updated_at: input.completedAt,
      },
    }],
    assertions: [{ kind: 'task.exists', id: task.id }],
  });
}
