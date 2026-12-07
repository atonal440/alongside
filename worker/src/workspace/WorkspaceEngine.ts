import { nanoid } from 'nanoid';
import { parseIsoDateTime, parseSchema, type IsoDateTime } from '@shared/parse';
import type { ActionLog, Duty, Project, Reminder, Task, TaskLink } from '@shared/types';
import { CommandEnvelopeSchema, PlanningSettingsExportSchema, type ChangesPreview, type ChangesResult, type CommandEnvelope } from '@shared/wire/commands';
import type { Capabilities, LegacyDatesPreview, PlanningSettings, TimeResolution } from '@shared/wire/planning';
import type { WorkspaceDelta, WorkspaceDeltaInput, WorkspaceSnapshot } from '@shared/wire/sync';
import { parseWorkspaceDeltaInput } from '@shared/wire/sync';
import { parseEntityKey, parseEntityReadKey, parseLinkKey, type EntityKey, type EntityReadKey, type EntitySnapshot, type EntityVersionResponse, type LinkKey, type LinkSnapshot } from '@shared/wire/versions';
import type { WorkspaceExport } from '@shared/wire/workspaceExport';
import { parseWorkspaceRestoreInput, type WorkspaceRestoreInput, type WorkspaceRestoreResult } from '@shared/wire/workspaceRestore';
import { DomainOperationError } from '../db';
import { CommandError } from '../domain/commands';
import { completeTaskPlan, pendingTaskFromRow } from '../domain';
import { classifyLegacyDue, getCapabilities, interpretedZone, invalidInput, resolveTime } from '../domain/temporalFoundation';
import type { MaterializeSummary } from '../duties';
import { FoundationInputError } from '../foundation';
import { FOUNDATION_TOOLS } from '../foundation';
import { COMMAND_TOOLS } from '../commands';
import { callReadTool, READ_TOOL_NAMES } from '../reads';
import { CapabilitiesInputSchema, LegacyDatesPreviewInputSchema, ResolveTimeInputSchema } from '@shared/wire/planning';
import { applyChangesExec, executeToolVerbSync, pinIntentSync, previewChangesExec, type SyncVerbName } from './commandExecutor';
import { computeNextAlarmMs, materializeDueDutiesSync } from './dutyScheduler';
import { exportWorkspaceSync, getMigrationVerificationSync, importRawD1DumpSync, restoreWorkspaceSync, type MigrationVerification, type RawWorkspaceDump } from './exportRestore';
import { applyPlanSync } from './planExecutor';
import { dispatchDueRemindersSync, listReminderFiringsSync, listUpcomingRemindersSync, nextReminderDueMs, type UpcomingReminder, type ReminderDispatchSummary, type ReminderFiring } from './reminderDispatcher';
import { getActionLogSync, getAllPreferencesSync, getProjectSync, getTaskLinksSync, getTaskSync, listAllLinksSync, listAllTasksSync, listCommandAuditSync, listDutiesSync, listDutyInstancesSync, listRemindersSync, listFocusedTasksSync, listLegacyDueDatesSync, listProjectsSync, listReadyTasksSync, listSubtasksSync, listTasksSync } from './queryService';
import { readChildrenSync, readEntitySnapshotSync, readEntityVersionSync, readLinkContextSync, readPlanningSettingsSync, readReminderContextSync } from './readers';
import { deliverDuePushes, disablePushSubscriptionSync, listDeliveriesForFiringsSync, listPushSubscriptionsSync, nextPushAttemptMs, readFiringSync, sendTestPush, snoozeUntil, upsertPushSubscriptionSync, type PushConfig, type PushDeliverySummary, type PushSender, type PushSubscriptionRow } from './pushDelivery';
import { resolveReminder } from '@shared/reminders';
import type { SqlDriver } from './sqlDriver';
import { readWorkspaceDeltaSync, readWorkspaceSnapshotSync } from './syncStore';

/** `next` is the reminder's firing after a snooze, so the Android app can set its alarm without another fetch. */
export type ReminderActionResult = { result: 'acknowledged' | 'snoozed' | 'unchanged'; reason?: string; next?: UpcomingReminder | null };

