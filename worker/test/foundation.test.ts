import { describe, expect, it } from 'vitest';
import { parseSchema } from '@shared/parse';
import { CapabilitiesSchema, TimeResolutionSchema, parseFoundationErrorEnvelope } from '@shared/wire/planning';
import worker from '../src/index';
import { handleMcpRequest } from '../src/mcp';
import { createTestWorkspace } from './helpers/testWorkspace';

const now = '2026-09-30T23:00:00.123Z';
const req = (method: string, path: string, body?: unknown) =>
  new Request(`https://alongside.test${path}`, {
    method,
    headers: { Authorization: 'Bearer owner-token', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('Slice 1 REST/MCP foundation', () => {
  it('reports explicit UTC fallback and honest feature/delivery gates', async () => {
    const ws = createTestWorkspace();
    try {
      const capabilities = await ws.engine.callFoundationTool('get_capabilities', {}, now);
      expect(parseSchema(CapabilitiesSchema, capabilities).ok).toBe(true);
      expect(capabilities).toMatchObject({
        serverNow: now,
        timezone: 'UTC',
        timezoneSource: 'fallback_utc',
        setupRequired: true,
        features: { reliableCommands: true, taskDates: true, reminders: true, deltaSync: true },
        clientProtocol: { current: 11, minimumWrite: 11, minimumSyncRead: 11 },
        delivery: { inbox: 'available', backgroundEnabled: true },
      });
    } finally { ws.close(); }
  });

  it('reads and validates stored settings and supports explicit request zones', async () => {
    const ws = createTestWorkspace();
    try {
      ws.sql.exec(`INSERT INTO planning_settings VALUES (1, 'America/Los_Angeles', 15, 0, '${now}', '${now}'); INSERT INTO planning_working_hours VALUES (1, 1, '09:00', '17:00');`);
      expect(await ws.engine.getPlanningSettings()).toMatchObject({ timezone: 'America/Los_Angeles', workingHours: [{ weekday: 1, start: '09:00', end: '17:00' }], bufferMinutes: 15, revision: 0 });
      expect(await ws.engine.callFoundationTool('get_capabilities', {}, now)).toMatchObject({ timezoneSource: 'workspace', setupRequired: false });
      expect(await ws.engine.callFoundationTool('get_capabilities', { timezone: 'Pacific/Kiritimati' }, now)).toMatchObject({ timezone: 'Pacific/Kiritimati', timezoneSource: 'request' });
      ws.sql.exec("UPDATE planning_settings SET timezone = 'Bogus/Zone'");
      await expect(ws.engine.getPlanningSettings()).rejects.toThrow('validation');
    } finally { ws.close(); }
  });

  it('shares resolution and structured errors between REST and MCP', async () => {
    const ws = createTestWorkspace();
    try {
      const args = { kind: 'wall_time', date: '2026-11-01', time: '01:30', timezone: 'America/Los_Angeles' };
      const rest = await worker.fetch(req('POST', '/api/v2/resolve-time', args), ws.env);
      expect(rest.status).toBe(400);
      const errorBody = await rest.json();
      expect(errorBody).toMatchObject({ contractVersion: 2, error: { code: 'ambiguous_local_time', retryable: false } });
      expect(parseFoundationErrorEnvelope(errorBody).ok).toBe(true);

      const rpc = req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'resolve_time', arguments: args } });
      const response = await handleMcpRequest(rpc, ws.engine);
      expect(await response.json()).toMatchObject({ result: { isError: true, structuredContent: { error: { code: 'ambiguous_local_time' } } } });

      const result = await ws.engine.callFoundationTool('resolve_time', { ...args, disambiguation: 'later' }, now);
      expect(parseSchema(TimeResolutionSchema, result).ok).toBe(true);
      expect(result).toMatchObject({ at: '2026-11-01T09:30:00Z' });
    } finally { ws.close(); }
  });

  it.each([
    ['GET', '/api/v2/capabilities?timezone=UTC&timezone=UTC', undefined],
    ['GET', '/api/v2/capabilities?unknown=true', undefined],
    ['POST', '/api/v2/resolve-time', { kind: 'wall_time', date: '2026-09-30', time: '09:00', extra: 'x' }],
    ['POST', '/api/v2/resolve-time', { kind: 'wall_time', date: '2026-09-30', time: '09:00', timezone: null }],
    ['POST', '/api/v2/resolve-time?timezone=UTC', { kind: 'wall_time', date: '2026-09-30', time: '09:00' }],
  ])('rejects strict boundary violation %s %s', async (method, path, body) => {
    const ws = createTestWorkspace();
    try {
      expect((await worker.fetch(req(method, path, body), ws.env)).status).toBe(400);
    } finally { ws.close(); }
  });

  it('keeps malformed JSON and wrong methods/paths from dispatching', async () => {
    const ws = createTestWorkspace();
    try {
      const request = new Request('https://alongside.test/api/v2/resolve-time', {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token' },
        body: '{',
      });
      expect((await worker.fetch(request, ws.env)).status).toBe(400);
      for (const path of ['/api/v2/resolve-time/', '/api/v2/capabilities']) {
        expect((await worker.fetch(req('POST', path, {}), ws.env)).status).toBe(404);
      }
    } finally { ws.close(); }
  });
});

