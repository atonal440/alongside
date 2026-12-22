import { parseWorkspaceDelta, parseWorkspaceSnapshot } from '@shared/wire/sync';

const now = '2026-10-01T10:00:00Z';
export const config = { apiBase: 'http://localhost:8787', authToken: 'tok' };
export const taskRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, notes: null, kickoff_note: null, status: 'pending', task_type: 'action', project_id: null, due_date: null,
  due_all_day: null, recurrence: null, defer_kind: 'none', defer_until: null, focused_until: null, session_log: null, duty_id: null, occurrence_at: null,available_from: null,deadline: null, parent_id: null, position: null, priority: 'none', estimate_minutes: null, tag_ids: '[]', created_at: now, updated_at: now, ...extra });
export const taskImage = (id: string, revision: number, extra: Record<string, unknown> = {}) => ({ entity: 'task', key: id, revision, deletedAt: null, row: taskRow(id, extra) });
export const projectImage = (id: string, revision: number, extra: Record<string, unknown> = {}) => ({ entity: 'project', key: id, revision, deletedAt: null, row: { id, title: id, notes: null, kickoff_note: null, status: 'active', created_at: now, updated_at: now, ...extra } });
export const dutyRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, notes: null, kickoff_note: null, task_type: 'action', project_id: null,
  rrule: 'FREQ=DAILY', dtstart: '2026-10-01T12:00:00Z', timezone: null, status: 'active', catch_up: 'next', last_spawned_at: null,
  next_occurrence_at: '2026-10-02T12:00:00Z', priority: 'none', estimate_minutes: null, tag_ids: '[]', created_at: now, updated_at: now, ...extra });
export const dutyImage = (id: string, revision: number, extra: Record<string, unknown> = {}) => ({ entity: 'duty', key: id, revision, deletedAt: null, row: dutyRow(id, extra) });
export const reminderRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: null, notes: null, task_id: 't_aaaaa1',
  trigger_json: '{"kind":"at","at":"2026-12-24T09:00:00Z"}', status: 'active', past_due: 'send_now', expires_after_minutes: 1440,
  snoozed_until: null, snoozed_fire_at: null, created_at: now, updated_at: now, ...extra });
export const reminderImage = (id: string, revision: number, extra: Record<string, unknown> = {}) => ({ entity: 'reminder', key: id, revision, deletedAt: null, row: reminderRow(id, extra) });
export const tagRow = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, title, position: null, created_at: now, updated_at: now, ...extra });
export const tagImage = (id: string, revision: number, title: string) => ({ entity: 'tag', key: id, revision, deletedAt: null, row: tagRow(id, title) });
export const planningImage = (timezone: string) => ({ entity: 'planning_settings', key: 'workspace', revision: 1, deletedAt: null,
  row: { id: 1, timezone, buffer_minutes: 0, revision: 1, created_at: now, updated_at: now, working_hours: [] } });
export const tombstone = (entity: string, key: string, revision: number) => ({ entity, key, revision, deletedAt: '2026-10-01T11:00:00.123Z', row: null });

export function snapshot(cursor: { epoch: number; sequence: number }, entities: unknown[], structuralRevision = 1) {
  const parsed = parseWorkspaceSnapshot({ contractVersion: 2, cursor, structuralRevision, entities });
  if (!parsed.ok) throw new Error(`bad snapshot fixture: ${JSON.stringify(parsed.error)}`);
  return parsed.value;
}
export function page(from: number, cursor: number, watermark: number, hasMore: boolean, changes: [number, unknown][], epoch = 1) {
  const raw = { contractVersion: 2, from: { epoch, sequence: from }, cursor: { epoch, sequence: cursor }, watermark: { epoch, sequence: watermark }, hasMore,
    changes: changes.map(([sequence, entity]) => ({ sequence, entity })) };
  const parsed = parseWorkspaceDelta(raw);
  if (!parsed.ok) throw new Error(`bad delta fixture: ${JSON.stringify(parsed.error)}`);
  return { raw, parsed: parsed.value };
}