export const SYNC_VERB_NAMES = new Set<string>(['add_task', 'complete_task', 'defer_task', 'update_task', 'focus_task']);

export class WorkspaceEngine {
  constructor(private readonly driver: SqlDriver, private readonly options: { webPushConfigured?: boolean; maintenance?: boolean } = {}) {}

  private isLooseIntent(args: unknown): args is Record<string, unknown> {
    return args !== null && typeof args === 'object' && !Array.isArray(args) && (args as Record<string, unknown>).intent === true;
  }

  // ── Reads (compatible with ReadStore for reads.ts) ─────────────────────────

  async materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary> {
    return materializeDueDutiesSync(this.driver, at);
  }

  /** The earlier of the next duty occurrence and the next unhandled reminder firing. */
  computeNextAlarmMs(): number | null {
    const { duty, reminder, push } = this.nextAlarmParts();
    const times = [duty, reminder, push].filter((ms): ms is number => ms !== null);
    return times.length === 0 ? null : Math.min(...times);
  }

  /** The next duty occurrence, unhandled reminder firing and push attempt, separately. */
  nextAlarmParts(): { duty: number | null; reminder: number | null; push: number | null } {
    return { duty: computeNextAlarmMs(this.driver), reminder: nextReminderDueMs(this.driver), push: nextPushAttemptMs(this.driver) };
  }

  // ── Web Push (pushDelivery.ts) ─────────────────────────────────────────────

  deliverDuePushes(config: PushConfig | null, send: PushSender, now?: Date): Promise<PushDeliverySummary> {
    return deliverDuePushes(this.driver, config, send, now);
  }

  upsertPushSubscription(input: Parameters<typeof upsertPushSubscriptionSync>[1], now = new Date().toISOString()): PushSubscriptionRow {
    return upsertPushSubscriptionSync(this.driver, input, now);
  }

  disablePushSubscription(endpoint: string, reason: string, now = new Date().toISOString()): boolean {
    return disablePushSubscriptionSync(this.driver, endpoint, reason, now);
  }

  listPushSubscriptions(): PushSubscriptionRow[] {
    return listPushSubscriptionsSync(this.driver);
  }

  sendTestPush(config: PushConfig, send: PushSender, endpoint: string, now?: Date): ReturnType<typeof sendTestPush> {
    return sendTestPush(this.driver, config, send, endpoint, now);
  }

  /** A Web Push notification button: the firing names the reminder and the due time it was for. */
  async runPushAction(firingId: number, action: 'done' | 'snooze', now: Date = new Date()): Promise<ReminderActionResult> {
    const firing = readFiringSync(this.driver, firingId);
    if (firing === null) return { result: 'unchanged', reason: 'firing_missing' };
    // This route takes no bearer token, so the reply leaves out the reminder's current text (`next`).
    const reply = await this.runReminderAction(firing.reminder_id, firing.due_at, action, now);
    delete reply.next;
    return reply;
  }

