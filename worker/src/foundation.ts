import { invalidInput, type FoundationError } from './domain/temporalFoundation';
import { readJson } from './parse/request';
import type { WorkspaceClient } from './workspace/doBackend';

const timezone = { type: 'string', description: 'Canonical IANA timezone or UTC. If omitted, workspace setting or explicitly reported UTC fallback.' };
const disambiguation = { type: 'string', enum: ['earlier', 'later', 'reject'], description: 'One-off fold selection. Default reject; gaps always return alternatives.' };
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const time = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' };
const at = { type: 'string', description: 'ISO instant including offset or Z; normalized to minute UTC.' };
const point = { oneOf: [
  { type: 'object', properties: { kind: { const: 'date' }, date, timezone }, required: ['kind', 'date', 'timezone'], additionalProperties: false },
  { type: 'object', properties: { kind: { const: 'instant' }, at, timezone }, required: ['kind', 'at', 'timezone'], additionalProperties: false },
] };

export const FOUNDATION_TOOLS = [
  { name: 'get_capabilities', description: 'Discover implemented contracts, limits, server time, interpreted zone and delivery readiness. No writes.', inputSchema: { type: 'object', properties: { timezone }, additionalProperties: false } },
  { name: 'resolve_time', description: 'Resolve structured wall time, date boundary, or elapsed/calendar offset. No writes. Folds require explicit choice; gaps return alternatives.', inputSchema: {
    type: 'object', oneOf: [
      { properties: { kind: { const: 'wall_time' }, date, time, timezone, disambiguation }, required: ['kind', 'date', 'time'], additionalProperties: false },
      { properties: { kind: { const: 'date_boundary' }, date, role: { enum: ['available_from', 'target', 'deadline'] }, timezone }, required: ['kind', 'date', 'role'], additionalProperties: false },
      { properties: { kind: { const: 'offset' }, point, offset: { oneOf: [
        { type: 'object', properties: { kind: { const: 'elapsed_minutes' }, minutes: { type: 'integer', minimum: -525600, maximum: 525600 } }, required: ['kind', 'minutes'], additionalProperties: false },
        { type: 'object', properties: { kind: { const: 'calendar_days' }, days: { type: 'integer', minimum: -3660, maximum: 3660 }, localTime: time }, required: ['kind', 'days', 'localTime'], additionalProperties: false },
      ] }, dateAnchorTime: { ...time, description: 'Required only for elapsed offsets from a date point; forbidden otherwise.' }, disambiguation }, required: ['kind', 'point', 'offset'], additionalProperties: false,
        allOf: [{ oneOf: [
          { properties: { point: { properties: { kind: { const: 'date' } } }, offset: { properties: { kind: { const: 'elapsed_minutes' } } } }, required: ['dateAnchorTime'] },
          { properties: { point: { properties: { kind: { const: 'instant' } } }, offset: { properties: { kind: { const: 'elapsed_minutes' } } } }, not: { required: ['dateAnchorTime'] } },
          { properties: { offset: { properties: { kind: { const: 'calendar_days' } } } }, not: { required: ['dateAnchorTime'] } },
        ] }],
      },
    ],
  } },
];

export class FoundationInputError extends Error {
  constructor(public readonly detail: FoundationError) { super(detail.message); }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function handleFoundationRequest(
  request: Request,
  url: URL,
  workspace: WorkspaceClient,
): Promise<Response | null> {
  const route = [
    ['GET', '/api/v2/capabilities', 'get_capabilities'],
    ['POST', '/api/v2/resolve-time', 'resolve_time'],
  ].find(([method, path]) => method === request.method && path === url.pathname);
  if (!route) return null;
  try {
    let args: unknown;
    if (request.method === 'GET') {
      const values: Record<string, string> = {};
      for (const [key, value] of url.searchParams) {
        if (key in values) throw new FoundationInputError(invalidInput([{ code: 'duplicate_key', path: [key], message: 'Duplicate query parameter.' }]));
        values[key] = value;
      }
      args = values;
    } else {
      if (url.search) throw new FoundationInputError(invalidInput([{ code: 'unknown_key', path: ['query'], message: 'This endpoint does not accept query parameters.' }]));
      const parsed = await readJson(request);
      if (!parsed.ok) throw new FoundationInputError(invalidInput(parsed.error));
      args = parsed.value;
    }
    return json(await workspace.callFoundationTool(route[2]!, args));
  } catch (error) {
    if (error instanceof FoundationInputError) return json({ contractVersion: 2, error: error.detail }, 400);
    throw error;
  }
}
