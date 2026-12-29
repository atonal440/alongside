import type { ActionLog, Duty, Project, Reminder, SavedFilter, Tag, Task, TaskLink } from '@shared/types';
import type { LinkType, ProjectId, TaskId } from '../parse';
import type { PreferenceEntry } from './preference';
import type { CommandId, EventInstant, IsoDateTime, Revision } from '@shared/parse';
import type { ChangesResult } from '@shared/wire/commands';
import type { ReceiptTool } from '@shared/wire/receipts';
import type { PlanningSettings } from '@shared/wire/planning';
import type { EntityKey } from '@shared/wire/versions';

export type TaskRow = Task;
export type ProjectRow = Project;
export type TaskLinkRow = TaskLink;
export type ActionLogRow = ActionLog;
export type DutyRow = Duty;
export type ReminderRow = Reminder;

export type PreCheck =
  | { kind: 'task.exists'; id: TaskId }
  | { kind: 'project.exists'; id: ProjectId }
  | { kind: 'duty.exists'; id: Duty['id'] }
  | { kind: 'tag.exists'; id: Tag['id'] }
  /** No subtask of this task is pending. */
  | { kind: 'task.no_open_children'; id: TaskId }
  /** The task has no parent and no subtasks, so it may change project on its own. */
  | { kind: 'task.unattached'; id: TaskId }
  | { kind: 'link.blocks_acyclic'; from: TaskId; to: TaskId }
  | { kind: 'planning.revision'; expected: Revision | null }
  /** The preference's sync revision; null means no live row. */
  | { kind: 'preference.revision'; key: string; expected: Revision | null }
  | { kind: 'entity.revision'; key: EntityKey; expected: Revision | null }
  | { kind: 'workspace.structural_revision'; expected: Revision }
  | { kind: 'sync.cursor'; epoch: number; sequence: number }
  | { kind: 'custom'; description: string };

export type Op =
  | { kind: 'task.insert'; row: TaskRow }
  /** A routine's step. Does nothing when its parent was not made, because that occurrence already had a task. */
  | { kind: 'task.insert_step'; row: TaskRow }
  | { kind: 'task.replace'; row: TaskRow }
  | { kind: 'task.complete'; id: TaskId; completedAt: IsoDateTime }
  | { kind: 'task.delete'; id: TaskId }
  | { kind: 'duty.insert'; row: DutyRow }
  | { kind: 'duty.replace'; row: DutyRow }
  /** Marks the duty ended and clears `next_occurrence_at` only if it is still active. */
  | { kind: 'duty.end_if_active'; id: Duty['id']; updatedAt: IsoDateTime }
  | { kind: 'reminder.insert'; row: ReminderRow }
  | { kind: 'reminder.replace'; row: ReminderRow }
  | { kind: 'duty.update_cursor'; id: Duty['id']; lastSpawnedAt: IsoDateTime; nextOccurrenceAt: IsoDateTime | null; updatedAt: IsoDateTime }
  | { kind: 'project.insert'; row: ProjectRow }
  | { kind: 'project.replace'; row: ProjectRow }
  | { kind: 'project.delete'; id: ProjectId }
  | { kind: 'project.delete_empty'; id: ProjectId }
  | { kind: 'tag.insert'; row: Tag }
  | { kind: 'tag.replace'; row: Tag }
  | { kind: 'tag.delete'; id: Tag['id'] }
  | { kind: 'link.insert'; row: TaskLinkRow }
  | { kind: 'link.delete'; from: TaskId; to: TaskId; linkType: LinkType }
  | { kind: 'pref.upsert'; entry: PreferenceEntry }
  | { kind: 'planning.replace'; settings: PlanningSettings; now: EventInstant }
  | { kind: 'receipt.insert'; result: ChangesResult; stored?: { tool: ReceiptTool; response: unknown } }
  /** A no-op tool call: records the command ID and the response, with no entity change. */
  | { kind: 'receipt.insert_noop'; commandId: CommandId; payloadHash: string; serverNow: EventInstant; tool: ReceiptTool; response: unknown }
  | { kind: 'command.audit'; commandId: CommandId; actor: 'user' | 'llm' | 'import'; reason: string | null; result: ChangesResult }
  | { kind: 'graph.assert_acyclic'; from: TaskId; to: TaskId }
  // Version 2 restore: whole-workspace replacement that preserves every portable column.
  | { kind: 'sync.epoch_advance' }
  | { kind: 'workspace.wipe' }
  | { kind: 'duty.restore'; row: Duty }
  | { kind: 'reminder.restore'; row: ReminderRow }
  | { kind: 'task.restore'; row: TaskRow }
  | { kind: 'tag.restore'; row: Tag }
  | { kind: 'filter.insert'; row: SavedFilter }
  | { kind: 'filter.replace'; row: SavedFilter }
  | { kind: 'filter.delete'; id: SavedFilter['id'] }
  | { kind: 'filter.restore'; row: SavedFilter }
  | { kind: 'pref.restore'; key: string; value: string }
  | { kind: 'log.restore'; entry: ActionLogRow };

export interface Plan {
  ops: Op[];
  assertions: PreCheck[];
}

export function emptyPlan(): Plan {
  return { ops: [], assertions: [] };
}
