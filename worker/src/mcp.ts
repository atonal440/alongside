import * as v from 'valibot';
import { PRIORITIES } from '@shared/parse';
import { ESTIMATE_MINUTES_MAX, TASK_TAGS_MAX } from '@shared/wire/rows';
import { COMMAND_TOOLS } from './commands';
import { CommandError } from './domain/commands';
import { DomainOperationError } from './domain/errors';
import { FOUNDATION_TOOLS, FoundationInputError } from './foundation';
import { presentRows } from './present';
import { READ_TOOLS } from './reads';
import { ADMIN_TOOL_NAMES, annotate } from './toolSurface';
import type { WorkspaceClient } from './workspace/doBackend';

const JsonRpcIdSchema = v.optional(v.union([v.string(), v.number(), v.null()]));
const McpRequestSchema = v.object({
  jsonrpc: v.literal('2.0'),
  id: JsonRpcIdSchema,
  method: v.pipe(v.string(), v.minLength(1)),
  params: v.optional(v.record(v.string(), v.unknown())),
});
const ToolCallParamsSchema = v.object({
  name: v.pipe(v.string(), v.minLength(1)),
  arguments: v.optional(v.record(v.string(), v.unknown())),
});

const PORTABLE_TOOLS = new Set(['export_workspace', 'restore_workspace', 'get_workspace_snapshot', 'get_workspace_delta']);
export const MUTATING_MCP_TOOLS = new Set([
  'apply_changes',
  'restore_workspace',
  'add_task',
  'complete_task',
  'defer_task',
  'update_task',
  'focus_task',
]);

function mcpResponse(id: string | number | null | undefined, result: unknown) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

function mcpError(id: string | number | null | undefined, code: number, message: string, status = 200) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const SERVER_INSTRUCTIONS = `
Alongside stores tasks, projects, tags, saved filters, links, focus windows and a change history. It does not prescribe a workflow; follow the user's own.

Reading: catch_up says what changed since an earlier call and where things stand. It is the cheapest first read for a scheduled or repeated check: save its cursor, pass it as since next time, and use find or get_context only for what it points to. find lists tasks, projects or tags (sort, order and filters such as focused, tags and priority are arguments), get_context reads one entity with its neighborhood, get_history reads past changes. A saved filter is a named question that both apps show as a view; find runs one with filter_id, or an unsaved one with query.
Writing: the verbs (add_task, complete_task, and so on) and apply_changes all go through the same planner. Pass a commandId so a retry replays the first result instead of repeating the change.
Preferences are stored values the user has set; get_context({ entity: "preferences" }) reads them and apply_changes with a preference.set command changes one when the user asks.
`.trim();

const priorityArg = { type: 'string', enum: [...PRIORITIES], description: 'How much it matters, separate from its dates. "none" means not judged.' };
const tagsArg = (note: string) => ({ type: 'array', maxItems: TASK_TAGS_MAX, items: { type: 'string' }, description: `Tag names or IDs, e.g. ["errands", "phone"]. Names match without regard to case, and a name not in use yet creates the tag. ${note}` });