  /**
   * A notification button (Web Push or the Android app's own alarm): Done acknowledges the
   * reminder, Snooze delays it ten minutes. Both go through the planner like any other write,
   * with a command id fixed by the reminder, the due time and the action, so a repeated tap (on
   * any device) replays the first result. A reminder that changed since that due time
   * (cancelled, acknowledged elsewhere, re-timed) is left alone.
   */
  async runReminderAction(reminderId: string, dueAt: string, action: 'done' | 'snooze', now: Date = new Date()): Promise<ReminderActionResult> {
    const snapshot = readEntitySnapshotSync(this.driver, { entity: 'reminder', id: reminderId as never });
    if (snapshot.entity !== 'reminder' || snapshot.row === null || snapshot.version === null) return { result: 'unchanged', reason: 'reminder_missing' };
    const reminder = snapshot.row;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${reminderId}@${dueAt}:${action}`)));
    const commandId = `c_rem${Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const done = action === 'done' ? 'acknowledged' as const : 'snoozed' as const;
    // A repeated tap (or a retried request) finds the first one's receipt and changes nothing.
    if (this.driver.first('SELECT 1 AS found FROM command_receipts WHERE command_id = ?', commandId) !== null) return this.actionResult(done, reminderId, now);
    if (reminder.status !== 'active') return { result: 'unchanged', reason: `reminder_${reminder.status}` };
    const { tasks, planningZone } = readReminderContextSync(this.driver, reminder.task_id);
    const resolution = resolveReminder(reminder, tasks, planningZone);
    if (resolution.state !== 'scheduled' || resolution.dueAt !== dueAt) return { result: 'unchanged', reason: 'superseded' };
    const command = action === 'done'
      ? { kind: 'reminder.acknowledge', id: reminder.id, expectedRevision: snapshot.version.revision }
      : { kind: 'reminder.snooze', id: reminder.id, expectedRevision: snapshot.version.revision, until: snoozeUntil(now, dueAt) };
    await this.callCommandTool('apply_changes', { contractVersion: 2, commandId, actor: 'user', commands: [command] }, { source: 'rest' });
    return this.actionResult(done, reminderId, now);
  }

  private actionResult(result: 'acknowledged' | 'snoozed', reminderId: string, now: Date): ReminderActionResult {
    if (result !== 'snoozed') return { result };
    return { result, next: listUpcomingRemindersSync(this.driver, now, 24 * 31, reminderId)[0] ?? null };
  }

  /** Scheduled firings due within the horizon, resolved here so the Android app keeps no second resolver. */
  listUpcomingReminders(now: Date = new Date(), horizonHours = 168): UpcomingReminder[] {
    return listUpcomingRemindersSync(this.driver, now, horizonHours);
  }

  dispatchDueReminders(now?: Date): ReminderDispatchSummary {
    return dispatchDueRemindersSync(this.driver, now);
  }

  /** Inbox rows, each with its push deliveries (one per enrolled browser it was sent to). */
  async listReminderFirings(options: Parameters<typeof listReminderFiringsSync>[1]): Promise<ReminderFiring[]> {
    const firings = listReminderFiringsSync(this.driver, options);
    const deliveries = listDeliveriesForFiringsSync(this.driver, firings.map(firing => firing.id));
    return firings.map(firing => ({ ...firing, push: deliveries.get(firing.id) ?? [] }));
  }

  async getTask(id: string): Promise<Task | null> {
    return getTaskSync(this.driver, id);
  }

  async listTasks(statuses: Task['status'][] = ['pending']): Promise<Task[]> {
    return listTasksSync(this.driver, statuses);
  }

  async listAllTasks(statuses: Task['status'][] = ['pending', 'done']): Promise<Task[]> {
    return listAllTasksSync(this.driver, statuses);
  }

  async listSubtasks(parentId: string): Promise<Task[]> {
    return listSubtasksSync(this.driver, parentId);
  }

  async listReadyTasks(projectId?: string): Promise<Task[]> {
    return listReadyTasksSync(this.driver, projectId);
  }

  async listFocusedTasks(): Promise<Task[]> {
    return listFocusedTasksSync(this.driver);
  }

  async getProject(id: string): Promise<Project | null> {
    return getProjectSync(this.driver, id);
  }

  async listProjects(status?: Project['status']): Promise<Project[]> {
    return listProjectsSync(this.driver, status);
  }

  async listDuties(): Promise<Duty[]> {
    return listDutiesSync(this.driver);
  }

  async listReminders(taskId?: string): Promise<Reminder[]> {
    return listRemindersSync(this.driver, taskId);
  }

  async listDutyInstances(dutyId: string, limit: number): Promise<Task[]> {
    return listDutyInstancesSync(this.driver, dutyId, limit);
  }

  async getTaskLinks(taskId: string): Promise<TaskLink[]> {
    return getTaskLinksSync(this.driver, taskId);
  }

  async listAllLinks(): Promise<TaskLink[]> {
    return listAllLinksSync(this.driver);
  }

  async getAllPreferences(): Promise<Record<string, string>> {
    return getAllPreferencesSync(this.driver);
  }

  async getActionLog(limit = 50): Promise<ActionLog[]> {
    return getActionLogSync(this.driver, limit);
  }

  async listCommandAudit(limit = 50) {
    return listCommandAuditSync(this.driver, limit);
  }

  async getPlanningSettings(): Promise<PlanningSettings | null> {
    return readPlanningSettingsSync(this.driver);
  }

  async getEntitySnapshot(key: EntityReadKey): Promise<EntitySnapshot> {
    return readEntitySnapshotSync(this.driver, key);
  }

  async getLinkSnapshot(key: LinkKey): Promise<LinkSnapshot> {
    return readLinkContextSync(this.driver, key).current;
  }

  async getEntityVersion(key: EntityKey): Promise<EntityVersionResponse> {
    return readEntityVersionSync(this.driver, key);
  }

  async getWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
    return readWorkspaceSnapshotSync(this.driver);
  }

