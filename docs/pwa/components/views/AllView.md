# pwa/src/components/views/AllView.tsx

## Components

**`AllView`** — The "All Tasks" view, a single centered column (`--col-width`, 680 px) like the Android list screen. Displays tasks under one of four status chips (Ready / Deferred / Someday / Done) with running counts; the Ready tab additionally splits into ready and blocked groups. Supports task creation from the filter input, sorting by readiness/due/project, project filtering, and a `Defer` action (shortcut `d`) that opens an inline `DeferMenu` above the list. A keyboard cursor (`j`/`k`, highlighted as `.list-row.selected`) starts on the first ready task and follows the task last opened; `x`, `f`, `d`, `e` and `o` act on it, and `/` or `c` focuses the filter. List item meta slots render `TaskFlow.metaLabel` as a badge when present, otherwise they fall back to the readiness score track.

Opening a task (click, or `o` on the highlighted row) sets `detailTaskId`, and `App` then renders `DetailView` full-width in the same centered column; there is no side-by-side detail panel. `j`/`k` move a local highlight (`cursorId`) that only counts while that row is visible, so `x`/`f`/`d`/`e`/`o` act on the highlighted row, or the first row when the highlight is gone.

## See Also

- [[DeferMenu]] — inline defer popover above the list
- [[TaskStack]] — used where task rows have in-section blocking relationships
- [[taskFlow]] — `deriveTaskFlow` drives status chips and `metaLabel` badge copy
- [[readiness]] — Ready/Blocked split uses `isReady` and `hasActiveBlocker`
- [[Markdown]] — sanitized notes renderer (used by DetailView)