const TOOL_DEFS = [
  ...FOUNDATION_TOOLS,
  ...COMMAND_TOOLS,
  ...READ_TOOLS,
  {
    name: 'add_task',
    description: 'Creates a one-off task in pending status. For repeating work, create a duty with preview_changes / apply_changes (command duty.create; see describe_commands family "duty") instead of a task. Set task_type "plan" for tasks needing a planning conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        commandId: { type: 'string', description: 'Optional c_… ID. Retrying with the same ID and arguments replays the first result instead of repeating the change.' },
        title: { type: 'string', description: 'Short, actionable title.' },
        notes: { type: 'string', description: 'Additional context or links.' },
        due_date: { type: 'string', description: 'The target: when to aim to finish. ISO 8601 date or datetime. A bare date is all-day (stored at noon UTC); a full datetime is a timed target. Use deadline for a hard boundary. Omit for undated.' },
        task_type: { type: 'string', enum: ['action', 'plan'], description: '"action" (default) or "plan".' },
        project_id: { type: 'string', description: 'Associate with a project.' },
        kickoff_note: { type: 'string', description: 'Where to start next time.' },
        priority: priorityArg,
        estimate_minutes: { type: 'integer', minimum: 1, maximum: ESTIMATE_MINUTES_MAX, description: 'How long it should take.' },
        tags: tagsArg('Tags cut across projects.'),
        parent_id: { type: 'string', description: 'Make this a subtask of that task. The parent must be in the same project (set project_id to match). Nests up to 32 deep.' },
        position: { type: 'number', description: 'Sort key among siblings, ascending. Only used with parent_id.' },
        deadline: { type: 'string', description: 'Hard deadline, distinct from due_date (the target to aim for). A bare YYYY-MM-DD allows completion throughout that local day; an ISO datetime with offset is a moment. Needs timezone or a workspace timezone.' },
        available_from: { type: 'string', description: 'Earliest permitted start, independent of deferral. YYYY-MM-DD opens at the start of that local day; an ISO datetime with offset is a moment. Needs timezone or a workspace timezone.' },
        timezone: { type: 'string', description: 'IANA zone for deadline and available_from (e.g. America/Los_Angeles). Defaults to the workspace timezone.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'complete_task',
    description: 'Marks a task done. Subtasks must be done first. Repeating work is a duty: its occurrences are created on the calendar independently of completion, so completing one does not create the next.',
    inputSchema: {
      type: 'object',
      properties: {
        commandId: { type: 'string', description: 'Optional c_… ID. Retrying with the same ID and arguments replays the first result instead of repeating the change.' },
        expectedRevision: { type: 'integer', minimum: 0, description: 'Optional. Refuse the change if the task is no longer at this revision (see get_context).' },
        task_id: { type: 'string' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'defer_task',
    description: 'Hides a task. Use kind="until" with an ISO timestamp to defer temporarily, or kind="someday" to defer indefinitely.',
    inputSchema: {
      type: 'object',
      properties: {
        commandId: { type: 'string', description: 'Optional c_… ID. Retrying with the same ID and arguments replays the first result instead of repeating the change.' },
        expectedRevision: { type: 'integer', minimum: 0, description: 'Optional. Refuse the change if the task is no longer at this revision (see get_context).' },
        task_id: { type: 'string' },
        kind: { type: 'string', enum: ['until', 'someday'], description: '"until" reappears at the given timestamp; "someday" hides indefinitely.' },
        until: { type: 'string', description: 'ISO 8601 timestamp with timezone. Required when kind="until".' },
      },
      required: ['task_id', 'kind'],
    },
  },
  {
    name: 'update_task',
    description: 'Updates fields on an existing task. Only included fields change.',
    inputSchema: {
      type: 'object',
      properties: {
        commandId: { type: 'string', description: 'Optional c_… ID. Retrying with the same ID and arguments replays the first result instead of repeating the change.' },
        expectedRevision: { type: 'integer', minimum: 0, description: 'Optional. Refuse the change if the task is no longer at this revision (see get_context).' },
        task_id: { type: 'string' },
        title: { type: 'string' },
        notes: { type: 'string', description: 'Replaces existing notes.' },
        status: { type: 'string', enum: ['pending'], description: 'Use complete_task for "done", defer_task to defer, focus_task to put front-of-mind. Only valid value is "pending" (to reset a task).' },
        due_date: { type: 'string', description: 'The target: when to aim to finish. ISO 8601 date or datetime. A bare date is all-day (stored at noon UTC); a full datetime is a timed target. Use deadline for a hard boundary.' },
        task_type: { type: 'string', enum: ['action', 'plan'] },
        project_id: { type: ['string', 'null'], description: 'Move to project, or null to remove. Its subtasks move along.' },
        kickoff_note: { type: 'string', description: 'Where to start next time.' },
        session_log: { type: 'string', description: 'What happened this session.' },
        priority: priorityArg,
        estimate_minutes: { type: ['integer', 'null'], minimum: 1, maximum: ESTIMATE_MINUTES_MAX, description: 'How long it should take; null clears it.' },
        tags: tagsArg('Replaces the whole list; [] clears it.'),
        parent_id: { type: ['string', 'null'], description: 'Make this a subtask of that task (same project, no loops, up to 32 deep), or null to make it top level.' },
        position: { type: ['number', 'null'], description: 'Sort key among siblings, ascending; null clears it.' },
        deadline: { type: ['string', 'null'], description: 'Hard deadline, distinct from due_date (the target to aim for). YYYY-MM-DD or ISO datetime with offset; null clears it. Needs timezone or a workspace timezone.' },
        available_from: { type: ['string', 'null'], description: 'Earliest permitted start, independent of deferral. YYYY-MM-DD or ISO datetime with offset; null clears it.' },
        timezone: { type: 'string', description: 'IANA zone for deadline and available_from. Defaults to the workspace timezone.' },
        focused_until: { type: ['string', 'null'], description: 'ISO 8601 timestamp. Set to null to clear focus.' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'focus_task',
    description: 'Puts a task front-of-mind for a time window (default 3 hours). Focus decays automatically — no cleanup needed.',
    inputSchema: {
      type: 'object',
      properties: {
        commandId: { type: 'string', description: 'Optional c_… ID. Retrying with the same ID and arguments replays the first result instead of repeating the change.' },
        expectedRevision: { type: 'integer', minimum: 0, description: 'Optional. Refuse the change if the task is no longer at this revision (see get_context).' },
        task_id: { type: 'string' },
        hours: { type: 'number', description: 'How long to keep focus, greater than 0 and no more than 24 hours. Defaults to 3.' },
      },
      required: ['task_id'],
    },
  },
];

const isSharedDef = (name: string) =>
  FOUNDATION_TOOLS.some(tool => tool.name === name) || COMMAND_TOOLS.some(tool => tool.name === name);
/** Foundation and command tools the default endpoint lists; the rest are admin-only or REST-only. */
const DEFAULT_SHARED_TOOL_NAMES: readonly string[] = ['get_capabilities', 'resolve_time', 'preview_changes', 'apply_changes'];

/** Default `/mcp` list. Export, restore and the sync reads live on `/mcp/admin` or REST only. */
export const TOOLS = TOOL_DEFS
  .filter(tool => !isSharedDef(tool.name) || DEFAULT_SHARED_TOOL_NAMES.includes(tool.name))
  .map(tool => annotate(tool));

/** Opt-in `/mcp/admin` list: export, restore, and the reads restore depends on. */
export const ADMIN_TOOLS = ADMIN_TOOL_NAMES.map(name => {
  const tool = TOOL_DEFS.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`Admin tool ${name} is not registered.`);
  return annotate(tool);
});

export type McpSurface = 'default' | 'admin';

export async function handleMcpRequest(
  request: Request,
  workspace: WorkspaceClient,
  surface: McpSurface = 'default',
  options: { readOnly?: boolean } = {},
): Promise<Response> {
  const admin = surface === 'admin';
  const endpoint = admin ? '/mcp/admin' : '/mcp';
  if (request.method === 'GET') {
    return new Response(`event: endpoint\ndata: ${endpoint}\n\n`, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    });
  }
  if (request.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return mcpError(null, -32700, 'Parse error: body must be valid JSON.');
  }
  const parsedBody = v.safeParse(McpRequestSchema, rawBody);
  if (!parsedBody.success) {
    const id = rawBody !== null && typeof rawBody === 'object' && ('id' in rawBody)
      ? (rawBody as { id?: string | number | null }).id
      : null;
    return mcpError(id, -32600, 'Invalid Request: expected JSON-RPC 2.0 object with string method.');
  }
  const body = parsedBody.output;

  switch (body.method) {
    case 'initialize':
      return mcpResponse(body.id, {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        serverInfo: { name: admin ? 'alongside-admin' : 'alongside', version: '1.0.0' },
        ...(admin ? {} : { instructions: SERVER_INSTRUCTIONS }),
      });

    case 'tools/list':
      return mcpResponse(body.id, { tools: admin ? ADMIN_TOOLS : TOOLS });

    case 'tools/call': {
      const parsedParams = v.safeParse(ToolCallParamsSchema, body.params);
      if (!parsedParams.success) {
        return mcpError(body.id, -32602, 'Invalid params: expected { name: string, arguments?: object }.');
      }
      const params = parsedParams.output;
      try {
        const listed = admin ? ADMIN_TOOLS : TOOLS;
        if (!listed.some(tool => tool.name === params.name)) throw new Error(`Unknown tool: ${params.name}`);
        if (options.readOnly && MUTATING_MCP_TOOLS.has(params.name)) {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id ?? null,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Workspace is temporarily read-only for storage maintenance. Retry shortly.' }],
                structuredContent: {
                  contractVersion: 2,
                  error: {
                    code: 'maintenance_read_only',
                    path: [],
                    message: 'Workspace is temporarily read-only for storage maintenance. Retry shortly.',
                    retryable: true,
                    recoveryHint: 'Wait a few seconds and retry the request.',
                  },
                },
              },
            }),
            {
              status: 503,
              headers: {
                'Content-Type': 'application/json',
                'Retry-After': '5',
              },
            },
          );
        }
        const raw = await workspace.callMcpTool(params.name, params.arguments ?? {}, options);
        // Portable documents and the sync feed keep the stored spelling so they restore exactly.
        const result = PORTABLE_TOOLS.has(params.name) ? raw : presentRows(raw);
        return mcpResponse(body.id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
        });
      } catch (e) {
        if (e instanceof DomainOperationError && e.appError.kind === 'capacity_exceeded') {
          return mcpResponse(body.id, { isError: true, content: [{ type: 'text', text: e.message }], structuredContent: { error: { code: 'capacity_exceeded', requiredStatements: e.appError.requiredStatements, limit: e.appError.limit, retryable: false, recoveryHint: 'Reduce the atomic scope; replacement imports cannot be split into independent wipes.' } } });
        }
        if (e instanceof FoundationInputError || e instanceof CommandError) {
          return mcpResponse(body.id, { isError: true, content: [{ type: 'text', text: e.message }], structuredContent: { contractVersion: 2, error: e.detail } });
        }
        const msg = e instanceof Error ? e.message : 'Unknown error';
        return mcpError(body.id, -32000, msg);
      }
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return mcpResponse(body.id, {});

    default:
      return mcpError(body.id, -32601, `Method not found: ${body.method}`);
  }
}