  async getWorkspaceDelta(input: WorkspaceDeltaInput): Promise<WorkspaceDelta> {
    return readWorkspaceDeltaSync(this.driver, input);
  }

  async exportWorkspace(): Promise<WorkspaceExport> {
    return exportWorkspaceSync(this.driver);
  }

  async restoreWorkspace(input: WorkspaceRestoreInput): Promise<WorkspaceRestoreResult> {
    return restoreWorkspaceSync(this.driver, input);
  }

  async previewChanges(input: CommandEnvelope, options: { actionLog?: boolean } = {}): Promise<ChangesPreview> {
    return previewChangesExec(this.driver, input, options);
  }

  async applyChanges(input: CommandEnvelope, options: { actionLog?: boolean } = {}): Promise<ChangesResult> {
    return applyChangesExec(this.driver, input, options);
  }

  // ── UI routes ──────────────────────────────────────────────────────────────

  async getUiFocusedTasks(): Promise<Task[]> {
    return listFocusedTasksSync(this.driver);
  }

  async completeUiTask(id: string): Promise<{ completed: Task; next?: Task } | null> {
    return this.driver.transactionSync(() => {
      const task = getTaskSync(this.driver, id);
      if (!task) return null;
      const open = readChildrenSync(this.driver, [id]).filter(child => child.status === 'pending').length;
      if (open > 0) {
        throw new DomainOperationError({
          kind: 'invalid_transition',
          message: `Complete the ${open} open subtask${open === 1 ? '' : 's'} first.`,
        });
      }
      const parsedNow = parseIsoDateTime(new Date().toISOString());
      if (!parsedNow.ok) {
        throw new DomainOperationError({ kind: 'invariant_violation', message: 'System clock produced an invalid ISO timestamp.' });
      }
      const domainTask = pendingTaskFromRow(task);
      if (!domainTask.ok) throw new DomainOperationError(domainTask.error);
      const plan = completeTaskPlan(domainTask.value, {
        completedAt: parsedNow.value,
        nextTaskId: domainTask.value.recurrence.kind === 'recurring' ? (`t_${nanoid(5)}` as never) : undefined,
      });
      if (!plan.ok) throw new DomainOperationError(plan.error);
      plan.value.assertions.push({ kind: 'task.no_open_children', id: domainTask.value.id });
      const applied = applyPlanSync(this.driver, plan.value);
      if (!applied.ok) throw new DomainOperationError(applied.error);
      const completedOp = plan.value.ops.find(op => op.kind === 'task.update' && op.id === task.id);
      const completed = completedOp?.kind === 'task.update' ? { ...task, ...completedOp.patch } : null;
      const nextOp = plan.value.ops.find(op => op.kind === 'task.insert');
      const next = nextOp?.kind === 'task.insert' ? nextOp.row : undefined;
      if (!completed) {
        throw new DomainOperationError({ kind: 'invariant_violation', message: 'completeTask plan did not update the completed task.' });
      }
      return next ? { completed, next } : { completed };
    });
  }

  // ── Tool surfaces (Foundation / Command / Read / MCP) ──────────────────────

