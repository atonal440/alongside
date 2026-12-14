import { describe, expect, it } from 'vitest';
import type { IsoDateTime } from '@shared/parse';
import { CommandError } from '../../src/domain/commands';
import { FoundationInputError } from '../../src/foundation';
import { applyWorkspaceMigrations } from '../../src/workspace/migrations';
import { WorkspaceEngine } from '../../src/workspace/WorkspaceEngine';
import { NodeSqlDriver } from '../helpers/nodeSqlDriver';

function setupEngine() {
  const driver = new NodeSqlDriver();
  applyWorkspaceMigrations(driver);
  const engine = new WorkspaceEngine(driver);
  return { driver, engine };
}

describe('WorkspaceEngine on NodeSqlDriver', () => {
  it('reports uncapped atomicStatements=null in get_capabilities', async () => {
    const { engine } = setupEngine();
    const caps = (await engine.callFoundationTool('get_capabilities', {})) as {
      limits: { atomicStatements: number | null };
    };
    expect(caps.limits.atomicStatements).toBeNull();
  });

  it('handles apply_changes create, update, idempotent replay, conflict, and atomic rollback', async () => {
    const { driver, engine } = setupEngine();

    const createEnvelope = {
      contractVersion: 2,
      commandId: 'c_engCreate1',
      actor: 'user',
      commands: [
        {
          kind: 'task.create',
          id: 't_eng01',
          expectedRevision: null,
          expectedStructuralRevision: 0,
          values: { title: 'Engine task', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
      ],
    };

    const created = (await engine.callCommandTool('apply_changes', createEnvelope)) as {
      applied: boolean;
      commandId: string;
      changes: unknown[];
    };
    expect(created.applied).toBe(true);
    const snapAfterCreate = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      structuralRevision: number;
      cursor: { epoch: number; sequence: number };
    };
    expect(snapAfterCreate.structuralRevision).toBe(1);
    expect(snapAfterCreate.cursor.sequence).toBeGreaterThan(0);

    const replayed = await engine.callCommandTool('apply_changes', createEnvelope);
    expect(replayed).toEqual(created);

    await expect(
      engine.callCommandTool('apply_changes', {
        ...createEnvelope,
        commands: [
          {
            kind: 'task.create',
            id: 't_eng02',
            expectedRevision: null,
            expectedStructuralRevision: 0,
            values: { title: 'Different payload', notes: null, kickoffNote: null, taskType: 'action', project: null },
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: 409,
      detail: { code: 'command_id_conflict' },
    });

    await expect(
      engine.callCommandTool('apply_changes', {
        contractVersion: 2,
        commandId: 'c_engRollback1',
        actor: 'user',
        expectedStructuralRevision: 1,
        commands: [
          {
            kind: 'task.content.set',
            id: 't_eng01',
            expectedRevision: 1,
            values: { title: 'Should roll back', notes: null, kickoffNote: null, sessionLog: null },
          },
          {
            kind: 'task.content.set',
            id: 't_missing',
            expectedRevision: 1,
            values: { title: 'Missing target', notes: null, kickoffNote: null, sessionLog: null },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(CommandError);

    expect((await engine.getTask('t_eng01'))?.title).toBe('Engine task');
    expect(driver.first('SELECT 1 FROM command_receipts WHERE command_id = ?', 'c_engRollback1')).toBeNull();

    expect(() =>
      driver.transactionSync(() => {
        driver.run(
          "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t_txFail1', 'Rollback tx', 'pending', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')",
        );
        throw new Error('force rollback');
      }),
    ).toThrow('force rollback');
    expect(driver.first('SELECT 1 FROM tasks WHERE id = ?', 't_txFail1')).toBeNull();
  });

  it('supports >100-statement batches and 160-task atomic restore_workspace', async () => {
    const { engine } = setupEngine();

    const batchCommands = Array.from({ length: 60 }, (_, index) => ({
      kind: 'task.create' as const,
      id: `t_batch${String(index).padStart(3, '0')}`,
      expectedRevision: null,
      expectedStructuralRevision: 0,
      values: { title: `Batch ${index}`, notes: null, kickoffNote: null, taskType: 'action' as const, project: null },
    }));

    const batchEnvelope = {
      contractVersion: 2,
      commandId: 'c_engBatch060',
      actor: 'user',
      expectedStructuralRevision: 0,
      commands: batchCommands,
    };

    const preview = (await engine.callCommandTool('preview_changes', batchEnvelope)) as {
      requiredStatements: number;
    };
    expect(preview.requiredStatements).toBeGreaterThan(100);

    await engine.callCommandTool('apply_changes', batchEnvelope);

    const beforeRestore = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
      entities: unknown[];
    };
    expect(beforeRestore.entities.length).toBeGreaterThanOrEqual(60);

    const exported = (await engine.callCommandTool('export_workspace', {})) as {
      tasks: Array<Record<string, unknown>>;
    };
    const now = '2026-10-01T12:00:00Z';
    const tasks160 = Array.from({ length: 160 }, (_, index) => ({
      id: `t_rest${String(index).padStart(3, '0')}`,
      title: `Restored ${index}`,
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

    const restored = (await engine.callCommandTool('restore_workspace', {
      contractVersion: 2,
      mode: 'apply',
      expectedCursor: beforeRestore.cursor,
      document: {
        ...exported,
        tasks: tasks160,
        projects: [],
        links: [],
        duties: [],
      },
    })) as {
      applied: boolean;
      limit: number | null;
      requiredStatements: number;
      restores: { tasks: number };
      resultingCursor: { epoch: number; sequence: number };
    };

    expect(restored.applied).toBe(true);
    expect(restored.limit).toBeNull();
    expect(restored.requiredStatements).toBeGreaterThan(100);
    expect(restored.restores.tasks).toBe(160);
    expect(restored.resultingCursor.epoch).toBe(beforeRestore.cursor.epoch + 1);

    const snapshot = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
      entities: Array<{ entity: string; row: unknown }>;
    };
    expect(snapshot.entities.filter(e => e.entity === 'task' && e.row !== null)).toHaveLength(160);

    // Re-read structuralRevision dynamically and test delta tracking
    const snap2 = (await engine.callCommandTool('get_workspace_snapshot', {})) as {
      cursor: { epoch: number; sequence: number };
      structuralRevision: number;
    };
    await engine.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_postRestore2',
      actor: 'user',
      commands: [
        {
          kind: 'task.create',
          id: 't_post02',
          expectedRevision: null,
          expectedStructuralRevision: snap2.structuralRevision,
          values: { title: 'Delta task', notes: null, kickoffNote: null, taskType: 'action', project: null },
        },
      ],
    });

    const delta = (await engine.callCommandTool('get_workspace_delta', {
      cursor: snap2.cursor,
    })) as { changes: Array<{ entity: { entity: string; key: string } }> };
    expect(delta.changes.some(c => c.entity.entity === 'task' && c.entity.key === 't_post02')).toBe(true);
  });

  it('supports MCP verb tools with open-subtask guard, duty scheduling, and retention pruning', async () => {
    const { driver, engine } = setupEngine();

    const added = (await engine.callMcpTool('add_task', { title: 'Parent task' })) as { id: string };
    const child = (await engine.callMcpTool('add_task', {
      title: 'Child task',
      parent_id: added.id,
    })) as { id: string };

    await engine.callMcpTool('focus_task', { task_id: added.id, hours: 2 });
    const found = (await engine.callMcpTool('find', { entity: 'task', filter: { focused: true } })) as { items: Array<{ id: string }> };
    expect(found.items.map(t => t.id)).toContain(added.id);

    await expect(engine.callMcpTool('complete_task', { task_id: added.id })).rejects.toBeInstanceOf(CommandError);
    await expect(engine.callFoundationTool('resolve_time', { kind: 'wall_time' })).rejects.toBeInstanceOf(
      FoundationInputError,
    );

    await engine.callMcpTool('complete_task', { task_id: child.id });
    const done = (await engine.callMcpTool('complete_task', { task_id: added.id })) as { completed: { status: string } };
    expect(done.completed.status).toBe('done');

    await engine.callCommandTool('apply_changes', {
      contractVersion: 2,
      commandId: 'c_dutyCreate1',
      actor: 'user',
      commands: [
        {
          kind: 'duty.create',
          id: 'd_eng01',
          expectedRevision: null,
          expectedStructuralRevision: (
            (await engine.callCommandTool('get_workspace_snapshot', {})) as { structuralRevision: number }
          ).structuralRevision,
          values: {
            title: 'Hourly check',
            notes: null,
            kickoffNote: null,
            taskType: 'action',
            project: null,
            catchUp: 'next',
            schedule: {
              rrule: 'FREQ=DAILY',
              dtstart: '2026-10-01T09:00:00Z',
              timezone: 'UTC',
            },
          },
        },
      ],
    });

    const nextBefore = engine.computeNextAlarmMs();
    expect(nextBefore).toBe(Date.parse('2026-10-01T09:00:00Z'));

    const summary = await engine.materializeDueDuties('2026-10-01T09:05:00Z' as IsoDateTime);
    expect(summary.instances).toBeGreaterThanOrEqual(1);
    const nextAfter = engine.computeNextAlarmMs();
    expect(nextAfter).toBe(Date.parse('2026-10-02T09:00:00Z'));

    // Retention pruning clears expired OAuth rows and old unreferenced receipts safely
    const now = Date.parse('2026-12-01T00:00:00Z');
    driver.run(
      "INSERT INTO oauth_codes (code, client_id, redirect_uri, code_challenge, expires_at, scope) VALUES ('expired', 'c_1', 'https://a.test', 'x', ?, 'mcp')",
      now - 1000,
    );
    driver.run(
      "INSERT INTO command_receipts (command_id, payload_hash, result_json, created_at) VALUES ('c_oldrcpt', ?, '{}', '2026-01-01T00:00:00Z')",
      '0'.repeat(64),
    );
    // An old firing that a retired push delivery still references by foreign key.
    driver.run(
      "INSERT INTO reminder_firings (id, reminder_id, task_id, title, fire_at, due_at, outcome, created_at) VALUES (900, 'r_old', NULL, 'Old', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'notify', '2026-01-01T00:00:00Z')",
    );
    driver.run(
      "INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, api_base, created_at, updated_at) VALUES ('ps_old', 'https://push.test/1', 'k', 'a', 'https://api.test', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
    );
    driver.run(
      "INSERT INTO push_deliveries (firing_id, subscription_id, status, expires_at, updated_at) VALUES (900, 'ps_old', 'sent', '2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z')",
    );
    const pruned = engine.pruneRetention(now);
    expect(pruned.oauthCodes).toBe(1);
    expect(pruned.commandReceipts).toBe(1);
    expect(pruned.reminderFirings).toBe(1);
    expect(driver.first<{ n: number }>('SELECT COUNT(*) AS n FROM push_deliveries')?.n).toBe(0);
  });
});
