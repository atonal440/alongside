# pwa/src/hooks/useHistory.ts

Keeps the browser's Back and Forward buttons in step with app state. Each entry holds `{ view, projectId, detailId, editId }`, parsed with `parseHistoryState` on the way back in. The URL does not change.

- **`pushNav(state)`** adds an entry, unless it equals the current one.
- **`openDetailNav(id, projectId)`** records open details. Moving from one task to another replaces the entry, so there is at most one between the list and the details.
- **`closeDetailNav()`** steps back over that entry.
- **`useHistory()`** restores state on `popstate`. On load it resets the entry to the task list, because a reload keeps the browser's entry while the app starts fresh.

Moving between views goes through `hooks/useNavigate.ts`. Switching layout adds no entry.
