import { err, ok, type Result } from '@shared/result';
import type { Task } from '@shared/types';
import { taskFromRow, type PendingTaskDomain } from '@shared/domain/task';
import type { AppError } from './errors';
import { validationErrorResult } from './errors';

export * from '@shared/domain/task';

export function pendingTaskFromRow(row: Task): Result<PendingTaskDomain, AppError> {
  const parsed = taskFromRow(row);
  if (!parsed.ok) return err(validationErrorResult(parsed.error));
  if (parsed.value.lifecycle !== 'pending') {
    return err({ kind: 'invalid_transition', message: 'Only pending tasks can use this transition.' });
  }
  return ok(parsed.value);
}
