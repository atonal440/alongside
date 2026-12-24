import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { resetIdb } from '../helpers/idb';
import { closeDb } from '../../src/idb/db';
import { idbGetPendingOps } from '../../src/idb/pendingOps';
import { idbGetRetainedOps } from '../../src/idb/retainedOps';
import { _resetStuckNotice, markReconciled } from '../../src/api/sync';
import { parseSchema } from '@shared/parse';
import { queueIntents } from '../../src/sync/commit';
import { runSyncCycle } from '../../src/sync/cycle';
import { IntentSchema } from '../../src/sync/intent';
import { resetPullCache } from '../../src/sync/pull';
import { discardRetainedOp, retryRetainedOp } from '../../src/sync/retained';
import { loadView } from '../../src/sync/view';

/** Runs `shared/sync-parity-cases.json` through the real engine; `SyncParityTest.kt` does the same on Android. */
type Json = Record<string, any>;
const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(resolve(here, '../../../shared/sync-parity-cases.json'), 'utf8')) as { templates: Json; scenarios: Json[] };

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
function merge(base: Json, over: Json): Json {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = isObject(value) && isObject(out[key]) ? merge(out[key], value) : value;
  return out;
}
function expand(value: any): any {
  if (Array.isArray(value)) return value.map(expand);
  if (!isObject(value)) return value;
  const { $like, ...own } = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === '$like' ? item : expand(item)]));
  if ($like === undefined) return own;
  if (!(($like as string) in fixture.templates)) throw new Error(`No template ${$like}`);
  return merge(fixture.templates[$like as string] as Json, own);
}

const config = { apiBase: 'http://parity.test', authToken: 'tok' };
const paths: Record<string, string> = { '/api/v2/sync/snapshot': 'snapshot', '/api/v2/sync/delta': 'delta', '/api/v2/entity': 'entity', '/api/v2/changes': 'changes' };
const cursor = (sequence: number) => ({ epoch: 1, sequence });

type RowEntity = 'task' | 'project' | 'duty' | 'tag' | 'filter';
type Entity = RowEntity | 'link';

/** A receipt the way the worker writes one: each identity one revision past what the command expected. */
function receipt(envelope: Json): Json {
  const change = (entity: Entity, id: string, expected: number | null, before: Json, after: Json | null) => {
    const revision = expected ?? 0;
    return { entity, id, before: revision === 0 ? null : { revision, row: before }, after: { revision: revision + 1, ...(after === null ? { deleted: true } : { row: after }) } };
  };
  const row = (entity: RowEntity, id: string, over: Json = {}): Json => ({ ...fixture.templates[entity].row, id, ...over });
  const changes = (envelope['commands'] as Json[]).flatMap(command => {
    const kind = command['kind'] as string;
    const expected = command['expectedRevision'] as number | null;
    if (kind.startsWith('link.')) {
      const link = { from_task_id: command['from'], to_task_id: command['to'], link_type: command['linkType'] };
      return [change('link', JSON.stringify(Object.values(link)), expected, link, kind === 'link.remove' ? null : link)];
    }
    const entity = kind.split('.')[0] as RowEntity;
    const id = command['id'] as string;
    // Rows it also changes: steps under the task, or what a deleted project held or a deleted tag was on.
    const from = entity === 'tag' ? { tag_ids: JSON.stringify([id]) } : entity === 'project' ? { project_id: id } : { project_id: null, parent_id: id };
    const moved = ((command['affected'] ?? []) as Json[]).map(item => change(item['entity'] as Entity, item['id'], item['expectedRevision'],
      row(item['entity'], item['id'], from), row(item['entity'], item['id'], entity === 'tag' ? { tag_ids: '[]' } : { ...from, project_id: command['project']?.id ?? null })));
    if (kind === 'duty.occurrence.start') {
      const at = { next_occurrence_at: command['occurrenceAt'] };
      return [change('duty', id, expected, row('duty', id, at), row('duty', id, { last_spawned_at: command['occurrenceAt'] })),
        change('task', command['taskId'], null, {}, row('task', command['taskId'], { duty_id: id, occurrence_at: command['occurrenceAt'] }))];
    }
    const after = kind.endsWith('.delete') ? null : row(entity, id, kind === 'task.project.set' ? { project_id: command['project']?.id ?? null } : {});
    return [change(entity, id, expected, row(entity, id), after), ...moved];
  });
  return { contractVersion: 2, commandId: envelope['commandId'], payloadHash: 'a'.repeat(64), serverNow: '2026-10-02T10:00:00.123Z', applied: true, changes, warnings: [], refs: {} };
}

const original = globalThis.fetch;
beforeEach(async () => { closeDb(); await resetIdb(); resetPullCache(); markReconciled(); _resetStuckNotice(); });
afterEach(() => { globalThis.fetch = original; });

