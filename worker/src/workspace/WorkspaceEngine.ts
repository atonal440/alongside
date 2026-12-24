import { parseSchema, type IsoDateTime } from '@shared/parse';
import { resolveReminder } from '@shared/reminders';
import type { ActionLog, Duty, Project, Reminder, SavedFilter, Tag, Task, TaskLink } from '@shared/types';
import { CommandEnvelopeSchema, PlanningSettingsExportSchema, type ChangesPreview, type ChangesResult, type CommandEnvelope } from '@shared/wire/commands';
import { CapabilitiesInputSchema, ResolveTimeInputSchema, type Capabilities, type PlanningSettings, type TimeResolution } from '@shared/wire/planning';
import { parseWorkspaceDeltaInput, type WorkspaceDelta, type WorkspaceDeltaInput, type WorkspaceSnapshot } from '@shared/wire/sync';
import { parseEntityKey, parseEntityReadKey, parseLinkKey, type EntityKey, type EntityReadKey, type EntitySnapshot, type EntityVersionResponse, type LinkKey, type LinkSnapshot } from '@shared/wire/versions';
import type { WorkspaceExport } from '@shared/wire/workspaceExport';
import { parseWorkspaceRestoreInput, type WorkspaceRestoreInput, type WorkspaceRestoreResult } from '@shared/wire/workspaceRestore';
import { readAssistantCalendar, type AssistantCalendar } from '../calendar/store';
import { COMMAND_TOOLS } from '../commands';
import { CommandError } from '../domain/commands';
import { getCapabilities, invalidInput, resolveTime } from '../domain/temporalFoundation';
import { FOUNDATION_TOOLS, FoundationInputError } from '../foundation';
import { callReadTool, READ_TOOL_NAMES } from '../reads';
import { applyChangesExec, executeToolVerbSync, pinIntentSync, previewChangesExec, type SyncVerbName } from './commandExecutor';
import { computeNextAlarmMs, materializeDueDutiesSync, type MaterializeSummary } from './dutyScheduler';
import { exportWorkspaceSync, restoreWorkspaceSync } from './exportRestore';
import { pruneRetentionSync, runOAuthOpSync, takeQuickAddQuotaSync, type OAuthRpcRequest, type PruneSummary } from './oauthStore';
import {
  getActionLogSync,
  getAllPreferencesSync,
  getProjectSync,
  getTaskLinksSync,
  getTaskSync,
  listAllLinksSync,
  listAllTasksSync,
  listCommandAuditSinceSync,
  listCommandAuditSync,
  listDutiesSync,
  listDutyInstancesSync,
  listFiltersSync,
  listProjectsSync,
  listReadyTasksSync,
  listRemindersSync,
  listSubtasksSync,
  listTagsSync,
  listTasksSync,
  listTasksWithAncestorsSync,
} from './queryService';
import {
  readEntitySnapshotSync,
  readEntityVersionSync,
  readLinkContextSync,
  readPlanningSettingsSync,
  readReminderContextSync,
} from './readers';
import {
  dispatchDueRemindersSync,
  listReminderFiringsSync,
  listUpcomingRemindersSync,
  nextReminderDueMs,
  snoozeUntil,
  type ReminderDispatchSummary,
  type ReminderFiring,
  type UpcomingReminder,
} from './reminderDispatcher';
import { queryExists } from './db';
import type { SqlDriver } from './sqlDriver';
import { readSyncCursorSync, readWorkspaceDeltaSync, readWorkspaceSnapshotSync } from './syncStore';

/** `next` is the reminder's firing after a snooze, so the Android app can set its alarm without another fetch. */
export type ReminderActionResult = { result: 'acknowledged' | 'snoozed' | 'unchanged'; reason?: string; next?: UpcomingReminder | null };

export const SYNC_VERB_NAMES = new Set<string>(['add_task', 'complete_task', 'defer_task', 'update_task', 'focus_task']);

export class WorkspaceEngine {
  private alarmDirty = false;

  constructor(private readonly driver: SqlDriver, private readonly options: { maintenance?: boolean } = {}) {}

  consumeAlarmDirty(): boolean {
    const dirty = this.alarmDirty;
    this.alarmDirty = false;
    return dirty;
  }

  private isLooseIntent(args: unknown): args is Record<string, unknown> {
    return args !== null && typeof args === 'object' && !Array.isArray(args) && (args as Record<string, unknown>).intent === true;
  }

  private materializeAndTrack(at?: IsoDateTime): MaterializeSummary {
    const summary = materializeDueDutiesSync(this.driver, at);
    if (summary.duties > 0 || summary.instances > 0) this.alarmDirty = true;
    return summary;
  }

