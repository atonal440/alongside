import { DUTY_DAYS_MAX, DUTY_STEP_NOTES_MAX, DUTY_STEP_TITLE_MAX, DUTY_STEPS_MAX } from '@shared/dutyTemplate';
import { PREFERENCE_KEYS, PRIORITIES } from '@shared/parse';
import { QUERY_GROUPS, QUERY_IDS_MAX, QUERY_KINDS, QUERY_SHOW, QUERY_SORTS, QUERY_TEXT_MAX, QUERY_WHEN, TASK_QUERY_VERSION } from '@shared/taskQuery';
import { ESTIMATE_MINUTES_MAX, FILTER_TITLE_MAX, TAG_TITLE_MAX, TASK_TAGS_MAX } from '@shared/wire/rows';
import { CommandError } from './domain/commands';
import { invalidInput } from './domain/temporalFoundation';
import { readJson } from './parse/request';
import type { WorkspaceClient } from './workspace/doBackend';

const envelope = {
  type: 'object', additionalProperties: false,
  properties: {
    contractVersion: { const: 2 }, commandId: { type: 'string', pattern: '^c_[0-9A-Za-z_-]{5,64}$' },
    actor: { enum: ['user', 'llm', 'import'] }, reason: { type: 'string', maxLength: 1000 },
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991, description: 'Required for mixed batches of 2–100 commands. Graph commands share this base revision. Forbidden for standalone commands. Settings remain standalone. Lifecycle commands include their cascade/detachment effects and may not overlap other written identities.' },
    commands: { type: 'array', minItems: 1, maxItems: 100, items: {
      type: 'object', additionalProperties: false,
      properties: {
        kind: { const: 'planning.set' }, expectedRevision: { type: ['integer', 'null'], minimum: 0, maximum: 9007199254740991 },
        values: { type: 'object', additionalProperties: false, properties: {
          timezone: { type: 'string', description: 'Canonical IANA timezone or UTC; never inferred from the host.' },
          bufferMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
          workingHours: { type: 'array', maxItems: 28, items: {
            type: 'object', additionalProperties: false,
            properties: { weekday: { type: 'integer', minimum: 1, maximum: 7, description: 'Monday=1, Sunday=7.' }, start: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, end: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' } },
            required: ['weekday', 'start', 'end'],
          } },
        }, required: ['timezone', 'bufferMinutes', 'workingHours'] },
      }, required: ['kind', 'expectedRevision', 'values'],
    } },
  }, required: ['contractVersion', 'commandId', 'actor', 'commands'],
};
const nullableText = (maxLength: number) => ({ type: ['string', 'null'], maxLength });
const projectText = { title: { type: 'string', minLength: 1, maxLength: 200 } };
const creationProperties = { ...projectText, notes: nullableText(10000), kickoffNote: nullableText(2000) };
const pinSchema = (entity: 'task' | 'project') => ({ oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, properties: {
  id: { type: 'string', pattern: entity === 'task' ? '^t_[0-9A-Za-z_-]{5,64}$' : '^p_[0-9A-Za-z_-]{5,64}$' }, expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
}, required: ['id', 'expectedRevision'] }] });
const positionSchema = { type: ['number', 'null'], description: 'Sort key among siblings, ascending; null sorts after positioned siblings, oldest first.' };
const projectParentSchema = { ...pinSchema('project'), description: 'The project this one sits under; null makes it top level. Projects nest at most 5 levels deep and cannot loop.' };
const creationCommandSchema = (entity: 'task' | 'project') => ({
  type: 'object', additionalProperties: false, properties: {
    kind: { const: `${entity}.create` }, id: { type: 'string', pattern: entity === 'task' ? '^t_[0-9A-Za-z_-]{5,64}$' : '^p_[0-9A-Za-z_-]{5,64}$' },
    clientRef: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    expectedRevision: { type: 'null' }, expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    values: { type: 'object', additionalProperties: false,
      properties: entity === 'project' ? { ...projectText, parent: projectParentSchema, position: positionSchema } : { ...creationProperties,
        taskType: { enum: ['action', 'plan'] },
        project: pinSchema('project'),
        parent: { ...pinSchema('task'), description: 'Makes this a step of that task, in the same project: leave project null. Omit or null for a top-level task.' },
        position: positionSchema,
      }, required: entity === 'project' ? ['title'] : ['title', 'notes', 'kickoffNote', 'taskType', 'project'],
    },
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'values'],
});
const contentCommandSchema = (entity: 'task' | 'project') => ({
  type: 'object', additionalProperties: false, properties: {
    kind: { const: `${entity}.content.set` }, id: { type: 'string', pattern: entity === 'task' ? '^t_[0-9A-Za-z_-]{5,64}$' : '^p_[0-9A-Za-z_-]{5,64}$' },
    expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    values: { type: 'object', additionalProperties: false,
      properties: entity === 'project' ? projectText : { ...creationProperties, sessionLog: nullableText(10000) },
      required: entity === 'project' ? ['title'] : ['title', 'notes', 'kickoffNote', 'sessionLog'],
    },
  }, required: ['kind', 'id', 'expectedRevision', 'values'],
});
const stateCommandSchema = (kind: string, field?: string, schema?: object) => ({
  type: 'object', additionalProperties: false, properties: {
    kind: { const: kind }, id: { type: 'string', pattern: kind.startsWith('task.') ? '^t_[0-9A-Za-z_-]{5,64}$' : '^p_[0-9A-Za-z_-]{5,64}$' },
    expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 }, ...(field ? { [field]: schema } : {}),
  }, required: ['kind', 'id', 'expectedRevision', ...(field ? [field] : [])],
});
const stateSchemas = [
  stateCommandSchema('task.focus.set', 'focusedUntil', { type: ['string', 'null'], format: 'date-time', description: 'Explicit instant with offset; normalized to minute UTC in years 0100–9999. Non-null focus clears deferral. Null only clears focus.' }),
  stateCommandSchema('task.defer.set', 'defer', { oneOf: [
    ...['none', 'someday'].map(kind => ({ type: 'object', additionalProperties: false, properties: { kind: { const: kind } }, required: ['kind'] })),
    { type: 'object', additionalProperties: false, properties: { kind: { const: 'until' }, until: { type: 'string', format: 'date-time', description: 'Explicit instant; normalized UTC year must be 0100–9999.' } }, required: ['kind', 'until'] },
  ] }),
  stateCommandSchema('task.reopen'), stateCommandSchema('project.archive'), stateCommandSchema('project.reopen'),
];
const completionSchema = {
  type: 'object', additionalProperties: false, properties: {
    kind: { const: 'task.complete' }, id: { type: 'string', pattern: '^t_[0-9A-Za-z_-]{5,64}$' },
    expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    successor: { type: 'null' },
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision'],
};
const temporalPointSchema = { oneOf: [
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'date' }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Real local calendar date YYYY-MM-DD.' }, timezone: { type: 'string', description: 'IANA zone, e.g. America/Los_Angeles.' } }, required: ['kind', 'date', 'timezone'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'instant' }, at: { type: 'string', format: 'date-time', description: 'Instant with offset or Z; normalized to minute UTC.' }, timezone: { type: 'string', description: 'IANA zone the instant is meant in.' } }, required: ['kind', 'at', 'timezone'] },
] };
const taskDatesSchema = stateCommandSchema('task.dates.set', 'values', { type: 'object', additionalProperties: false, properties: {
  availableFrom: { oneOf: [{ type: 'null' }, temporalPointSchema], description: 'Earliest permitted start, independent of deferral. A date opens at the start of that local day. Null clears it.' },
  deadline: { oneOf: [{ type: 'null' }, temporalPointSchema], description: 'Hard completion boundary, distinct from the target (dueDate in task.due.set). A date deadline allows completion throughout that local day; a timed one until that instant. Null clears it.' },
}, required: ['availableFrom', 'deadline'] });
const affectedSchema = (rows: string, entities: string[]) => ({ type: 'array', description: `${rows}, finished ones too, with its current revision. Loose intent fills this in.`, items: {
  type: 'object', additionalProperties: false, properties: { entity: { enum: entities }, id: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 } },
  required: ['entity', 'id', 'expectedRevision'],
} });
const taskFieldSchemas = [
  { ...stateCommandSchema('task.project.set'), description: 'Moves a task, with its subtasks at every level, to a project or out of one. A subtask itself stays in its parent\'s project.', properties: { ...stateCommandSchema('task.project.set').properties,
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    project: pinSchema('project'),
    affected: affectedSchema('Every subtask of the task, at every level', ['task']),
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'project'] },
  { ...stateCommandSchema('task.parent.set'), properties: { ...stateCommandSchema('task.parent.set').properties,
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    parent: { ...pinSchema('task'), description: 'The parent task, in the same project as this task; null makes it top level. Chains are at most 32 deep and cannot loop.' },
    position: positionSchema,
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'parent', 'position'] },
  { ...stateCommandSchema('project.parent.set'), description: 'Moves a project, with its subprojects, or reorders it among its siblings.', properties: { ...stateCommandSchema('project.parent.set').properties,
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 }, parent: projectParentSchema, position: positionSchema,
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'parent', 'position'] },
  stateCommandSchema('task.type.set', 'taskType', { enum: ['action', 'plan'] }),
  stateCommandSchema('task.due.set', 'values', { type: 'object', additionalProperties: false, properties: {
    dueDate: { type: ['string', 'null'], description: 'The target: when to aim to finish. Calendar date (all-day) or offset instant, normalized to minute UTC in years 0100–9999. Not a hard deadline: use task.dates.set for that. Null clears it.' },
    dueAllDay: { type: ['boolean', 'null'], description: 'Whether dueDate is all-day (a bare date, stored at noon UTC) or a timed target. Null when clearing dueDate.' },
  }, required: ['dueDate', 'dueAllDay'] }),
  taskDatesSchema,
];
const dutyId = { type: 'string', pattern: '^d_[0-9A-Za-z_-]{5,64}$' };
const revisionSchema = { type: 'integer', minimum: 0, maximum: 9007199254740991 };
const tagId = { type: 'string', pattern: '^g_[0-9A-Za-z_-]{5,64}$' };
const prioritySchema = { enum: [...PRIORITIES], description: 'How much it matters, separate from its dates; "none" means not judged.' };
const estimateSchema = { type: ['integer', 'null'], minimum: 1, maximum: ESTIMATE_MINUTES_MAX, description: 'How long it should take, in minutes. Null clears it.' };
const tagIdsSchema = { type: 'array', maxItems: TASK_TAGS_MAX, uniqueItems: true, items: tagId, description: 'The whole set of tags; every tag must exist. [] clears it.' };
const dutyContentProperties = { ...creationProperties,
  taskType: { enum: ['action', 'plan'] },
  project: pinSchema('project'),
  catchUp: { enum: ['next', 'all'], description: 'After a long gap: "next" creates only the newest missed occurrence (older open ones stay), "all" creates the backlog oldest first, 50 per run.' },
  priority: prioritySchema, estimateMinutes: estimateSchema, tagIds: tagIdsSchema,
  steps: { type: 'array', maxItems: DUTY_STEPS_MAX, description: 'The whole list of steps, in order. Each occurrence makes its task with these as subtasks. [] clears it; left out, an existing list is kept.', items: {
    type: 'object', additionalProperties: false, required: ['title', 'notes', 'estimateMinutes', 'dayOffset'], properties: {
      title: { type: 'string', minLength: 1, maxLength: DUTY_STEP_TITLE_MAX }, notes: { type: ['string', 'null'], maxLength: DUTY_STEP_NOTES_MAX }, estimateMinutes: estimateSchema,
      dayOffset: { type: ['integer', 'null'], minimum: -DUTY_DAYS_MAX, maximum: DUTY_DAYS_MAX, description: 'The step\'s day, counted from the occurrence: -4 is four days before, 2 is two days after, null has no date. The task appears in time for its earliest step and is due with its last.' },
    } } },
  leadDays: { type: 'integer', minimum: 0, maximum: DUTY_DAYS_MAX, description: 'Days before each occurrence that its task appears, if its steps do not need it sooner. 0 is on time.' },
};
const dutyContentRequired = ['title', 'notes', 'kickoffNote', 'taskType', 'project', 'catchUp'];
const dutySchemas = [
  { type: 'object', additionalProperties: false, properties: {
    kind: { const: 'duty.create' }, id: dutyId, clientRef: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    expectedRevision: { type: 'null' }, expectedStructuralRevision: revisionSchema,
    values: { type: 'object', additionalProperties: false, properties: { ...dutyContentProperties, schedule: { type: 'object', additionalProperties: false, properties: {
      rrule: { type: 'string', description: 'RFC 5545 rule without DTSTART: FREQ DAILY|WEEKLY|MONTHLY|YEARLY with INTERVAL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS, BYHOUR, BYMINUTE, WKST, and COUNT or UNTIL; HOURLY and MINUTELY take only INTERVAL (and COUNT or UNTIL). Example: FREQ=WEEKLY;BYDAY=MO,TH.' },
      dtstart: { type: 'string', format: 'date-time', description: 'First instant the rule may occur; normalized to minute UTC. Its wall-clock time in timezone is the time of day every occurrence keeps.' },
      timezone: { type: ['string', 'null'], description: 'IANA zone the rule is expanded in, so a 09:00 series stays at 09:00 across daylight-saving changes. Null behaves as UTC. Immutable: to reschedule or re-zone, end the duty and create another.' },
    }, required: ['rrule', 'dtstart', 'timezone'] } }, required: [...dutyContentRequired, 'schedule'] },
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'values'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'duty.content.set' }, id: dutyId, expectedRevision: revisionSchema,
    values: { type: 'object', additionalProperties: false, properties: dutyContentProperties, required: dutyContentRequired } },
    required: ['kind', 'id', 'expectedRevision', 'values'], description: 'Changes the template future occurrences copy; tasks already generated are untouched. The schedule cannot change.' },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'duty.status.set' }, id: dutyId, expectedRevision: revisionSchema,
    status: { enum: ['active', 'paused', 'ended'], description: 'paused stops generation and active resumes it under the catch-up policy; ended is final (no next occurrence). Generated tasks are kept.' } },
    required: ['kind', 'id', 'expectedRevision', 'status'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'duty.next.set' }, id: dutyId, expectedRevision: revisionSchema,
    notBefore: { type: 'string', format: 'date-time', description: 'The next occurrence becomes the first one at or after this instant. An instant just after next_occurrence_at skips one, a later one skips until then, and the instant of a skipped occurrence that is still to come brings it back.' } },
    required: ['kind', 'id', 'expectedRevision', 'notBefore'], description: 'Skips occurrences that have no task yet, or undoes that. Works on active and paused duties. A task that already exists is untouched: delete it with task.delete to skip that one, and it will not come back unless the duty is moved back to before it.' },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'duty.occurrence.start' }, id: dutyId, expectedRevision: revisionSchema,
    occurrenceAt: { type: 'string', format: 'date-time', description: 'The duty\'s current next_occurrence_at. Loose intent fills this in.' },
    taskId: { type: 'string', pattern: '^t_[0-9A-Za-z_-]{5,64}$', description: 'A new ID for the task. Loose intent mints it.' } },
    required: ['kind', 'id', 'expectedRevision', 'occurrenceAt', 'taskId'], description: 'Makes the task of the next occurrence now instead of on its date, which stays its due date. The series moves on to the one after.' },
];
const tagValuesSchema = { type: 'object', additionalProperties: false, properties: {
  title: { type: 'string', minLength: 1, maxLength: TAG_TITLE_MAX, description: 'Unique without regard to case, and written without a leading @.' },
  position: { type: ['number', 'null'], description: 'Sort key, ascending; null sorts after positioned tags, by name.' },
}, required: ['title', 'position'] };
const taskTagSchemas = ([['task.priority.set', 'priority', prioritySchema], ['task.estimate.set', 'estimateMinutes', estimateSchema], ['task.tags.set', 'tagIds', tagIdsSchema]] as const)
  .map(([kind, field, schema]) => stateCommandSchema(kind, field, schema));
