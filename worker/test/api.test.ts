import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { createTestWorkspace } from './helpers/testWorkspace';

function request(method: string, path: string, body?: unknown): Request {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: 'Bearer owner-token',
      'Content-Type': 'application/json',
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return new Request(`http://127.0.0.1:8787${path}`, init);
}

describe('REST API routing', () => {
  it.each([
    ['GET', '/api/tasks'],
    ['POST', '/api/tasks', { title: 'Test' }],
    ['GET', '/api/tasks/sync'],
    ['GET', '/api/tasks/t_abc12'],
    ['PATCH', '/api/tasks/t_abc12', { title: 'Updated' }],
    ['DELETE', '/api/tasks/t_abc12'],
    ['POST', '/api/tasks/t_abc12/complete'],
    ['GET', '/api/tasks/links'],
    ['POST', '/api/tasks/links', { from_task_id: 't_abc12', to_task_id: 't_def34', link_type: 'blocks' }],
    ['DELETE', '/api/tasks/links', { from_task_id: 't_abc12', to_task_id: 't_def34', link_type: 'blocks' }],
    ['GET', '/api/projects'],
    ['GET', '/api/projects/sync'],
    ['POST', '/api/projects', { title: 'Project' }],
    ['GET', '/api/projects/p_abc12'],
    ['PATCH', '/api/projects/p_abc12', { title: 'Updated' }],
    ['DELETE', '/api/projects/p_abc12'],
    ['GET', '/api/action-log'],
    ['GET', '/api/export'],
    ['POST', '/api/import', { version: 1 }],
    ['POST', '/api/v2/legacy-dates/preview', {}],
    ['GET', '/api/v2/push/config'],
  ] as const)('returns 404 for retired route %s %s', async (method, path, body) => {
    const ws = createTestWorkspace();
    try {
      const response = await worker.fetch(request(method, path, body), ws.env);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: 'Not found' });
    } finally {
      ws.close();
    }
  });

  it('routes live v2 foundation, sync, and command endpoints', async () => {
    const ws = createTestWorkspace();
    try {
      const caps = await worker.fetch(request('GET', '/api/v2/capabilities'), ws.env);
      expect(caps.status).toBe(200);
      await expect(caps.json()).resolves.toMatchObject({ contractVersion: 2 });

      const snap = await worker.fetch(request('GET', '/api/v2/sync/snapshot'), ws.env);
      expect(snap.status).toBe(200);
      const snapBody = (await snap.json()) as { structuralRevision: number };

      const create = await worker.fetch(
        request('POST', '/api/v2/changes', {
          contractVersion: 2,
          commandId: 'c_api001',
          actor: 'user',
          commands: [{
            kind: 'task.create',
            id: 't_api001',
            expectedRevision: null,
            expectedStructuralRevision: snapBody.structuralRevision,
            values: { title: 'Routed via v2', notes: null, kickoffNote: null, taskType: 'action', project: null },
          }],
        }),
        ws.env,
      );
      expect(create.status).toBe(200);
      await expect(create.json()).resolves.toMatchObject({
        applied: true,
        changes: [{ entity: 'task', id: 't_api001' }],
      });
    } finally {
      ws.close();
    }
  });
});