  // ── Reads (compatible with ReadStore for reads.ts) ─────────────────────────

  async materializeDueDuties(at?: IsoDateTime): Promise<MaterializeSummary> {
    return this.materializeAndTrack(at);
  }

  /** The next duty occurrence and unhandled reminder firing, separately. */
  nextAlarmParts(): { duty: number | null; reminder: number | null } {
    return { duty: computeNextAlarmMs(this.driver), reminder: nextReminderDueMs(this.driver) };
  }

  /** The earlier of the next duty occurrence and the next unhandled reminder firing. */
  computeNextAlarmMs(parts: { duty: number | null; reminder: number | null } = this.nextAlarmParts()): number | null {
    if (parts.duty === null) return parts.reminder;
    if (parts.reminder === null) return parts.duty;
    return Math.min(parts.duty, parts.reminder);
  }

  // ── OAuth, QuickAdd quota, and retention housekeeping ──────────────────────

  runOAuthOp(req: OAuthRpcRequest): unknown {
    return runOAuthOpSync(this.driver, req);
  }

  takeQuickAddQuota(day: string, limit: number): { allowed: boolean; used: number } {
    return takeQuickAddQuotaSync(this.driver, day, limit);
  }

  pruneRetention(nowMs?: number): PruneSummary {
    return pruneRetentionSync(this.driver, nowMs);
  }

  // ── Reminders ──────────────────────────────────────────────────────────────

