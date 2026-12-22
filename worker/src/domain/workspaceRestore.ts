import { storedDateRoleProblem } from '@shared/temporal';
import { hierarchyProblems, projectHierarchyProblems } from '@shared/hierarchy';
import type { Result } from '@shared/result';
import { err, ok } from '@shared/result';
import { parseRevision, type EventInstant, type ValidationError } from '@shared/parse';
import type { WorkspaceRestoreInput } from '@shared/wire/workspaceRestore';
import type { Plan } from './Op';
import type { AppError } from './errors';
import { validationErrorResult } from './errors';
import { findBlocksCycle } from './link';

function problem(path: string[], code: string, message: string): ValidationError {
  return { path, code, message };
}

/** Semantic checks the portable schema cannot express: duty occurrences and blocks graph shape. Legacy `related` self-links are kept so exports round-trip. */
function restoreProblems(doc: WorkspaceRestoreInput['document']): ValidationError[] {
  const errors: ValidationError[] = [];
  const occurrences = new Map<string, number>();
  doc.tasks.forEach((task, index) => {
    if ((task.duty_id === null) !== (task.occurrence_at === null)) {
      errors.push(problem(['document', 'tasks', String(index), 'duty_id'], 'invalid_state', 'duty_id and occurrence_at must be set together.'));
    }
    const window = storedDateRoleProblem(task);
    if (window) errors.push(problem(['document', 'tasks', String(index), 'available_from'], 'invalid_state', window));
    if (task.duty_id !== null) {
      const key = `${task.duty_id}\u0000${task.occurrence_at}`;
      const first = occurrences.get(key);
      if (first !== undefined) errors.push(problem(['document', 'tasks', String(index), 'occurrence_at'], 'duplicate', `Duty occurrence duplicates tasks[${first}].`));
      else occurrences.set(key, index);
    }
  });
  for (const issue of hierarchyProblems(doc.tasks)) errors.push(problem(['document', 'tasks', String(issue.index), 'parent_id'], 'invalid_state', issue.message));
  for (const issue of projectHierarchyProblems(doc.projects)) errors.push(problem(['document', 'projects', String(issue.index), 'parent_id'], 'invalid_state', issue.message));
  const cycle = findBlocksCycle(doc.links);
  if (cycle) errors.push(problem(['document', 'links'], 'cycle', `Blocks links must be acyclic. Cycle: ${cycle.join(' -> ')}.`));
  return errors;
}

/**
 * One atomic replacement: cursor guard, epoch advance, wipe, then inserts in
 * dependency order. The epoch advances before any row write so every restore
 * feed event belongs to the new epoch and all older cursors must re-bootstrap.
 */
export function planWorkspaceRestore(
  input: WorkspaceRestoreInput, planningRevision: number, now: EventInstant,
): Result<Plan, AppError> {
  const doc = input.document;
  const errors = restoreProblems(doc);
  if (errors.length > 0) return err(validationErrorResult(errors));
  const settings = doc.planning_settings;
  const revision = parseRevision(planningRevision + 1);
  if (!revision.ok) return err({ kind: 'invariant_violation', message: 'Planning revision counter is exhausted.' });
  return ok({
    assertions: [{ kind: 'sync.cursor', epoch: input.expectedCursor.epoch, sequence: input.expectedCursor.sequence }],
    ops: [
      { kind: 'sync.epoch_advance' },
      { kind: 'workspace.wipe' },
      ...doc.projects.map(row => ({ kind: 'project.insert' as const, row })),
      ...doc.duties.map(row => ({ kind: 'duty.restore' as const, row })),
      ...doc.tasks.map(row => ({ kind: 'task.restore' as const, row })),
      ...doc.links.map(row => ({ kind: 'link.insert' as const, row })),
      ...(doc.reminders ?? []).map(row => ({ kind: 'reminder.restore' as const, row })),
      ...(doc.tags ?? []).map(row => ({ kind: 'tag.restore' as const, row })),
      ...(doc.filters ?? []).map(row => ({ kind: 'filter.restore' as const, row })),
      ...doc.preferences.map(row => ({ kind: 'pref.restore' as const, key: row.key, value: row.value })),
      ...(settings === null ? [] : [{ kind: 'planning.replace' as const, now, settings: {
        timezone: settings.timezone, bufferMinutes: settings.bufferMinutes, workingHours: settings.workingHours,
        revision: revision.value } }]),
      ...doc.action_log.map(entry => ({ kind: 'log.restore' as const, entry })),
    ],
  });
}