  async callFoundationTool(name: string, args: unknown, now = new Date().toISOString()): Promise<Capabilities | TimeResolution | LegacyDatesPreview> {
    switch (name) {
      case 'get_capabilities': {
        const parsed = parseSchema(CapabilitiesInputSchema, args);
        if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
        return getCapabilities(parsed.value.timezone, readPlanningSettingsSync(this.driver), now, {
          atomicStatements: null,
          reminders: { webPushConfigured: this.options.webPushConfigured === true, backgroundEnabled: this.options.maintenance !== true },
        });
      }
      case 'resolve_time': {
        const parsed = parseSchema(ResolveTimeInputSchema, args);
        if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
        const result = resolveTime(parsed.value, readPlanningSettingsSync(this.driver), now);
        if (!result.ok) throw new FoundationInputError(result.error);
        return result.value;
      }
      case 'preview_legacy_dates': {
        const parsed = parseSchema(LegacyDatesPreviewInputSchema, args);
        if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
        const zone = interpretedZone(parsed.value.timezone, readPlanningSettingsSync(this.driver));
        const limit = parsed.value.limit ?? 100;
        const rows = listLegacyDueDatesSync(this.driver, parsed.value.after, limit + 1);
        const page = rows.slice(0, limit);
        const classifications = page.map(row => ({ row, result: classifyLegacyDue(row, zone.timezone) }));
        return {
          contractVersion: 2,
          serverNow: now as never,
          ...zone,
          dryRun: true,
          candidates: classifications.flatMap(item => (item.result.ok ? [item.result.value as never] : [])),
          unresolved: classifications.flatMap(item => (item.result.ok ? [] : [{ taskId: item.row.id as never, original: item.row as never, error: item.result.error as never }])),
          nextCursor: rows.length > limit ? ((page[page.length - 1]?.id ?? null) as never) : null,
          consistentSnapshot: false,
        };
      }
      default:
        throw new Error(`Unknown foundation tool: ${name}`);
    }
  }

