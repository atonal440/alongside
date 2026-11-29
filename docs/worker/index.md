# worker/src/index.ts

Entry point for the Cloudflare Worker. Exports the default `fetch`/`scheduled` handler and the `WorkspaceDO` Durable Object class (`./workspace/WorkspaceDO`).

## Exports / handlers

**`Env`** (interface) — Declares the Cloudflare Worker environment bindings and vars:
- `DB` — D1 database (`alongside-db`) used for OAuth tables long-term and legacy D1 workspace reads/writes when `STORAGE_BACKEND="d1"`.
- `WORKSPACES` — optional Durable Object namespace bound to `WorkspaceDO`.
- `STORAGE_BACKEND` — `'d1' | 'do'` toggle validated via `resolveStorageBackend` (defaults to `'d1'` when unset).
- `MAINTENANCE_READ_ONLY` — when `'true'`, mutating REST (`POST /api/v2/changes`, `POST /api/v2/restore`), UI (`POST /ui/complete/*`), and MCP write tools return `503` with `Retry-After: 5`, while reads skip lazy duty materialization.
- `AUTH_TOKEN` — owner's static bearer token (Worker secret).
- `OAUTH_CLIENTS` — optional JSON list of pre-registered OAuth clients (see [[oauth|worker/src/oauth.ts]]).

**Default export** — Top-level `fetch` and `scheduled` handlers:
- Responds to `OPTIONS` with CORS headers (`Access-Control-Allow-Origin: *`).
- Dispatches `/oauth/*` via `handleOAuthRequest`.
- Serves dev harness pages at `/dev/app` and `/dev/app-html`.
- Enforces `Authorization: Bearer <token>` on `/api/*` and `/mcp*` (`AUTH_TOKEN` everywhere; OAuth access tokens on `/mcp` and `/mcp/admin` only, returning `401` or `403 insufficient_scope` with `WWW-Authenticate` on failure). Enforces URL HMAC signatures on `/ui/*`.
- Routes `/api/admin/migrate-d1-to-do` (owner-only, bypassing maintenance read-only and client gates) to `handleMigrateD1ToDo`.
- Resolves `DoWorkspaceBackend` (`STORAGE_BACKEND="do"`) or `D1WorkspaceBackend` (`STORAGE_BACKEND="d1"`), then dispatches `/api/*` (after client protocol gates), `/mcp*`, `/ui/*`, or returns `200` `{ "name": "alongside", "version": "1.0.0" }` for other paths.
- `scheduled` runs `handleScheduled(env)` to materialize due duties on the active backend (skipped during `MAINTENANCE_READ_ONLY="true"`) and purge expired OAuth codes/tokens.
