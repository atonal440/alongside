# worker/src/mcp.ts

Model Context Protocol (MCP) handler. Exposes the workspace as MCP tools that Claude can call directly. The endpoints are `/mcp` and the opt-in `/mcp/admin`; both speak JSON-RPC 2.0 over `POST`.

## Functions

**`handleMcpRequest(request, workspace, surface = 'default', options = {})`** — Parses the incoming JSON-RPC envelope and dispatches to the appropriate MCP method. `workspace` is the `WorkspaceClient` for the caller's `WorkspaceDO`; `options.readOnly` is set during a maintenance freeze. `GET` returns the SSE endpoint hint and `DELETE` returns 204.

- `initialize` — Returns server info and capability declaration.
- `tools/list` — Enumerates the surface's tools with JSON Schema input definitions and annotations. `surface: 'admin'` (served at `/mcp/admin`) lists only the admin set from `toolSurface.ts`; the default list has the neutral read, preview/apply and quick-verb tools only.
- `tools/call` — Validates the arguments, executes the named tool and returns its result or a JSON-RPC error.

### MCP tools exposed

| Tool | Purpose |
|------|---------|
| `get_capabilities`, `resolve_time` | Temporal foundation (`foundation.ts`) |
| `catch_up`, `find`, `get_context`, `get_history`, `describe_commands` | Reads (`reads.ts`); see `docs/mcp-tools.md` |
| `preview_changes`, `apply_changes` | Plan a batch of commands, then apply it atomically |
| `add_task` | Creates a task in pending status |
| `complete_task` | Marks a task done (requires subtasks done; never creates a successor task) |
| `defer_task` | Hides a pending task. `kind: 'until'` requires an ISO timestamp; `kind: 'someday'` rejects `until` |
| `update_task` | Updates fields on a task (including `status` and `focused_until`) |
| `focus_task` | Sets `focused_until` on a non-deferred pending task; `hours` defaults to 3 and must be greater than 0 and no more than 24 |
| `export_workspace`, `restore_workspace`, `get_workspace_snapshot`, `export_planning_settings` | Admin surface only (`/mcp/admin`) |

## See Also

- [[mcp-tools]] — full parameter and return shape reference for every tool
- [[oauth|worker/oauth.ts]] — how external clients authenticate before calling `/mcp`
