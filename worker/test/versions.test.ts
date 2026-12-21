import { describe, expect, it } from 'vitest';
import { parseRevision, parseTaskId } from '@shared/parse';
import { entityStorageKey, parseEntityKey, parseEntityVersionResponse } from '@shared/wire/versions';
import type { Plan } from '../src/domain/Op';
import worker from '../src/index';
import { applyPlanSync } from '../src/workspace/planExecutor';
import { readEntityVersionSync } from '../src/workspace/readers';
import { createTestWorkspace } from './helpers/testWorkspace';

const stamp = '2026-10-01T10:00:00.123Z';
const taskInsert = (id = 't_first1') => `INSERT INTO tasks(id,title,created_at,updated_at) VALUES('${id}','Original','${stamp}','${stamp}')`;
function key(input: unknown) {
  const parsed = parseEntityKey(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}
const taskKey = key({ entity: 'task', id: 't_first1' });
function revision(n: number) {
  const parsed = parseRevision(n);
  if (!parsed.ok) throw new Error();
  return parsed.value;
}
const taskId = parseTaskId('t_first1');
if (!taskId.ok) throw new Error();
const id = taskId.value;
const patchPlan = (expected: number | null): Plan => ({
  assertions: [{ kind: 'entity.revision', key: taskKey, expected: expected === null ? null : revision(expected) }],
  ops: [{ kind: 'task.replace', row: {
    id, title: 'Planned', notes: null, status: 'pending', due_date: null, due_all_day: null, recurrence: null,
    created_at: stamp, updated_at: stamp, defer_until: null, defer_kind: 'none', task_type: 'action',
    project_id: null, kickoff_note: null, session_log: null, focused_until: null, duty_id: null,
    occurrence_at: null, available_from: null, deadline: null, parent_id: null, position: null,
  } as never }],
});

describe('revision ledger', () => {
  it('tracks every raw row transition and retains monotonic identity across delete/recreate', () => {
    const ws = createTestWorkspace();
    try {
      expect(readEntityVersionSync(ws.driver, taskKey)).toMatchObject({ version: null, structuralRevision: 0 });
      ws.sql.exec(taskInsert());
      expect(readEntityVersionSync(ws.driver, taskKey)).toMatchObject({ version: { revision: 1, deletedAt: null }, structuralRevision: 1 });
      ws.sql.exec("UPDATE tasks SET title=title WHERE id='t_first1'");
      expect(readEntityVersionSync(ws.driver, taskKey)).toMatchObject({ version: { revision: 2 }, structuralRevision: 2 });
      ws.sql.exec("DELETE FROM tasks WHERE id='t_first1'");
      const tombstone = readEntityVersionSync(ws.driver, taskKey);
      expect(tombstone.version?.revision).toBe(3);
      expect(tombstone.version?.deletedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
      expect(parseEntityVersionResponse(tombstone).ok).toBe(true);
      ws.sql.exec(taskInsert());
      expect(readEntityVersionSync(ws.driver, taskKey)).toMatchObject({ version: { revision: 4, deletedAt: null }, structuralRevision: 4 });
      ws.sql.exec("DELETE FROM tasks WHERE id='missing'");
      expect(readEntityVersionSync(ws.driver, taskKey)).toMatchObject({ structuralRevision: 4 });
    } finally { ws.close(); }
  });

  it.each([0, 1])('tracks FK link cascades with recursive_triggers=%s', recursive => {
    const ws = createTestWorkspace();
    try {
      ws.sql.exec(`PRAGMA recursive_triggers=${recursive}; ${taskInsert()}; ${taskInsert('t_other1')}; INSERT INTO task_links VALUES('t_first1','t_other1','blocks')`);
      const linkKey = key({ entity: 'link', from: 't_first1', to: 't_other1', linkType: 'blocks' });
      expect(entityStorageKey(linkKey)).toBe('["t_first1","t_other1","blocks"]');
      ws.sql.exec("DELETE FROM tasks WHERE id='t_first1'");
      expect(readEntityVersionSync(ws.driver, linkKey)).toMatchObject({ structuralRevision: 5, version: { revision: 2 } });
      expect(readEntityVersionSync(ws.driver, linkKey).version?.deletedAt).not.toBeNull();
      ws.sql.exec(`${taskInsert()}; INSERT INTO task_links VALUES('t_first1','t_other1','blocks')`);
      expect(readEntityVersionSync(ws.driver, linkKey)).toMatchObject({ structuralRevision: 7, version: { revision: 3, deletedAt: null } });
    } finally { ws.close(); }
  });

  it('tracks project/duty changes and rejects primary-key moves', () => {
    const ws = createTestWorkspace();
    try {
      ws.sql.exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p_first1','Project','${stamp}','${stamp}');
        INSERT INTO duties(id,title,rrule,dtstart,created_at,updated_at) VALUES('d_first1','Duty','FREQ=DAILY','${stamp}','${stamp}','${stamp}');
        ${taskInsert()}; ${taskInsert('t_other1')}; INSERT INTO task_links VALUES('t_first1','t_other1','blocks')`);
      for (const query of ["UPDATE tasks SET id='t_new111'", "UPDATE projects SET id='p_new111'", "UPDATE duties SET id='d_new111'", "UPDATE task_links SET link_type='related'"]) {
        expect(() => ws.sql.exec(query)).toThrow('immutable');
      }
      ws.sql.exec("UPDATE projects SET title='Edited'; UPDATE duties SET status='paused'; DELETE FROM projects; DELETE FROM duties");
      for (const k of [key({ entity: 'project', id: 'p_first1' }), key({ entity: 'duty', id: 'd_first1' })]) {
        expect(readEntityVersionSync(ws.driver, k).version).toMatchObject({ revision: 3 });
        expect(readEntityVersionSync(ws.driver, k).version?.deletedAt).not.toBeNull();
      }
    } finally { ws.close(); }
  });
});

it('rejects a mismatched guard without committing planned writes', () => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec(taskInsert());
    expect(applyPlanSync(ws.driver, patchPlan(99))).toMatchObject({ ok: false, error: { kind: 'conflict' } });
    expect(ws.sql.prepare("SELECT title FROM tasks WHERE id='t_first1'").get()).toMatchObject({ title: 'Original' });
    expect(readEntityVersionSync(ws.driver, taskKey).structuralRevision).toBe(1);
  } finally { ws.close(); }
});

it('does not mistake a tombstone for an ID that never existed', () => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec(`${taskInsert()}; DELETE FROM tasks`);
    expect(applyPlanSync(ws.driver, patchPlan(null))).toMatchObject({ ok: false, error: { kind: 'conflict' } });
  } finally { ws.close(); }
});

it.each(['entity', 'workspace'])('fails closed on %s revision exhaustion and rolls the row change back', which => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec(taskInsert());
    ws.sql.exec(which === 'entity' ? 'UPDATE entity_versions SET revision=9007199254740991' : 'UPDATE workspace_versions SET structural_revision=9007199254740991');
    expect(() => ws.sql.exec("UPDATE tasks SET title='Overflow'")).toThrow('Revision exhausted');
    expect(ws.sql.prepare('SELECT title FROM tasks').get()).toMatchObject({ title: 'Original' });
    expect(readEntityVersionSync(ws.driver, taskKey).version?.revision).toBe(which === 'entity' ? Number.MAX_SAFE_INTEGER : 1);
  } finally { ws.close(); }
});

it.each(['INSERT OR REPLACE', 'UPDATE OR IGNORE'])('does not let an outer %s writer bypass revision exhaustion', query => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec(taskInsert());
    ws.sql.exec('UPDATE workspace_versions SET structural_revision=9007199254740991');
    const writer = query === 'UPDATE OR IGNORE' ? "UPDATE OR IGNORE tasks SET title='Bypass'" : taskInsert().replace('INSERT', 'INSERT OR REPLACE').replace('Original', 'Bypass');
    expect(() => ws.sql.exec(writer)).toThrow('Revision exhausted');
    expect(ws.sql.prepare('SELECT title FROM tasks').get()).toMatchObject({ title: 'Original' });
    expect(ws.sql.prepare('SELECT revision FROM entity_versions').get()).toMatchObject({ revision: 1 });
  } finally { ws.close(); }
});

it.each([0, 1])('keeps replacement ledger revisions increasing with recursive_triggers=%s', recursive => {
  const ws = createTestWorkspace();
  try {
    ws.sql.exec(`PRAGMA recursive_triggers=${recursive}; ${taskInsert()}`);
    ws.sql.exec(taskInsert().replace('INSERT', 'INSERT OR REPLACE'));
    const current = ws.sql.prepare('SELECT revision FROM entity_versions').get()!.revision as number;
    expect(current).toBeGreaterThan(1);
    expect(ws.sql.prepare('SELECT structural_revision FROM workspace_versions').get()).toMatchObject({ structural_revision: current });
  } finally { ws.close(); }
});

describe('version lookup boundaries', () => {
  it('returns coherent parsed results over REST', async () => {
    const ws = createTestWorkspace();
    try {
      ws.sql.exec(taskInsert());
      const req = new Request('https://test/api/v2/entity-version', {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify(taskKey),
      });
      const rest = await worker.fetch(req, ws.env);
      const body = await rest.json();
      expect(rest.status).toBe(200);
      expect(parseEntityVersionResponse(body).ok).toBe(true);
    } finally { ws.close(); }
  });

  it.each([{}, { entity: 'task', id: 'invalid' }, { entity: 'task', id, extra: true }, { entity: 'link', from: id, to: id }, { entity: 'link', from: id, to: id, linkType: 'unknown' }])('rejects malformed input', async input => {
    const ws = createTestWorkspace();
    try {
      const req = new Request('https://test/api/v2/entity-version', {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      expect((await worker.fetch(req, ws.env)).status).toBe(400);
    } finally { ws.close(); }
  });
});