const tagSchemas = [
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'tag.create' }, id: tagId, clientRef: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    expectedRevision: { type: 'null' }, expectedStructuralRevision: revisionSchema, values: tagValuesSchema },
    required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'values'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'tag.content.set' }, id: tagId, expectedRevision: revisionSchema, values: tagValuesSchema },
    required: ['kind', 'id', 'expectedRevision', 'values'], description: 'Renames or reorders a tag. Tasks keep it.' },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'tag.delete' }, id: tagId, expectedRevision: revisionSchema, expectedStructuralRevision: revisionSchema,
    affected: { type: 'array', description: 'Every task and duty that carries the tag, each with its current revision. Loose intent fills this in.', items: { type: 'object', additionalProperties: false,
      properties: { entity: { enum: ['task', 'duty'] }, id: { type: 'string' }, expectedRevision: revisionSchema }, required: ['entity', 'id', 'expectedRevision'] } } },
    required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision'], description: 'Deletes a tag and takes it off everything that carries it. Tasks are kept. Standalone only.' },
];
const reminderId = { type: 'string', pattern: '^r_[0-9A-Za-z_-]{5,64}$' };
const reminderContentProperties = {
  title: { type: ['string', 'null'], maxLength: 200, description: 'What the notification says. Null shows the task title.' },
  notes: { type: ['string', 'null'], maxLength: 2000 },
};
const reminderTimingProperties = {
  trigger: { oneOf: [
    { type: 'object', additionalProperties: false, properties: { kind: { const: 'at' }, at: { type: 'string', format: 'date-time', description: 'Fixed instant with offset or Z; normalized to minute UTC.' } }, required: ['kind', 'at'] },
    { type: 'object', additionalProperties: false, description: 'Relative to one of the task\'s dates; it moves when the date moves and waits while the date is unset. target is the due date; availability and deadline include inherited ones from parent tasks.', properties: {
      kind: { const: 'task_date' }, role: { enum: ['available_from', 'target', 'deadline'] },
      offset: { oneOf: [
        { type: 'object', additionalProperties: false, properties: { kind: { const: 'elapsed_minutes' }, minutes: { type: 'integer', minimum: -525600, maximum: 525600, description: 'Minutes from the date boundary; negative is before. A bare date\'s boundary is the start of the day for availability and the end of the day for target and deadline.' } }, required: ['kind', 'minutes'] },
        { type: 'object', additionalProperties: false, properties: { kind: { const: 'calendar_days' }, days: { type: 'integer', minimum: -3660, maximum: 3660 }, localTime: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'HH:MM on the shifted local date, in the date\'s zone (the planning zone for an all-day target).' } }, required: ['kind', 'days', 'localTime'] },
      ] },
    }, required: ['kind', 'role', 'offset'] },
  ] },
  pastDue: { enum: ['send_now', 'inbox_only', 'skip'], description: 'What happens if the time has already passed when the reminder is armed: notify now, only list it in the inbox, or skip that firing.' },
  expiresAfterMinutes: { type: 'integer', minimum: 1, maximum: 10080, description: 'How long after the due time an undelivered firing may still be sent; then it is recorded as missed. Default 1440.' },
};
const reminderSchemas = [
  { type: 'object', additionalProperties: false, description: 'Creates a reminder on a task. It is never made implicitly. Every reminder belongs to a task, which tapping its notification opens.', properties: {
    kind: { const: 'reminder.create' }, id: reminderId, clientRef: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    expectedRevision: { type: 'null' }, expectedStructuralRevision: revisionSchema,
    values: { type: 'object', additionalProperties: false, properties: { ...reminderContentProperties, ...reminderTimingProperties,
      taskId: { type: 'string', pattern: '^t_[0-9A-Za-z_-]{5,64}$', description: 'The task the reminder is about.' } }, required: ['title', 'notes', 'taskId', 'trigger', 'pastDue'] },
  }, required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision', 'values'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'reminder.content.set' }, id: reminderId, expectedRevision: revisionSchema,
    values: { type: 'object', additionalProperties: false, properties: reminderContentProperties, required: ['title', 'notes'] } },
    required: ['kind', 'id', 'expectedRevision', 'values'] },
  { type: 'object', additionalProperties: false, description: 'Replaces when it fires. Clears any snooze; an acknowledged reminder becomes active again.', properties: { kind: { const: 'reminder.trigger.set' }, id: reminderId, expectedRevision: revisionSchema,
    values: { type: 'object', additionalProperties: false, properties: reminderTimingProperties, required: ['trigger', 'pastDue'] } },
    required: ['kind', 'id', 'expectedRevision', 'values'] },
  { type: 'object', additionalProperties: false, properties: { kind: { const: 'reminder.status.set' }, id: reminderId, expectedRevision: revisionSchema,
    status: { enum: ['active', 'paused', 'cancelled'], description: 'paused holds it, active resumes it (also re-arms an acknowledged one), cancelled is final.' } },
    required: ['kind', 'id', 'expectedRevision', 'status'] },
  { type: 'object', additionalProperties: false, description: 'Delays the current firing of an active reminder. If its date moves, the snooze no longer applies.', properties: { kind: { const: 'reminder.snooze' }, id: reminderId, expectedRevision: revisionSchema,
    until: { type: 'string', format: 'date-time', description: 'Instant after the reminder is currently due (a snooze only delays); normalized to minute UTC.' } },
    required: ['kind', 'id', 'expectedRevision', 'until'] },
  { type: 'object', additionalProperties: false, description: 'Marks an active reminder as seen and done; it will not fire again unless its trigger changes or it is set active.', properties: { kind: { const: 'reminder.acknowledge' }, id: reminderId, expectedRevision: revisionSchema },
    required: ['kind', 'id', 'expectedRevision'] },
];
const linkSchemas = ['link.add', 'link.remove'].map(kind => ({
  type: 'object', additionalProperties: false, properties: {
    kind: { const: kind }, from: { type: 'string', pattern: '^t_[0-9A-Za-z_-]{5,64}$' }, to: { type: 'string', pattern: '^t_[0-9A-Za-z_-]{5,64}$' },
    linkType: { enum: ['blocks', 'related'], description: 'Related additions require ascending endpoints; removal uses the exact stored orientation.' },
    expectedRevision: { type: kind === 'link.add' ? ['integer', 'null'] : 'integer', minimum: 0, maximum: 9007199254740991 },
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
  }, required: ['kind', 'from', 'to', 'linkType', 'expectedRevision', 'expectedStructuralRevision'],
}));
const deleteSchemas = ['task', 'project'].map(entity => ({
  type: 'object', additionalProperties: false,
  description: entity === 'task' ? 'Deletes a task and its links. Refused while it has steps.' : 'Deletes a project. Its tasks and routines are kept, with no project. Refused while it has subprojects.',
  properties: {
    kind: { const: `${entity}.delete` },
    id: { type: 'string', pattern: entity === 'task' ? '^t_[0-9A-Za-z_-]{5,64}$' : '^p_[0-9A-Za-z_-]{5,64}$' },
    expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    expectedStructuralRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    ...(entity === 'task' ? {} : { affected: affectedSchema('Every task and routine in the project', ['task', 'duty']) }),
  },
  required: ['kind', 'id', 'expectedRevision', 'expectedStructuralRevision'],
}));
const listSchema = (items: object, description?: string) => ({ type: 'array', minItems: 1, maxItems: QUERY_IDS_MAX, uniqueItems: true, items, ...(description === undefined ? {} : { description }) });
const queryTags = (description: string) => listSchema({ type: 'string', pattern: '^g_[0-9A-Za-z_-]{5,64}$' }, description);
/** `TaskQuerySchema` in shared/taskQuery.ts, for callers. */
export const TASK_QUERY_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['version'],
  description: 'A question over all tasks. Different fields must all match; within a field any value does. Days are relative to when it is asked. Archived projects stay hidden unless named.',
  properties: {
    version: { const: TASK_QUERY_VERSION },
    show: listSchema({ enum: [...QUERY_SHOW] }, 'Left out: every unfinished task. due_soon: due or with a deadline within 3 days, or late, and not put off. waiting: an unfinished task blocks it. deferred: put off, or its start date has not come.'),
    when: listSchema({ enum: [...QUERY_WHEN] }, 'By the earlier of its own due date and deadline. overdue: a day, time or deadline has passed. week: today and the next 6 days. later: after that. none: neither date.'),
    projects: { type: 'object', additionalProperties: false, required: ['ids', 'includeSubprojects'], properties: {
      ids: listSchema({ type: ['string', 'null'], pattern: '^p_[0-9A-Za-z_-]{5,64}$' }, 'Null stands for tasks with no project.'),
      includeSubprojects: { type: 'boolean' }, exclude: { type: 'boolean', description: 'true finds everything outside these projects.' } } },
    kinds: listSchema({ enum: [...QUERY_KINDS] }, 'routine: made by a routine. has_steps: has subtasks.'),
    tags: { type: 'object', additionalProperties: false, minProperties: 1, properties: { any: queryTags('Has at least one.'), all: queryTags('Has every one.'), none: queryTags('Has none.') } },
    priority: listSchema({ enum: [...PRIORITIES] }),
    maxEstimateMinutes: { type: 'integer', minimum: 1, maximum: ESTIMATE_MINUTES_MAX, description: 'Tasks with no estimate do not match.' },
    text: { type: 'string', minLength: 1, maxLength: QUERY_TEXT_MAX, description: 'Case-insensitive, in the title, notes or project path ("Home / Garden").' },
    sort: { enum: [...QUERY_SORTS], description: 'date (default): earliest first, undated last. priority: most urgent first. created and updated: newest first.' },
    group: { enum: [...QUERY_GROUPS], description: 'How the apps group the list. It does not change what is found.' },
  },
};
const filterId = { type: 'string', pattern: '^f_[0-9A-Za-z_-]{5,64}$' };
const filterSchemas = [
  { type: 'object', additionalProperties: false, description: 'Creates or replaces a saved filter, which both apps show as a view. Standalone only. Loose intent creates one when id is left out, and otherwise keeps the values it does not name.', properties: {
    kind: { const: 'filter.set' }, id: filterId,
    expectedRevision: { type: ['integer', 'null'], minimum: 0, maximum: 9007199254740991, description: 'Null creates it.' },
    values: { type: 'object', additionalProperties: false, properties: {
      title: { type: 'string', minLength: 1, maxLength: FILTER_TITLE_MAX },
      position: { type: ['number', 'null'], description: 'Sort key, ascending; null sorts after positioned filters, oldest first.' },
      query: TASK_QUERY_JSON_SCHEMA }, required: ['title', 'position', 'query'] } },
    required: ['kind', 'id', 'expectedRevision', 'values'] },
  { type: 'object', additionalProperties: false, description: 'Deletes a saved filter. No task changes. Standalone only.', properties: {
    kind: { const: 'filter.delete' }, id: filterId, expectedRevision: { type: 'integer', minimum: 0, maximum: 9007199254740991 } }, required: ['kind', 'id', 'expectedRevision'] },
];
const preferenceSchema = {
  type: 'object', additionalProperties: false, properties: {
    kind: { const: 'preference.set' }, key: { enum: [...PREFERENCE_KEYS] }, value: { type: 'string', maxLength: 2000, description: 'Validated against the key: sort_by readiness|due|project; urgency_visibility show|hide; kickoff_nudge always|missing|never; session_log ask_at_end|auto_generate|off; interruption_style proactive|quiet; planning_prompt auto|always|never.' },
    expectedRevision: { type: ['integer', 'null'], minimum: 0, maximum: 9007199254740991, description: 'The preference sync revision; null when it has never been set. Standalone only.' },
  }, required: ['kind', 'key', 'value', 'expectedRevision'],
};
const commandEnvelope = { ...envelope, properties: { ...envelope.properties,
  commands: { ...envelope.properties.commands, items: { oneOf: [envelope.properties.commands.items, preferenceSchema, creationCommandSchema('task'), creationCommandSchema('project'), ...dutySchemas, ...reminderSchemas, contentCommandSchema('task'), contentCommandSchema('project'), ...stateSchemas, completionSchema, ...taskFieldSchemas, ...linkSchemas, ...deleteSchemas, ...taskTagSchemas, ...tagSchemas, ...filterSchemas] } },
} };
const looseIntentSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    intent: { const: true }, contractVersion: { const: 2 },
    commandId: { type: 'string', pattern: '^c_[0-9A-Za-z_-]{5,64}$', description: 'Optional; minted when omitted.' },
    actor: { enum: ['user', 'llm', 'import'], description: 'Defaults to "llm".' }, reason: { type: 'string', maxLength: 1000 },
    commands: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { kind: { type: 'string' }, clientRef: { type: 'string' } }, required: ['kind'], additionalProperties: true,
      description: 'A strict command minus expectedRevision, expectedStructuralRevision, affected and creation IDs; a project or parent is a bare ID. Reference entities created earlier in the array as "@clientRef".' } },
  }, required: ['intent', 'contractVersion', 'commands'],
};
/** Every command variant `apply_changes` accepts, for `describe_commands`. */
export const COMMAND_VARIANTS = commandEnvelope.properties.commands.items.oneOf as { properties: { kind: { const: string } } }[];
export const COMMAND_ENVELOPE_PROPERTIES = { contractVersion: envelope.properties.contractVersion, commandId: envelope.properties.commandId, actor: envelope.properties.actor, reason: envelope.properties.reason, expectedStructuralRevision: envelope.properties.expectedStructuralRevision };

