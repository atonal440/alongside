# Implementation plans

Start with the [roadmap checklist](roadmap-checklist.md): everything still to
do, across the plans below, the Android docs and the ideas file.

## Current product direction

- [Power-user todo model and LLM tools](power-user-todo.md): proposed task,
  temporal, hierarchy, reminder, timeblock, recurrence, reliability, and tool
  contracts. Start here for the expanded backend work.
- [Implementation checklist](power-user-todo-implementation-todo.md): ordered
  slices, acceptance criteria, verification, and cross-session handoff.
- [MCP surface](mcp-surface.md): how operations are grouped into MCP tools,
  risk tiers, and the migration of the current tools. Refines §10 of the
  power-user plan.
- [Durable Objects migration](durable-objects-migration.md): architecture
  design and phased cutover plan for moving workspace storage from D1 to a
  SQLite-backed Durable Object (`WorkspaceDO`), with exact-time Alarms and
  Hibernatable WebSockets.
- [PWA duties screen](pwa-duties-screen.md): list, create, edit, pause and end
  repeating series in the PWA (Slice 6 client work).
- [Reminders](reminders.md): Slice 5 sequenced on Durable Object alarms, with
  inbox and Web Push first.

These are plans, not descriptions of implemented features. UI redesign is
deferred. Existing API/reference docs describe shipped contracts.

## Earlier plans and reusable foundations

- [Duties](duties.md) and [checklist](duties-implementation-todo.md): landed
  schema/timed recurrence foundations and earlier work orders. The new plan
  revises date semantics, occurrence identity, catch-up, lookahead, and archival.
- [Type-driven safety](type-driven-safety.md) and
  [checklist](type-driven-safety-implementation-todo.md): domain/op/parse
  architecture to retain and extend.
- [PWA type safety](pwa-type-safety.md) and
  [checklist](pwa-type-safety-implementation-todo.md): boundary parsing and
  local-first foundations to preserve through new sync contracts.