describe('planning schema constraints', () => {
  it('constrains settings and working hours', () => {
    const ws = createTestWorkspace();
    try {
      expect(ws.sql.prepare('SELECT * FROM planning_settings').all()).toEqual([]);
      expect(() => ws.sql.exec(`INSERT INTO planning_settings VALUES(2,'UTC',0,0,'${now}','${now}')`)).toThrow(/CHECK/);
      ws.sql.exec(`INSERT INTO planning_settings VALUES(1,'UTC',0,0,'${now}','${now}')`);
      expect(() => ws.sql.exec('UPDATE planning_settings SET revision = -1')).toThrow(/CHECK/);
      expect(() => ws.sql.exec('UPDATE planning_settings SET revision = 0.5')).toThrow(/CHECK/);
      expect(() => ws.sql.exec('UPDATE planning_settings SET buffer_minutes = 0.5')).toThrow(/CHECK/);
      expect(() => ws.sql.exec("INSERT INTO planning_working_hours VALUES(1,1,'09:00','09:00')")).toThrow(/CHECK/);
      expect(() => ws.sql.exec("INSERT INTO planning_working_hours VALUES(1,8,'09:00','17:00')")).toThrow(/CHECK/);
      expect(() => ws.sql.exec("INSERT INTO planning_working_hours VALUES(1,1,'29:00','30:00')")).toThrow(/CHECK/);
    } finally { ws.close(); }
  });
});

it.each([
  [{ kind: 'elapsed_minutes', minutes: 0 }, { kind: 'date', date: '2026-11-01', timezone: 'America/Los_Angeles' }, '01:30', ['dateAnchorTime']],
  [{ kind: 'calendar_days', days: 1, localTime: '01:30' }, { kind: 'date', date: '2026-10-31', timezone: 'America/Los_Angeles' }, undefined, ['offset', 'localTime']],
])('offset DST errors report the submitted field', async (offset, point, dateAnchorTime, path) => {
  const ws = createTestWorkspace();
  try {
    const input = { kind: 'offset', offset, point, ...(dateAnchorTime === undefined ? {} : { dateAnchorTime }) };
    await expect(ws.engine.callFoundationTool('resolve_time', input, now)).rejects.toMatchObject({ detail: { code: 'ambiguous_local_time', path } });
  } finally { ws.close(); }
});

it.each([
  [{ kind: 'date', date: '9999-12-31', timezone: 'UTC' }, { kind: 'calendar_days', days: 1, localTime: '09:00' }, ['offset', 'days']],
  [{ kind: 'instant', at: '9999-12-31T23:59:00Z', timezone: 'UTC' }, { kind: 'elapsed_minutes', minutes: 1 }, ['offset', 'minutes']],
  [{ kind: 'instant', at: '9999-12-31T23:59:00Z', timezone: 'Pacific/Kiritimati' }, { kind: 'calendar_days', days: 0, localTime: '09:00' }, ['offset', 'days']],
])('offset range errors name submitted fields', async (point, offset, path) => {
  const ws = createTestWorkspace();
  try {
    await expect(ws.engine.callFoundationTool('resolve_time', { kind: 'offset', point, offset }, now)).rejects.toMatchObject({ detail: { code: 'time_out_of_range', path } });
  } finally { ws.close(); }
});

it.each([
  ['UTC', '9999-12-31T00:00:00Z'],
  ['Pacific/Kiritimati', '9999-12-30T10:00:00Z'],
])('resolves a valid availability start without requiring the unsupported end (%s)', async (timezone, at) => {
  const ws = createTestWorkspace();
  try {
    expect(await ws.engine.callFoundationTool('resolve_time', { kind: 'date_boundary', date: '9999-12-31', role: 'available_from', timezone }, now)).toMatchObject({ at, comparison: 'inclusive' });
  } finally { ws.close(); }
});

it.each([
  ['0001-01-01T00:00:00Z', 'Etc/GMT+12', 1, '0001-01-01T21:00:00Z'],
  ['9999-12-31T23:59:00Z', 'Pacific/Kiritimati', -1, '9999-12-30T19:00:00Z'],
])('allows calendar offsets to re-enter the supported AD range (%s)', async (at, timezone, days, expected) => {
  const ws = createTestWorkspace();
  try {
    expect(await ws.engine.callFoundationTool('resolve_time', { kind: 'offset', point: { kind: 'instant', at, timezone }, offset: { kind: 'calendar_days', days, localTime: '09:00' } }, now)).toMatchObject({ at: expected });
  } finally { ws.close(); }
});
