# worker/src/api.ts

REST API dispatcher for `/api/v2/*` routes. Bearer auth, client protocol gates, admin migration (`/api/admin/migrate-d1-to-do`), and maintenance freeze (`MAINTENANCE_READ_ONLY`) checks run before this dispatcher in `index.ts`.

## Functions

**`handleApiRequest(request, url, db, options?)`** — Main `/api/*` dispatcher accepting either `DB` or a `WorkspaceBackend` (`D1WorkspaceBackend` / `DoWorkspaceBackend`). Routes in order:

1. `handleCommandRequest(request, url, db, { readOnly: options?.readOnly })` — reliable v2 command, snapshot, delta, entity/link read, planning-settings, export, and restore endpoints (`/api/v2/export`, `/api/v2/restore`, `/api/v2/sync/snapshot`, `/api/v2/sync/delta`, `/api/v2/link`, `/api/v2/entity`, `/api/v2/entity-version`, `/api/v2/planning-settings*`, `/api/v2/changes*`).
2. `handleFoundationRequest(request, url, db)` — temporal foundation endpoints (`GET /api/v2/capabilities`, `POST /api/v2/resolve-time`, `POST /api/v2/legacy-dates/preview`).
3. Returns `404` `{ "error": "Not found" }` for everything else, including retired v1 routes (`/api/tasks*`, `/api/projects*`, `/api/action-log`, `/api/export`, `/api/import`).
