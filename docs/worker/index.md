# worker/src/index.ts

Top-level Cloudflare Worker entrypoint that authenticates requests, gates browser client protocols, and dispatches routes into the single-user `WorkspaceDO` SQLite Durable Object.

**`Env`** (interface) — Declares the Cloudflare Worker environment bindings and vars:
- `WORKSPACES` — Durable Object namespace bound to `WorkspaceDO` (`resolveWorkspaceStub(env)` uses stub name `'default'`).
- `AI` — optional Workers AI binding (`@cf/google/gemma-4-26b-a4b-it`) for `POST /api/v2/quick-add/interpret`.
- `QUICK_ADD_DAILY_LIMIT` — UTC daily interpretation limit string (defaults to `'300'`, configured in `wrangler.toml`).
- `MAINTENANCE_READ_ONLY` — when `'true'`, mutating REST (`POST /api/v2/changes`, `POST /api/v2/restore`, `POST /api/v2/reminders/actions`) and mutating MCP tools return `503` (`maintenance_read_only`) with `Retry-After: 5`, while reads skip lazy duty materialization.
- `AUTH_TOKEN` — owner's static bearer token (Worker secret).
- `EMAIL_CAPTURE_SENDERS` — optional secret: the owner's own addresses; email capture is off without it (see [[email-capture|worker/src/emailCapture.ts]]).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — optional secrets: the Google client for [reading the calendar](calendar.md), which is off without them.
- `OAUTH_CLIENTS` — optional JSON list of pre-registered OAuth clients (see [[oauth|worker/src/oauth.ts]]).

**Default export** — `fetch`, `scheduled` and `email` handlers:
- Responds to `OPTIONS` with CORS headers (`Access-Control-Allow-Origin: *`).
- Dispatches `/oauth/*` via `handleOAuthRequest` backed by `WorkspaceDO`'s `OAuthStore`.
- Enforces `Authorization: Bearer <token>` on `/api/*` and `/mcp*` (`AUTH_TOKEN` everywhere; OAuth access tokens on `/mcp` (`mcp` scope) and `/mcp/admin` (`mcp:admin` scope), returning `401` or `403 insufficient_scope` with `WWW-Authenticate` on failure). OAuth tokens never open `/api/*`.
- Routes `/api/*` through `checkClientGate` and `checkSyncReadGate` (`426 upgrade_required` for stale browser clients), then dispatches foundation endpoints (`capabilities`, `resolve-time`), `/api/v2/quick-add/interpret`, `/api/v2/reminders/*` (owner-only `AUTH_TOKEN`), and v2 command/sync/export/restore routes (`handleCommandRequest`).
- Dispatches `/mcp` (13 daily tools) and `/mcp/admin` (4 backup/restore tools, `AUTH_TOKEN` or `mcp:admin` OAuth scope) via `handleMcpRequest`, or returns `200` `{ "name": "alongside", "version": "1.0.0" }` for other paths.
- `scheduled` calls `handleScheduled(env)` inside `WorkspaceDO` to materialize due duties, dispatch missed reminders, and run `pruneRetentionSync` (including expired OAuth rows), skipped when `MAINTENANCE_READ_ONLY="true"`.
- `/api/v2/calendar*` (owner-only) and `GET /google/callback` (no token; tied to a sign-in by its `state`) go to `calendar/routes.ts`. `scheduled` also refreshes the calendar copy.
- `email` files a message sent to the private capture address as a task (`handleInboundEmail`, see [email capture](email-capture.md)).