export const COMMAND_TOOLS = [
  { name: 'export_workspace', description: 'Export version 2 portable data for all current user-owned families from one coherent snapshot, including duties, planning values and historical provenance. Excludes credentials, replay receipts, sync cursors, entity revisions and tombstones. Read-only; restore it with restore_workspace.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'restore_workspace', description: 'Replace the whole workspace from a version 2 export document in one atomic batch, advancing the sync epoch so every client must re-bootstrap. Requires the expectedCursor from a current get_workspace_snapshot; any intervening write conflicts and changes nothing. mode "preflight" validates, counts and reports without writing; use it first, then repeat identical input with mode "apply". Destructive: it deletes all current user data.', inputSchema: {
    type: 'object', additionalProperties: false, properties: {
      contractVersion: { const: 2 }, mode: { enum: ['preflight', 'apply'] },
      expectedCursor: { type: 'object', additionalProperties: false, properties: { epoch: { type: 'integer', minimum: 0, maximum: 9007199254740991 }, sequence: { type: 'integer', minimum: 0, maximum: 9007199254740991 } }, required: ['epoch', 'sequence'] },
      document: { type: 'object', description: 'A complete version 2 export_workspace document, unmodified.', properties: { version: { const: 2 } }, required: ['version'] },
    }, required: ['contractVersion', 'mode', 'expectedCursor', 'document'],
  } },
  { name: 'get_workspace_delta', description: 'Pull up to 500 ordered user-data images after a bootstrap cursor. Omit watermark on the first page; pass its unchanged watermark with the returned cursor on every continuation. A sync_reset_required error requires fresh bootstrap.', inputSchema: {
    type: 'object', additionalProperties: false, properties: {
      cursor: { type: 'object', additionalProperties: false, properties: { epoch: { type: 'integer', minimum: 0, maximum: 9007199254740991 }, sequence: { type: 'integer', minimum: 0, maximum: 9007199254740991 } }, required: ['epoch', 'sequence'] },
      watermark: { type: 'object', additionalProperties: false, properties: { epoch: { type: 'integer', minimum: 0, maximum: 9007199254740991 }, sequence: { type: 'integer', minimum: 0, maximum: 9007199254740991 } }, required: ['epoch', 'sequence'] },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
    }, required: ['cursor'],
  } },
  { name: 'get_workspace_snapshot', description: 'Read all current user-data families, retained deletion revisions and a matching sync cursor in one consistent snapshot. Excludes credentials and receipts. Use get_workspace_delta to resume after its cursor.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_link', description: 'Read an exact link orientation, its live/deleted revision and the structural revision together. Related additions require ascending IDs.', inputSchema: {
    type: 'object', additionalProperties: false, properties: { entity: { const: 'link' }, from: { type: 'string' }, to: { type: 'string' }, linkType: { enum: ['blocks', 'related'] } }, required: ['entity', 'from', 'to', 'linkType'],
  } },
  { name: 'get_entity', description: 'Read a task/project row and its entity/structural versions together. Missing identities return null row/version; tombstones have null row and retained deleted version.', inputSchema: {
    type: 'object', oneOf: ['task', 'project'].map(entity => ({ type: 'object', additionalProperties: false, properties: { entity: { const: entity }, id: { type: 'string' } }, required: ['entity', 'id'] })),
  } },
  { name: 'get_entity_version', description: 'Read a task/project/duty/reminder/tag/filter/link revision and workspace structural revision in one snapshot.', inputSchema: {
    type: 'object', oneOf: [
      ...['task', 'project', 'duty', 'reminder', 'tag', 'filter'].map(entity => ({ type: 'object', additionalProperties: false, properties: { entity: { const: entity }, id: { type: 'string' } }, required: ['entity', 'id'] })),
      { type: 'object', additionalProperties: false, properties: { entity: { const: 'link' }, from: { type: 'string' }, to: { type: 'string' }, linkType: { enum: ['blocks', 'related'] } }, required: ['entity', 'from', 'to', 'linkType'] },
    ],
  } },
  { name: 'get_planning_settings', description: 'Read complete workspace planning settings and their revision, or null before setup.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'export_planning_settings', description: 'Export only planning preferences, without revision or credentials.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'preview_changes', description: 'Preview a reliable command without writes. Accepts either a strict envelope or loose intent (intent:true without revisions/IDs; creation commands take clientRef and later commands refer to "@ref"). Returns pinnedEnvelope + diff; pass pinnedEnvelope to apply_changes unchanged. See describe_commands for fields.', inputSchema: { type: 'object', oneOf: [commandEnvelope, looseIntentSchema] } },
  { name: 'apply_changes', description: 'Atomically apply a supported standalone command or mixed batch of 2–100 task/project/tag/link commands with a caller-minted command ID and expected revision. Same ID/payload replays the original result; a different payload conflicts. Includes receipt and command audit. See describe_commands for command families.', inputSchema: commandEnvelope },
];

