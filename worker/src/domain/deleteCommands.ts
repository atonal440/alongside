import { parseRevision, type EventInstant } from '@shared/parse';
import { entityStorageKey, type EntitySnapshot } from '@shared/wire/versions';
import { affectedMismatch, type AffectedRow } from '@shared/wire/affected';
import type { CommandEnvelope, ChangesResult } from '@shared/wire/commands';
import type { Plan } from './Op';
import type { DeleteContext } from '../workspace/readers';
import { CommandError, entityCommandConflict, type ChildState, type SubprojectState } from './commands';
import { taskFromRow } from './task';

export const MAX_RESULT_CHANGES = 10_000;

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The sender must have listed exactly the tasks and routines this deletion detaches. */
function refuseUnexpectedMembers(affected: readonly AffectedRow[] | undefined, context: DeleteContext, current: EntitySnapshot): void {
  const mismatch = affectedMismatch(affected, context.members.map(({entity,id,version}) => ({entity,id,revision:version?.revision ?? 0})));
  if (mismatch === null) return;
  const tasks = context.members.filter(member => member.entity === 'task').length;
  throw new CommandError({code:'revision_conflict',path:['commands','0','affected'],
    message:`Deleting this project would leave ${count(tasks, 'task')} and ${count(context.members.length - tasks, 'routine')} without a project; affected must list each with its current revision. ${mismatch.id} is missing, changed or not in the project.`,
    retryable:false,currentEntity:context.members.find(member => member.entity === mismatch.entity && member.id === mismatch.id) ?? current,
    recoveryHint:'Retain deletion intent; list the project\'s current tasks and routines in affected (loose intent fills it in) and submit a new command ID.'});
}

