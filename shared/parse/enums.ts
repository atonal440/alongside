import * as v from 'valibot';
import type { Result } from '../result';
import { parseSchema, type ValidationError } from './primitives';

export const TASK_STATUSES = ['pending', 'done'] as const;
export const TASK_TYPES = ['action', 'plan'] as const;
export const DEFER_KINDS = ['none', 'until', 'someday'] as const;
export const LINK_TYPES = ['blocks', 'related'] as const;
export const PROJECT_STATUSES = ['active', 'archived'] as const;
export const PRIORITIES = ['none', 'low', 'normal', 'high', 'urgent'] as const;

export const TOOL_NAMES = [
  'start_session',
  'show_tasks',
  'show_project',
  'list_projects',
  'list_tasks',
  'get_ready_tasks',
  'add_task',
  'complete_task',
  'defer_task',
  'update_task',
  'reopen_task',
  'focus_task',
  'delete_task',
  'create_project',
  'update_project',
  'delete_project',
  'get_project_context',
  'link_tasks',
  'unlink_tasks',
  'update_preference',
  'get_action_log',
] as const;

/** Tool names retired from `tools/list` whose action-log rows must stay readable. */
export const RETIRED_TOOL_NAMES = ['snooze_task'] as const;

/**
 * Command kinds `action_log.tool_name` may hold. A kind is listed before the worker accepts it, so that
 * every client can read its log rows by the time the first one is written.
 */
export const COMMAND_KINDS = [
  'planning.set', 'preference.set',
  'project.create', 'project.content.set', 'project.archive', 'project.reopen', 'project.parent.set', 'project.delete',
  'task.create', 'task.content.set', 'task.focus.set', 'task.defer.set', 'task.reopen', 'task.complete',
  'task.project.set', 'task.parent.set', 'task.type.set', 'task.legacy-schedule.set', 'task.due.set', 'task.dates.set', 'task.priority.set', 'task.estimate.set', 'task.tags.set', 'task.delete',
  'duty.create', 'duty.content.set', 'duty.status.set', 'duty.next.set', 'duty.occurrence.start',
  'reminder.create', 'reminder.content.set', 'reminder.trigger.set', 'reminder.status.set', 'reminder.snooze', 'reminder.acknowledge',
  'link.add', 'link.remove',
  'tag.create', 'tag.content.set', 'tag.delete',
  'filter.create', 'filter.content.set', 'filter.delete',
] as const;

export const USER_PREFERENCE_KEYS = [
  'sort_by',
  'urgency_visibility',
  'kickoff_nudge',
  'session_log',
  'interruption_style',
  'planning_prompt',
] as const;

export const INTERNAL_PREFERENCE_KEYS = ['last_session_at'] as const;
export const PREFERENCE_KEYS = [...USER_PREFERENCE_KEYS, ...INTERNAL_PREFERENCE_KEYS] as const;

export type PendingTaskStatus = 'pending';
export type DoneTaskStatus = 'done';
export type TaskStatus = PendingTaskStatus | DoneTaskStatus;
export type TaskType = (typeof TASK_TYPES)[number];
export type DeferKind = (typeof DEFER_KINDS)[number];
export type LinkType = (typeof LINK_TYPES)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type ToolName = (typeof TOOL_NAMES)[number];
export type UserPreferenceKey = (typeof USER_PREFERENCE_KEYS)[number];
export type InternalPreferenceKey = (typeof INTERNAL_PREFERENCE_KEYS)[number];
export type PreferenceKey = UserPreferenceKey | InternalPreferenceKey;

export const TaskStatusSchema = v.picklist(TASK_STATUSES);

export const PendingTaskStatusSchema = v.literal('pending');

export const DoneTaskStatusSchema = v.literal('done');

export const TaskTypeSchema = v.picklist(TASK_TYPES);

export const DeferKindSchema = v.picklist(DEFER_KINDS);

export const LinkTypeSchema = v.picklist(LINK_TYPES);

export const ProjectStatusSchema = v.picklist(PROJECT_STATUSES);

export const PrioritySchema = v.picklist(PRIORITIES);

export const ToolNameSchema = v.picklist(TOOL_NAMES);

/**
 * Everything an `action_log.tool_name` may hold when read back: current tool names, retired names
 * and command kinds. Readers (PWA sync, restore) accept the union before the worker writes the
 * newer values; writers of legacy rows still use `ToolNameSchema`.
 */
export const ActionNameSchema = v.union([ToolNameSchema, v.picklist(RETIRED_TOOL_NAMES), v.picklist(COMMAND_KINDS)]);
export type ActionName = v.InferOutput<typeof ActionNameSchema>;

export const UserPreferenceKeySchema = v.picklist(USER_PREFERENCE_KEYS);

export const InternalPreferenceKeySchema = v.picklist(INTERNAL_PREFERENCE_KEYS);

export const PreferenceKeySchema = v.picklist(PREFERENCE_KEYS);

export function parseTaskStatus(input: unknown): Result<TaskStatus, ValidationError[]> {
  return parseSchema(TaskStatusSchema, input);
}

export function parseTaskType(input: unknown): Result<TaskType, ValidationError[]> {
  return parseSchema(TaskTypeSchema, input);
}

export function parseDeferKind(input: unknown): Result<DeferKind, ValidationError[]> {
  return parseSchema(DeferKindSchema, input);
}

export function parseLinkType(input: unknown): Result<LinkType, ValidationError[]> {
  return parseSchema(LinkTypeSchema, input);
}

export function parseProjectStatus(input: unknown): Result<ProjectStatus, ValidationError[]> {
  return parseSchema(ProjectStatusSchema, input);
}

export function parseToolName(input: unknown): Result<ToolName, ValidationError[]> {
  return parseSchema(ToolNameSchema, input);
}

export function parseUserPreferenceKey(input: unknown): Result<UserPreferenceKey, ValidationError[]> {
  return parseSchema(UserPreferenceKeySchema, input);
}

export function parsePreferenceKey(input: unknown): Result<PreferenceKey, ValidationError[]> {
  return parseSchema(PreferenceKeySchema, input);
}