  /**
   * A notification button on the Android app's alarm: Done acknowledges the reminder, Snooze delays
   * it ten minutes. Both go through the planner with a deterministic command id fixed by the reminder,
   * due time, and action, so a repeated tap replays the first result. If the reminder was armed again
   * for the same time since (set active after Done, or given its old time back after a snooze), the tap
   * is a new one, and its id also carries the revision it acts on.
   */
  async runReminderAction(reminderId: string, dueAt: string, action: 'done' | 'snooze', now: Date = new Date()): Promise<ReminderActionResult> {
    // Hashed before any read, so nothing can change between reading the reminder and acting on it.
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${reminderId}@${dueAt}:${action}`)));
    const tapId = `c_rem${Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const key = parseEntityReadKey({ entity: 'reminder', id: reminderId });
    if (!key.ok) return { result: 'unchanged', reason: 'reminder_missing' };
    const snapshot = readEntitySnapshotSync(this.driver, key.value);
    if (snapshot.entity !== 'reminder' || snapshot.row === null || snapshot.version === null) {
      return { result: 'unchanged', reason: 'reminder_missing' };
    }
    const reminder = snapshot.row;
    const done = action === 'done' ? 'acknowledged' as const : 'snoozed' as const;
    const tapped = queryExists(this.driver, 'SELECT 1 AS found FROM command_receipts WHERE command_id = ?', tapId);
    const unchanged = (reason: string): ReminderActionResult => tapped ? this.actionResult(done, reminderId, now) : { result: 'unchanged', reason };
    if (reminder.status !== 'active') return unchanged(`reminder_${reminder.status}`);
    const { tasks, planningZone } = readReminderContextSync(this.driver, reminder.task_id);
    const resolution = resolveReminder(reminder, tasks, planningZone);
    if (resolution.state !== 'scheduled' || resolution.dueAt !== dueAt) return unchanged('superseded');
    const commandId = tapped ? `${tapId}_${snapshot.version.revision}` : tapId;
    const command = action === 'done'
      ? { kind: 'reminder.acknowledge', id: reminder.id, expectedRevision: snapshot.version.revision }
      : { kind: 'reminder.snooze', id: reminder.id, expectedRevision: snapshot.version.revision, until: snoozeUntil(now, dueAt) };
    await this.callCommandTool('apply_changes', { contractVersion: 2, commandId, actor: 'user', commands: [command] });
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

  async listReminderFirings(options: Parameters<typeof listReminderFiringsSync>[1]): Promise<ReminderFiring[]> {
    return listReminderFiringsSync(this.driver, options);
  }

  // ── Queries ────────────────────────────────────────────────────────────────

  async getTask(id: string): Promise<Task | null> {
    return getTaskSync(this.driver, id);
  }

  async listTasks(statuses: Task['status'][] = ['pending']): Promise<Task[]> {
    return listTasksSync(this.driver, statuses);
  }

  async listAllTasks(statuses: Task['status'][] = ['pending', 'done']): Promise<Task[]> {
    return listAllTasksSync(this.driver, statuses);
  }

  async listTasksWithAncestors(ids: readonly string[]): Promise<Task[]> {
    return listTasksWithAncestorsSync(this.driver, ids);
  }

  async listSubtasks(parentId: string): Promise<Task[]> {
    return listSubtasksSync(this.driver, parentId);
  }

  async listReadyTasks(projectIds?: ReadonlySet<string>): Promise<Task[]> {
    return listReadyTasksSync(this.driver, projectIds);
  }

  async getProject(id: string): Promise<Project | null> {
    return getProjectSync(this.driver, id);
  }

  async listProjects(status?: Project['status']): Promise<Project[]> {
    return listProjectsSync(this.driver, status);
  }

  async listTags(): Promise<Tag[]> {
    return listTagsSync(this.driver);
  }

  async listFilters(): Promise<SavedFilter[]> {
    return listFiltersSync(this.driver);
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

  async listCommandAuditSince(since: string, limit: number) {
    return listCommandAuditSinceSync(this.driver, since, limit);
  }

  /** Goes up by one each time a restore replaces the workspace. */
  async getEpoch(): Promise<number> {
    return readSyncCursorSync(this.driver).epoch;
  }

  async getPlanningSettings(): Promise<PlanningSettings | null> {
    return readPlanningSettingsSync(this.driver);
  }

  /** The last copy of the owner's calendar, as far as assistants may see it. */
  async getAssistantCalendar(): Promise<AssistantCalendar> {
    return readAssistantCalendar(this.driver);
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

  async previewChanges(input: CommandEnvelope): Promise<ChangesPreview> {
    return previewChangesExec(this.driver, input);
  }

  async applyChanges(input: CommandEnvelope): Promise<ChangesResult> {
    return applyChangesExec(this.driver, input);
  }

  // ── Tool surfaces (Foundation / Command / Read / MCP) ──────────────────────

  async callFoundationTool(name: string, args: unknown, now = new Date().toISOString()): Promise<Capabilities | TimeResolution> {
    switch (name) {
      case 'get_capabilities': {
        const parsed = parseSchema(CapabilitiesInputSchema, args);
        if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
        return getCapabilities(parsed.value.timezone, readPlanningSettingsSync(this.driver), now, {
          atomicStatements: null,
          backgroundEnabled: this.options.maintenance !== true,
        });
      }
      case 'resolve_time': {
        const parsed = parseSchema(ResolveTimeInputSchema, args);
        if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
        const result = resolveTime(parsed.value, readPlanningSettingsSync(this.driver), now);
        if (!result.ok) throw new FoundationInputError(result.error);
        return result.value;
      }
      default:
        throw new Error(`Unknown foundation tool: ${name}`);
    }
  }

  async callCommandTool(name: string, args: unknown, options: { readOnly?: boolean } = {}): Promise<unknown> {
    if (name === 'get_workspace_delta') {
      const input = parseWorkspaceDeltaInput(args);
      if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
      if (input.value.watermark === undefined && !options.readOnly) this.materializeAndTrack();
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
        if (!options.readOnly) this.materializeAndTrack();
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
      const pinnedEnvelope = pinIntentSync(this.driver, args);
      const pinned = parseSchema(CommandEnvelopeSchema, pinnedEnvelope);
      if (!pinned.ok) throw new CommandError(invalidInput(pinned.error), 400);
      return {
        ...(await previewChangesExec(this.driver, pinned.value)),
        pinnedEnvelope,
      };
    }
    const input = parseSchema(CommandEnvelopeSchema, args);
    if (!input.ok) throw new CommandError(invalidInput(input.error), 400);
    if (name === 'preview_changes') return previewChangesExec(this.driver, input.value);
    if (name === 'apply_changes') return applyChangesExec(this.driver, input.value);
    throw new Error(`Unknown command tool: ${name}`);
  }

  async callReadTool(name: string, args: unknown, options: { readOnly?: boolean } = {}): Promise<unknown> {
    return callReadTool(name, args, this, options);
  }

  async callMcpTool(name: string, args: Record<string, unknown>, options: { readOnly?: boolean } = {}): Promise<unknown> {
    if (FOUNDATION_TOOLS.some(tool => tool.name === name)) return this.callFoundationTool(name, args);
    if (COMMAND_TOOLS.some(tool => tool.name === name)) {
      return this.callCommandTool(name, args, { readOnly: options.readOnly });
    }
    if (READ_TOOL_NAMES.includes(name)) return this.callReadTool(name, args, options);
    if (SYNC_VERB_NAMES.has(name)) return executeToolVerbSync(this.driver, name as SyncVerbName, args);
    throw new Error(`Unknown tool: ${name}`);
  }
}
