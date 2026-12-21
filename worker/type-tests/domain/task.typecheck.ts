import type { IsoDateTime } from '@shared/parse';
import type { EndedDutyDomain } from '@shared/domain/duty';
import type { ReminderDomain } from '@shared/domain/reminder';
import { completeTaskPlan } from '../../src/domain/ops/task';
import type { DoneTaskDomain } from '../../src/domain/task';
// @ts-expect-error Partial<Row> patch types were removed from Op.ts.
import type { TaskRowPatch } from '../../src/domain/Op';

declare const completedAt: IsoDateTime;
declare const doneTask: DoneTaskDomain;
declare const endedDuty: EndedDutyDomain;
declare const reminder: ReminderDomain;
declare const _removedPatch: TaskRowPatch;

const _endedNext: null = endedDuty.nextOccurrenceAt;
void _endedNext;
void _removedPatch;

if (reminder.target.kind === 'standalone') {
  const _title: string = reminder.target.title;
  const _kind: 'at' = reminder.target.trigger.kind;
  void _title;
  void _kind;
}

// @ts-expect-error completeTaskPlan only accepts pending tasks.
completeTaskPlan(doneTask, { completedAt });