async function run(scenario: Json): Promise<void> {
  // Command ids in the order they were queued: the fixture calls them 1, 2, 3…
  const commandIds: string[] = [];
  const noteQueued = async () => { for (const op of await idbGetPendingOps()) if (!commandIds.includes(op.commandId)) commandIds.push(op.commandId); };
  const number = (commandId: string) => commandIds.indexOf(commandId) + 1;

  async function sync(exchanges: Json[], ends: string, at: string): Promise<void> {
    const waiting = [...exchanges];
    // The engine treats a throwing fetch as a network error, so mismatches are collected and reported here.
    const problems: unknown[] = [];
    const answer = (call: string, body: Json | null): Response => {
      const next = waiting.shift();
      expect({ call, body }, `${at}: request`).toMatchObject({ call: next?.['call'] ?? 'no more requests' });
      const { reply } = next!;
      const send = (status: number, payload: unknown) => new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status });
      if (call === 'delta') expect(body, `${at}: delta request`).toEqual({ cursor: cursor(next!['from']), ...(next!['watermark'] === undefined ? {} : { watermark: cursor(next!['watermark']) }), limit: 500 });
      if (call === 'entity') expect(body, `${at}: entity request`).toEqual({ entity: next!['entity'], id: next!['id'] });
      if (call === 'changes') expect(body, `${at}: changes request`).toEqual({ contractVersion: 2, commandId: commandIds[next!['command'] - 1], actor: 'user', commands: next!['commands'] });
      if (reply === 'lost') throw new TypeError('connection lost');
      if (reply === 'applied') return send(200, receipt(body!));
      if (reply.snapshot) return send(200, { contractVersion: 2, cursor: cursor(reply.at), structuralRevision: 1, entities: reply.snapshot });
      if (reply.delta) return send(200, { contractVersion: 2, from: body!['cursor'], cursor: cursor(reply.to), watermark: cursor(reply.watermark), hasMore: reply.to < reply.watermark,
        changes: (reply.delta as [number, unknown][]).map(([sequence, entity]) => ({ sequence, entity })) });
      if ('found' in reply) return send(200, { contractVersion: 2, entity: body!['entity'], id: body!['id'], structuralRevision: reply.structural, row: reply.found?.row ?? null,
        version: reply.found === null ? null : { revision: reply.found.revision, deletedAt: reply.found.deletedAt } });
      if (reply.error) return send(reply.status, { contractVersion: 2, error: { path: [], message: 'Refused.', retryable: false, recoveryHint: 'None.', ...reply.error } });
      return send(reply.status, reply.text ?? reply.body);
    };
    globalThis.fetch = async (input, init) => {
      try {
        return answer(paths[String(input).slice(config.apiBase.length)] ?? String(input), init?.body ? JSON.parse(init.body as string) as Json : null);
      } catch (error) {
        if (!(error instanceof TypeError && error.message === 'connection lost')) problems.push(error);
        throw error;
      }
    };
    const { flush, result } = await runSyncCycle(config);
    if (problems.length > 0) throw problems[0];
    expect(waiting, `${at}: requests never made`).toEqual([]);
    expect(flush.halted || !result.online ? 'failed' : 'idle', `${at}: ends`).toBe(ends);
  }

  if (scenario['start']) await sync([{ call: 'snapshot', reply: { snapshot: scenario['start'], at: 10 } }], 'idle', 'start');
  for (const [index, step] of (scenario['steps'] as Json[]).entries()) {
    const at = `step ${index + 1}`;
    if (step['commit']) {
      const intents = (step['commit'] as unknown[]).map(raw => {
        const parsed = parseSchema(IntentSchema, raw);
        if (!parsed.ok) throw new Error(`${at}: bad intent ${JSON.stringify(parsed.error)}`);
        return parsed.value;
      });
      await queueIntents(intents, config.apiBase);
      await noteQueued();
    } else if (step['sync']) {
      await sync(step['sync'], step['ends'], at);
    } else if (step['retry'] || step['discard']) {
      const target = (await idbGetRetainedOps()).find(r => number(r.op.commandId) === (step['retry'] ?? step['discard']));
      expect(target, `${at}: retained command`).toBeDefined();
      if (step['retry']) await retryRetainedOp(target!.id!, config.apiBase);
      else await discardRetainedOp(target!.id!);
      await noteQueued();
    } else if (step['expect']) {
      const want = step['expect'] as Json;
      const known = Object.keys(want).filter(key => !['queue', 'retained', 'tasks', 'projects', 'duties', 'tags', 'filters', 'links'].includes(key));
      expect(known, `${at}: unknown expectations`).toEqual([]);
      if (want['queue']) expect((await idbGetPendingOps()).map(op => ({ command: number(op.commandId), base: op.base, attempts: op.attempts })), `${at}: queue`).toMatchObject(want['queue']);
      if (want['retained']) expect((await idbGetRetainedOps()).map(r => ({ command: number(r.op.commandId), ...r.reason })), `${at}: retained`).toMatchObject(want['retained']);
      const view = await loadView(config.apiBase);
      for (const [key, rows] of [['tasks', view.tasks], ['projects', view.projects], ['duties', view.duties], ['tags', view.tags], ['filters', view.filters]] as const) {
        if (!want[key]) continue;
        expect(rows.map(row => row.id).sort(), `${at}: ${key}`).toEqual(Object.keys(want[key]).sort());
        expect(Object.fromEntries(rows.map(row => [row.id, row])), `${at}: ${key}`).toMatchObject(want[key]);
      }
      if (want['links']) expect(view.links.map(l => [l.from_task_id, l.to_task_id, l.link_type]).sort(), `${at}: links`).toEqual([...want['links']].sort());
    } else throw new Error(`${at}: unknown step ${Object.keys(step).join()}`);
  }
}

describe('sync parity cases shared with Android', () => {
  for (const scenario of fixture.scenarios) it(scenario['name'], () => run(expand(scenario)));
});