export async function handleCommandRequest(
  request: Request,
  url: URL,
  workspace: WorkspaceClient,
  options: { readOnly?: boolean } = {},
): Promise<Response | null> {
  const route = [
    ['GET', '/api/v2/export', 'export_workspace'],
    ['POST', '/api/v2/restore', 'restore_workspace'],
    ['POST', '/api/v2/sync/delta', 'get_workspace_delta'],
    ['GET', '/api/v2/sync/snapshot', 'get_workspace_snapshot'],
    ['POST', '/api/v2/link', 'get_link'],
    ['POST', '/api/v2/entity', 'get_entity'],
    ['POST', '/api/v2/entity-version', 'get_entity_version'],
    ['GET', '/api/v2/planning-settings', 'get_planning_settings'],
    ['GET', '/api/v2/planning-settings/export', 'export_planning_settings'],
    ['POST', '/api/v2/changes/preview', 'preview_changes'],
    ['POST', '/api/v2/changes', 'apply_changes'],
  ].find(([method, path]) => method === request.method && path === url.pathname);
  if (!route) return null;
  try {
    if (url.search) throw new CommandError(invalidInput([{ code: 'unknown_key', path: ['query'], message: 'This endpoint does not accept query parameters.' }]), 400);
    let args: unknown = {};
    if (request.method !== 'GET') {
      const body = await readJson(request);
      if (!body.ok) throw new CommandError(invalidInput(body.error), 400);
      args = body.value;
    }
    const result = await workspace.callCommandTool(route[2]!, args, { readOnly: options.readOnly });
    return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    if (error instanceof CommandError) {
      return new Response(JSON.stringify({ contractVersion: 2, error: error.detail }), {
        status: error.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw error;
  }
}