/** `hidden`: the project being deleted is archived or under an archived one. Its routines are paused, or they would restart unasked. */
export function planDeleteCommand(input: CommandEnvelope, context: DeleteContext, children: readonly (ChildState | SubprojectState)[], hash: string, now: EventInstant, options: { maxStatements?: number | null; hidden?: boolean } = { maxStatements: 100 }): {plan:Plan;result:ChangesResult} {
  const command = input.commands[0]!;
  if (command.kind !== 'task.delete' && command.kind !== 'project.delete') throw new Error('Expected deletion command.');
  const {current} = context;
  if (current.id !== command.id || current.entity !== (command.kind === 'task.delete' ? 'task' : 'project')) throw new Error('Deletion identity mismatch.');
  const conflict = entityCommandConflict(input,current); if (conflict) throw conflict;
  if (current.structuralRevision !== command.expectedStructuralRevision) throw new CommandError({code:'structural_conflict',path:['commands','0','expectedStructuralRevision'],message:'Workspace changed since deletion planning.',retryable:false,currentEntity:current,expectedStructuralRevision:command.expectedStructuralRevision,recoveryHint:'Retain deletion intent; inspect the complete affected graph and explicitly rebase with a new command ID.'});
  if (command.kind === 'task.delete' && children.length > 0) throw new CommandError({code:'invalid_transition',path:['commands','0'],message:`This task has ${count(children.length, 'subtask')}.`,retryable:false,currentEntity:current,recoveryHint:'Retain intent; delete or detach the subtasks first (task.parent.set with parent null).'});
  if (command.kind === 'project.delete' && children.length > 0) throw new CommandError({code:'invalid_transition',path:['commands','0'],message:`This project has ${count(children.length, 'subproject')}.`,retryable:false,currentEntity:current,recoveryHint:'Retain intent; delete the subprojects first, or move them out with project.parent.set.'});
  const requiredStatements = 7 + context.affectedCount * (command.kind === 'task.delete' ? 1 : 3);
  if (options.maxStatements !== null && options.maxStatements !== undefined && requiredStatements > options.maxStatements) throw new CommandError({code:'capacity_exceeded',path:['commands'],message:`Atomic deletion requires ${requiredStatements} SQL statements; the limit is ${options.maxStatements}.`,retryable:false,requiredStatements,limit:options.maxStatements,recoveryHint:'Retain deletion intent. Inspect the affected graph and explicitly reduce the scope before resubmitting; this command cannot be split silently.'},413);
  if (context.affectedCount !== context.links.length + context.members.length) throw new Error('Incomplete bounded deletion context.');
  if (command.kind === 'project.delete') refuseUnexpectedMembers(command.affected, context, current);
  const next = (revision: number) => {
    const parsed = parseRevision(revision+1);
    if (!parsed.ok) throw new CommandError({code:'revision_exhausted',path:['commands','0','expectedRevision'],message:'An affected revision reached its supported limit.',retryable:false,recoveryHint:'Contact the administrator; do not reset any revision.'});
    return parsed.value;
  };
  const advances = context.affectedCount+1;
  const aggregate = parseRevision(current.structuralRevision+advances);
  if (!aggregate.ok) throw new CommandError({code:'revision_exhausted',path:['commands','0','expectedStructuralRevision'],message:'Workspace revision cannot cover this deletion.',retryable:false,recoveryHint:'Contact the administrator; do not reset the revision.'});
  const changes: ChangesResult['changes'] = [];
  if (current.entity === 'task' && current.row !== null && current.version !== null) changes.push({entity:'task',id:current.id,before:{row:current.row,revision:current.version.revision},after:{deleted:true,revision:next(current.version.revision)}});
  else if (current.entity === 'project' && current.row !== null && current.version !== null) changes.push({entity:'project',id:current.id,before:{row:current.row,revision:current.version.revision},after:{deleted:true,revision:next(current.version.revision)}});
  else throw new Error('Deletion target disappeared.');
  const mutations: Plan['ops'] = [];
  for (const link of context.links) {
    if (link.row === null || link.version === null) throw new Error('Cascade link disappeared.');
    changes.push({entity:'link',id:entityStorageKey(link.key),before:{row:link.row,revision:link.version.revision},after:{deleted:true,revision:next(link.version.revision)}});
  }
  for (const member of context.members) {
    if (member.row === null || member.version === null || member.row.project_id !== current.id) throw new Error('Deletion member mismatch.');
    // updated_at stays: it is when the member itself last changed, and for a done task when it was finished.
    const { revision } = member.version;
    if (member.entity === 'task') {
      const after = {...member.row,project_id:null};
      if (!taskFromRow(after).ok) throw new Error('Invalid detached task.');
      changes.push({entity:'task',id:member.id,before:{row:member.row,revision},after:{row:after,revision:next(revision)}});
      mutations.push({kind:'task.replace',row:after});
    } else {
      // Not checked as a series: one the scheduler already skips as unreadable must not keep its project alive.
      const after = {...member.row,project_id:null,...(options.hidden && member.row.status === 'active' ? {status:'paused' as const} : {})};
      changes.push({entity:'duty',id:member.id,before:{row:member.row,revision},after:{row:after,revision:next(revision)}});
      mutations.push({kind:'duty.replace',row:after});
    }
  }
  mutations.push(command.kind === 'task.delete' ? {kind:'task.delete',id:command.id} : {kind:'project.delete_empty',id:command.id});
  if (changes.length > MAX_RESULT_CHANGES) {
    throw new CommandError({
      code: 'capacity_exceeded',
      path: ['commands'],
      message: `Atomic delete produces ${changes.length} changes; the receipt limit is ${MAX_RESULT_CHANGES}.`,
      retryable: false,
      requiredStatements: changes.length,
      limit: MAX_RESULT_CHANGES,
      recoveryHint: 'Retain deletion intent. Reduce the affected graph before resubmitting; this command exceeds the receipt schema limit.',
    }, 413);
  }
  const result:ChangesResult = {contractVersion:2,commandId:input.commandId,payloadHash:hash,serverNow:now,applied:true,changes,warnings:[],refs:{}};
  return {result,plan:{assertions:[{kind:'entity.revision',key:current.entity === 'task' ? {entity:'task',id:current.id} : {entity:'project',id:current.id},expected:command.expectedRevision},{kind:'workspace.structural_revision',expected:command.expectedStructuralRevision}],ops:[{kind:'receipt.insert',result},...mutations,{kind:'command.audit',commandId:input.commandId,actor:input.actor,reason:input.reason??null,result}]}};
}