  async callCommandTool(name: string, args: unknown, options: { source?: 'mcp' | 'rest'; readOnly?: boolean } = {}): Promise<unknown> {
    if (name === 'get_workspace_delta') {
      const input = parseWorkspaceDeltaInput(args);
      if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
      if (input.value.watermark === undefined && !options.readOnly) materializeDueDutiesSync(this.driver);
      return readWorkspaceDeltaSync(this.driver, input.value);
    }
    if (name === 'restore_workspace') {
      const input = parseWorkspaceRestoreInput(args);
      if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
      return restoreWorkspaceSync(this.driver, input.value);
    }
    if (name === 'get_link') {
      const key = parseLinkKey(args);
      if (!key.ok) throw new CommandError(invalidInput(key.error), 400);
      return readLinkContextSync(this.driver, key.value).current;
    }
    if (name === 'get_entity') {
      const key = parseEntityReadKey(args);
      if (!key.ok) throw new CommandError(invalidInput(key.error), 400);
      return readEntitySnapshotSync(this.driver, key.value);
    }
    if (name === 'get_entity_version') {
      const key = parseEntityKey(args);
      if (!key.ok) throw new CommandError(invalidInput(key.error), 400);
      return readEntityVersionSync(this.driver, key.value);
    }
    if (
      name === 'export_workspace' ||
      name === 'get_workspace_snapshot' ||
      name === 'get_planning_settings' ||
      name === 'export_planning_settings'
    ) {
      if (args === null || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
        throw new CommandError(invalidInput([{ code: 'invalid_input', path: [], message: 'Expected an empty input object.' }]), 400);
      }
      if (name === 'get_workspace_snapshot') {
        if (!options.readOnly) materializeDueDutiesSync(this.driver);
        return readWorkspaceSnapshotSync(this.driver);
      }
      if (name === 'export_workspace') return exportWorkspaceSync(this.driver);
      const settings = readPlanningSettingsSync(this.driver);
      if (name === 'get_planning_settings') return { contractVersion: 2, settings };
      const exported = parseSchema(PlanningSettingsExportSchema, {
        contractVersion: 2,
        kind: 'planning_settings',
        exportedAt: new Date().toISOString(),
        values:
          settings === null
            ? null
            : { timezone: settings.timezone, bufferMinutes: settings.bufferMinutes, workingHours: settings.workingHours },
      });
      if (!exported.ok) throw new Error('Planning export failed validation.');
      return exported.value;
    }
    if (name === 'preview_changes' && this.isLooseIntent(args)) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const pinnedEnvelope = pinIntentSync(this.driver, args);
        const pinned = parseSchema(CommandEnvelopeSchema, pinnedEnvelope);
        if (!pinned.ok) throw new CommandError(invalidInput(pinned.error), 400);
        try {
          return {
            ...(await previewChangesExec(this.driver, pinned.value, { actionLog: options.source === 'mcp' })),
            pinnedEnvelope,
          };
        } catch (error) {
          if (
            attempt === 0 &&
            error instanceof CommandError &&
            (error.detail.code === 'structural_conflict' || error.detail.code === 'revision_conflict')
          ) {
            continue;
          }
          throw error;
        }
      }
    }
    const input = parseSchema(CommandEnvelopeSchema, args);
    if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
    if (name === 'preview_changes') return previewChangesExec(this.driver, input.value, { actionLog: options.source === 'mcp' });
    if (name === 'apply_changes') return applyChangesExec(this.driver, input.value, { actionLog: options.source === 'mcp' });
    throw new Error(`Unknown command tool: ${name}`);
  }

  async callReadTool(name: string, args: unknown, options: { readOnly?: boolean } = {}): Promise<unknown> {
    return callReadTool(name, args, this, options);
  }

  async callMcpTool(name: string, args: Record<string, unknown>, options: { readOnly?: boolean } = {}): Promise<unknown> {
    if (FOUNDATION_TOOLS.some(tool => tool.name === name)) return this.callFoundationTool(name, args);
    if (COMMAND_TOOLS.some(tool => tool.name === name)) {
      return this.callCommandTool(name, args, { source: 'mcp', readOnly: options.readOnly });
    }
    if (READ_TOOL_NAMES.includes(name)) return this.callReadTool(name, args, options);
    if (SYNC_VERB_NAMES.has(name)) return executeToolVerbSync(this.driver, name as SyncVerbName, args);
    if (name === 'show_tasks') {
      if (!options.readOnly) materializeDueDutiesSync(this.driver);
      const projectId = args.project_id as string | undefined;
      const taskIds = args.task_ids as string[] | undefined;
      if ((projectId === undefined) === (taskIds === undefined)) throw new Error('Give exactly one of task_ids or project_id.');
      if (projectId !== undefined && typeof projectId !== 'string') throw new Error('project_id must be a string.');
      if (taskIds !== undefined && (!Array.isArray(taskIds) || taskIds.some(id => typeof id !== 'string'))) {
        throw new Error('task_ids must be an array of strings.');
      }
      if (projectId !== undefined) {
        const project = getProjectSync(this.driver, projectId);
        if (!project) throw new Error('Project not found');
        const tasks = listAllTasksSync(this.driver, ['pending']).filter(t => t.project_id === projectId);
        return { project, tasks };
      }
      const tasks = taskIds!.map(id => getTaskSync(this.driver, id)).filter((t): t is NonNullable<typeof t> => t !== null);
      const projectIds = [...new Set(tasks.filter(t => t.project_id).map(t => t.project_id as string))];
      const projects: Record<string, string> = {};
      for (const id of projectIds) {
        const title = getProjectSync(this.driver, id)?.title;
        if (title) projects[id] = title;
      }
      return { tasks, projects };
    }
    throw new Error(`Unknown tool: ${name}`);
  }

  // ── Migration helpers ──────────────────────────────────────────────────────

  importRawD1Dump(dump: RawWorkspaceDump) {
    return importRawD1DumpSync(this.driver, dump);
  }

  async getMigrationVerification(): Promise<MigrationVerification> {
    return getMigrationVerificationSync(this.driver);
  }
}
