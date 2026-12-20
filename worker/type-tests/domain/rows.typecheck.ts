// Type-level fixtures verifying branded row types and cross-entity ID safety.
// Each @ts-expect-error line must produce exactly one TS error.
import type { ProjectId, TaskId } from '@shared/parse';
import type { Duty, Reminder, Task } from '@shared/types';

declare const projectId: ProjectId;
declare const taskId: TaskId;
declare const expectTaskId: (id: TaskId) => void;

// ── Raw strings are rejected for branded row fields ───────────────────────────

// @ts-expect-error raw string is not assignable to Task['id']
const _badTaskId: Task['id'] = 't_abc01';
// @ts-expect-error raw string is not assignable to Task['project_id']
const _badProjectId: Task['project_id'] = 'p_abc01';
// @ts-expect-error raw string is not assignable to Task['available_from']
const _badAvailableFrom: Task['available_from'] = '2026-10-01';
// @ts-expect-error raw string is not assignable to Task['notes']
const _badNotes: Task['notes'] = 'plain note';
// @ts-expect-error raw string is not assignable to Duty['rrule']
const _badRrule: Duty['rrule'] = 'FREQ=DAILY';
// @ts-expect-error raw string is not assignable to Reminder['trigger_json']
const _badTriggerJson: Reminder['trigger_json'] = '{"kind":"at","at":"2026-10-01T09:00:00Z"}';

// ── Cross-entity IDs are incompatible ─────────────────────────────────────────

expectTaskId(taskId);
// @ts-expect-error ProjectId is not assignable to TaskId
expectTaskId(projectId);

void [_badTaskId, _badProjectId, _badAvailableFrom, _badNotes, _badRrule, _badTriggerJson];
