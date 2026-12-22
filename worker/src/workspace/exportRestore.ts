import * as v from 'valibot';
import { parseEventInstant } from '@shared/parse';
import type { WorkspaceExport } from '@shared/wire/workspaceExport';
import {
  parseWorkspaceRestoreResult,
  restoreCounts,
  type RestoreCounts,
  type WorkspaceRestoreInput,
  type WorkspaceRestoreResult,
} from '@shared/wire/workspaceRestore';
import { CommandError } from '../domain/commands';
import { DomainOperationError } from '../domain/errors';
import { invalidInput } from '../domain/temporalFoundation';
import { workspaceExport } from '../domain/workspaceExport';
import { planWorkspaceRestore } from '../domain/workspaceRestore';
import { SqlFlagSchema, queryOne } from './db';
import { applyPlanSync, countPlanStatements, mapPlanFailure } from './planExecutor';
import type { SqlDriver } from './sqlDriver';
import { readWorkspaceSnapshotSync } from './syncStore';

const NonNegIntSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

const RestoreBaselineRowSchema = v.strictObject({
  epoch: NonNegIntSchema,
  watermark: NonNegIntSchema,
  planning_revision: NonNegIntSchema,
  tasks: NonNegIntSchema,
  projects: NonNegIntSchema,
  links: NonNegIntSchema,
  duties: NonNegIntSchema,
  reminders: NonNegIntSchema,
  tags: NonNegIntSchema,
  filters: NonNegIntSchema,
  preferences: NonNegIntSchema,
  planning_settings: SqlFlagSchema,
  action_log: NonNegIntSchema,
});

function readRestoreBaselineSync(driver: SqlDriver): {
  cursor: { epoch: number; sequence: number };
  planningRevision: number;
  counts: RestoreCounts;
} {
  const row = queryOne(
    driver,
    RestoreBaselineRowSchema,
    'sync_metadata:restore_baseline',
    `SELECT m.epoch, m.watermark, (SELECT COALESCE(MAX(revision),0) FROM planning_settings) AS planning_revision,
     (SELECT COUNT(*) FROM tasks) AS tasks, (SELECT COUNT(*) FROM projects) AS projects, (SELECT COUNT(*) FROM task_links) AS links,
     (SELECT COUNT(*) FROM duties) AS duties, (SELECT COUNT(*) FROM reminders) AS reminders,
     (SELECT COUNT(*) FROM tags) AS tags, (SELECT COUNT(*) FROM saved_filters) AS filters, (SELECT COUNT(*) FROM user_preferences) AS preferences,
     (SELECT COUNT(*) FROM planning_settings) AS planning_settings, (SELECT COUNT(*) FROM action_log) AS action_log
     FROM sync_metadata m WHERE m.id=1`,
  );
  return {
    cursor: { epoch: row.epoch, sequence: row.watermark },
    planningRevision: row.planning_revision,
    counts: {
      tasks: row.tasks,
      projects: row.projects,
      links: row.links,
      duties: row.duties,
      reminders: row.reminders,
      tags: row.tags,
      filters: row.filters,
      preferences: row.preferences,
      planning_settings: row.planning_settings,
      action_log: row.action_log,
    },
  };
}

function restoreCursorConflict(current: { epoch: number; sequence: number }): CommandError {
  return new CommandError(
    {
      code: 'restore_cursor_conflict',
      path: ['expectedCursor'],
      retryable: false,
      message: `The workspace changed after the supplied cursor; it is now at epoch ${current.epoch}, sequence ${current.sequence}. This request wrote nothing, but if you are retrying an apply, your earlier restore may already have committed.`,
      recoveryHint:
        'Read a current snapshot. An epoch above your expectedCursor.epoch means a restore committed, possibly yours; otherwise export again, review the new state, and rerun preflight with the current cursor before applying.',
    },
    409,
  );
}

export function exportWorkspaceSync(driver: SqlDriver, exportedAt = new Date().toISOString()): WorkspaceExport {
  return workspaceExport(readWorkspaceSnapshotSync(driver), exportedAt);
}

/** Atomic v2 workspace restore inside one synchronous SQLite transaction. */
export function restoreWorkspaceSync(driver: SqlDriver, input: WorkspaceRestoreInput): WorkspaceRestoreResult {
  return driver.transactionSync(() => {
    const baseline = readRestoreBaselineSync(driver);
    if (
      baseline.cursor.epoch !== input.expectedCursor.epoch ||
      baseline.cursor.sequence !== input.expectedCursor.sequence
    ) {
      throw restoreCursorConflict(baseline.cursor);
    }
    const clock = parseEventInstant(new Date().toISOString());
    if (!clock.ok) throw new Error('Invalid server clock.');
    const plan = planWorkspaceRestore(input, baseline.planningRevision, clock.value);
    if (!plan.ok) {
      if (plan.error.kind === 'validation') throw new CommandError(invalidInput(plan.error.errors), 400);
      throw new DomainOperationError(plan.error);
    }
    const requiredStatements = countPlanStatements(plan.value);
    const base = {
      contractVersion: 2 as const,
      mode: input.mode,
      previousCursor: baseline.cursor,
      replaces: baseline.counts,
      restores: restoreCounts(input.document),
      notRestored: { command_audit: input.document.command_audit.length },
      requiredStatements,
      limit: null,
      nextEpoch: baseline.cursor.epoch + 1,
    };
    let resultingCursor = null;
    if (input.mode === 'apply') {
      const applied = applyPlanSync(driver, plan.value);
      if (!applied.ok) {
        if (applied.error.kind === 'conflict') throw restoreCursorConflict(readRestoreBaselineSync(driver).cursor);
        throw mapPlanFailure(applied.error, {
          fallbackMessage: 'The restore could not be committed. Nothing was changed.',
          recoveryHint: 'Run preflight again with the current cursor, then retry apply.',
        });
      }
      resultingCursor = { epoch: baseline.cursor.epoch + 1, sequence: baseline.cursor.sequence };
    }
    const result = parseWorkspaceRestoreResult({ ...base, applied: input.mode === 'apply', resultingCursor });
    if (!result.ok) throw new Error('Restore result failed validation.');
    return result.value;
  });
}
