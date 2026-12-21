import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CommandError } from '../../src/domain/commands';
import { FoundationInputError } from '../../src/foundation';
import worker, { type Env } from '../../src/index';
import { DoWorkspaceBackend, resolveWorkspaceStub } from '../../src/workspace/doBackend';

const AUTH_TOKEN = 'workers-test-token';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    AUTH_TOKEN,
    MAINTENANCE_READ_ONLY: 'false',
    ...overrides,
  };
}

describe('WorkspaceDO on Workers Pool + Miniflare', () => {
  it('executes RPC, reports atomicStatements=null, and preserves typed errors across DO boundary', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:rpc-fidelity');
    const backend = new DoWorkspaceBackend(stub);

    const caps = (await backend.callFoundationTool('get_capabilities', {})) as {
      limits: { atomicStatements: number | null };
    };
    expect(caps.limits.atomicStatements).toBeNull();

    const createParent = {
      contractVersion: 2,
      commandId: 'c_doCreate01',
      actor: 'user',
      expectedStructuralRevision: 0,
      commands: [
        {
          kind: 'task.create',
          id: 't_doParent1',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'DO Parent', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
        {
          kind: 'task.create',
          id: 't_doChild1',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: {
            title: 'DO Child',
            notes: null,
            kickoffNote: null,
            taskType: 'action',
            project: null,
          },
        },
        {
          kind: 'task.parent.set',
          id: 't_doChild1',
          expectedRevision: 1,
          expectedStructuralRevision: 0,
          parent: { id: 't_doParent1', expectedRevision: 1 },
          position: null,
        },
      ],
    };

    const applied = (await backend.callCommandTool('apply_changes', createParent)) as {
      applied: boolean;
      commandId: string;
    };
    expect(applied.applied).toBe(true);
    const snap = (await backend.callCommandTool('get_workspace_snapshot', {})) as {
      structuralRevision: number;
    };
    expect(snap.structuralRevision).toBeGreaterThanOrEqual(2);

    const replayed = await backend.callCommandTool('apply_changes', createParent);
    expect(replayed).toEqual(applied);

    await expect(backend.callFoundationTool('get_capabilities', undefined)).rejects.toBeInstanceOf(
      FoundationInputError,
    );
    await expect(backend.callFoundationTool('get_capabilities', undefined)).rejects.toMatchObject({
      detail: { code: 'invalid_input' },
    });

    await expect(
      backend.callCommandTool('apply_changes', {
        contractVersion: 2,
        commandId: 'c_doCreate01',
        actor: 'user',
        commands: [
          {
            kind: 'task.create',
            id: 't_doConflict',
            expectedRevision: null,
            expectedStructuralRevision: 0,
            values: { title: 'Divergent', notes: null, kickoffNote: null, taskType: 'action', project: null },
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409, detail: { code: 'command_id_conflict' } });

    await expect(backend.callFoundationTool('resolve_time', { kind: 'wall_time' })).rejects.toMatchObject({
      detail: { code: 'invalid_input' },
    });

    // Completing parent with open child fails with CommandError across DO RPC
    await expect(backend.callMcpTool('complete_task', { task_id: 't_doParent1' })).rejects.toMatchObject({
      detail: { code: 'invalid_transition' },
    });
  });

  it('rolls back failed batches atomically and supports 160-task uncapped restore_workspace', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:atomic-restore');
    const backend = new DoWorkspaceBackend(stub);

    await backend.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_doSeed1',
      actor: 'user',
      commands: [
        {
          kind: 'task.create',
          id: 't_doAtom1',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'Original title', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
      ],
    });

    await expect(
      backend.callCommandTool('apply_changes', {
        contractVersion: 2,
        commandId: 'c_doFailBatch1',
        actor: 'user',
        expectedStructuralRevision: 1,
        commands: [
          {
            kind: 'task.content.set',
            id: 't_doAtom1',
            expectedRevision: 1,
            values: { title: 'Must rollback', notes: null, kickoffNote: null, sessionLog: null },
          },
          {
            kind: 'task.content.set',
            id: 't_missing99',
            expectedRevision: 1,
            values: { title: 'Missing', notes: null, kickoffNote: null, sessionLog: null },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(CommandError);

    const entity = (await backend.callCommandTool('get_entity', { entity: 'task', id: 't_doAtom1' })) as {
      row: { title: string };
    };
    expect(entity.row.title).toBe('Original title');

    await runInDurableObject(stub, async (_instance, state) => {
      expect(() =>
        state.storage.transactionSync(() => {
          state.storage.sql.exec(
            "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_doTxFail1', 'Rollback DO', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')",
          );
          throw new Error('force DO rollback');
        }),
      ).toThrow('force DO rollback');
      const leaked = state.storage.sql.exec("SELECT id FROM tasks WHERE id = 't_doTxFail1'").toArray();
      expect(leaked).toHaveLength(0);
    });

    const snapshot = (await backend.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
    };
    const exported = (await backend.callCommandTool('export_workspace', {})) as {
      tasks: Array<Record<string, unknown>>;
    };
    const now = '2026-10-01T12:00:00Z';
    const tasks160 = Array.from({ length: 160 }, (_, index) => ({
      id: `t_doR${String(index).padStart(3, '0')}`,
      title: `DO Restored ${index}`,
      notes: null,
      status: 'pending',
      due_date: null,
      due_all_day: null,
      recurrence: null,
      created_at: now,
      updated_at: now,
      defer_until: null,
      defer_kind: 'none',
      task_type: 'action',
      project_id: null,
      kickoff_note: null,
      session_log: null,
      focused_until: null,
      duty_id: null,
      occurrence_at: null,
      available_from: null,
      deadline: null,
      parent_id: null,
      position: null,
    }));

    const restored = (await backend.callCommandTool('restore_workspace', {
      contractVersion: 2,
      mode: 'apply',
      expectedCursor: snapshot.cursor,
      document: {
        ...exported,
        tasks: tasks160,
        projects: [],
        links: [],
        duties: [],
      },
    })) as { applied: boolean; limit: number | null; requiredStatements: number; restores: { tasks: number } };

    expect(restored.applied).toBe(true);
    expect(restored.limit).toBeNull();
    expect(restored.requiredStatements).toBeGreaterThan(100);
    expect(restored.restores.tasks).toBe(160);
  });

  it('schedules and executes DO alarms to materialize due duties', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:do-alarm');
    const backend = new DoWorkspaceBackend(stub);

    await backend.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_doDuty01',
      actor: 'user',
      commands: [
        {
          kind: 'duty.create',
          id: 'd_alarm01',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: {
            title: 'Alarmed duty',
            notes: null,
            kickoffNote: null,
            taskType: 'action',
            project: null,
            catchUp: 'next',
            schedule: {
              rrule: 'FREQ=DAILY',
              dtstart: '2020-01-01T09:00:00Z',
              timezone: 'UTC',
            },
          },
        },
      ],
    });

    const scheduledAlarm = await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm());
    expect(scheduledAlarm).not.toBeNull();

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const found = (await backend.callMcpTool('find', { entity: 'task' }, { readOnly: true })) as {
      items: Array<{ title: string; duty_id: string | null }>;
    };
    expect(found.items.some(t => t.title === 'Alarmed duty' && t.duty_id === 'd_alarm01')).toBe(true);

    const nextAlarm = await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm());
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now());

    await backend.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_doDutyEnd1',
      actor: 'user',
      commands: [
        {
          kind: 'duty.status.set',
          id: 'd_alarm01',
          expectedRevision: 2,
          status: 'ended',
        },
      ],
    });
    const clearedAlarm = await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm());
    expect(clearedAlarm).toBeNull();
  });

  it('sets the alarm for a reminder and records its firing in the inbox', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:do-reminder');
    const backend = new DoWorkspaceBackend(stub);
    const minuteIso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + ':00Z';
    const future = Math.ceil(Date.now() / 60_000) * 60_000 + 3_600_000;
    const create = (id: string, at: string, commandId: string, structural: number) => backend.callCommandTool('apply_changes', {
      contractVersion: 2, commandId, actor: 'user',
      commands: [{ kind: 'reminder.create', id, expectedRevision: null, expectedStructuralRevision: structural,
        values: { title: `Reminder ${id}`, notes: null, taskId: 't_doHost01', trigger: { kind: 'at', at }, pastDue: 'send_now' } }],
    });

    await backend.callCommandTool('apply_changes', { contractVersion: 2, commandId: 'c_doRemind0', actor: 'user', commands: [{ kind: 'task.create',
      id: 't_doHost01', expectedRevision: null, expectedStructuralRevision: 0, values: { title: 'Host', notes: null, kickoffNote: null, taskType: 'action', project: null } }] });
    await create('r_future01', minuteIso(future), 'c_doRemind1', 1);
    expect(await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm())).toBe(future);

    await create('r_past0001', minuteIso(Date.now() - 300_000), 'c_doRemind2', 2);
    const soon = await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm());
    expect(soon).not.toBeNull();
    expect(soon!).toBeLessThan(future);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const inbox = (await backend.callMcpTool('find', { entity: 'inbox' }, { readOnly: true })) as { items: Array<{ reminder_id: string; outcome: string }> };
    expect(inbox.items).toEqual([expect.objectContaining({ reminder_id: 'r_past0001', outcome: 'notify' })]);
    expect(await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm())).toBe(future);
  });

  it('dispatches and lists more reminders than one statement can bind parameters for', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:do-many-reminders');
    const backend = new DoWorkspaceBackend(stub);
    const count = 120; // Durable Object SQLite allows at most 100 bound parameters per statement.
    const dueAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 300_000).toISOString().slice(0, 16) + ':00Z';
    await runInDurableObject(stub, async (_instance, state) => {
      for (let i = 0; i < count; i++) {
        const n = String(i).padStart(3, '0');
        state.storage.sql.exec(
          "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?, ?, 'pending', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
          `t_bulk${n}`, `Task ${n}`,
        );
        state.storage.sql.exec(
          `INSERT INTO reminders (id, title, task_id, trigger_json, status, past_due, created_at, updated_at)
           VALUES (?, NULL, ?, ?, 'active', 'send_now', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
          `r_bulk${n}`, `t_bulk${n}`, JSON.stringify({ kind: 'at', at: dueAt }),
        );
      }
    });

    const reminders = (await backend.callMcpTool('find', { entity: 'reminder', limit: 200 }, { readOnly: true })) as { items: Array<{ resolution: { state: string } }> };
    expect(reminders.items).toHaveLength(count);
    expect(reminders.items.every(item => item.resolution.state === 'scheduled')).toBe(true);

    await backend.materializeDueDuties(); // The cron backstop also dispatches due reminders.
    const inbox = (await backend.callMcpTool('find', { entity: 'inbox', limit: 200 }, { readOnly: true })) as { items: unknown[] };
    expect(inbox.items).toHaveLength(count);
  });

  it('serves OAuth registration and v2 capabilities end-to-end with zero D1 bindings', async () => {
    const doEnv = makeEnv();
    const capRes = await worker.fetch(
      new Request('https://alongside.example/api/v2/capabilities', {
        headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
      }),
      doEnv,
    );
    expect(capRes.status).toBe(200);
    expect((await capRes.json<{ limits: { atomicStatements: number | null } }>()).limits.atomicStatements).toBeNull();

    const regRes = await worker.fetch(
      new Request('https://alongside.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Workers Pool Client', redirect_uris: ['https://client.example/cb'] }),
      }),
      doEnv,
    );
    expect(regRes.status).toBe(201);
    expect((await regRes.json<{ client_id: string }>()).client_id).toMatch(/^c_/);
  });

  it('applies migration 008 STRICT and CHECK constraints in Durable Object SQLite', async () => {
    const stub = resolveWorkspaceStub(makeEnv(), 'test:do-strict-008');
    await runInDurableObject(stub, async (_instance, state) => {
      const migrations = state.storage.sql
        .exec('SELECT id FROM _schema_migrations ORDER BY id')
        .toArray()
        .map(row => row.id);
      expect(migrations).toContain('008_strict_domain_tables');

      expect(() =>
        state.storage.sql.exec(
          `INSERT INTO tasks (id, title, status, due_all_day, created_at, updated_at)
           VALUES ('t_bad01', 'Bad bool', 'pending', 2, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
        ),
      ).toThrow(/CHECK/i);

      expect(() =>
        state.storage.sql.exec(
          `INSERT INTO tasks (id, title, status, position, created_at, updated_at)
           VALUES ('t_bad02', 'Bad pos', 'pending', 'bad', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
        ),
      ).toThrow(/REAL|datatype|cannot store/i);

      state.storage.sql.exec(
        `INSERT INTO tasks (id, title, status, created_at, updated_at)
         VALUES ('t_ok001', 'Ok', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      );
      expect(() =>
        state.storage.sql.exec(
          "INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_ok001', 't_ok001', 'blocks')",
        ),
      ).toThrow(/CHECK/i);
      state.storage.sql.exec(
        "INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES ('t_ok001', 't_ok001', 'related')",
      );
    });
  });
});
