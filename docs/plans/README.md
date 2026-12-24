# Implementation plans

Active roadmap and design plans that still contain unshipped work:

- [Power-user todo model and LLM tools](power-user-todo.md): master architecture
  for the task/temporal/hierarchy model, timeblocks, reminders, reliability, and
  LLM tools (remaining open slices include tags/priority/estimates, timeblocks,
  and later refinements).
- [Implementation checklist](power-user-todo-implementation-todo.md): slice
  breakdown and acceptance criteria for the remaining roadmap work.
- [Projects, subprojects and saved filters](projects-and-filters.md): built, shared
  with tags, priority and estimates.
- [Day planner](day-planner.md): Google Calendar events are on the PWA timeline;
  Android, free time, time blocks and suggestions come next.
- [Reminders](reminders.md): Slice 5 design notes (`WorkspaceDO` alarm
  dispatcher, inbox firings, and Android alarm integration). Note that Web Push
  for the PWA has since been retired; notification delivery targets Android
  alarms plus the reminder inbox.

These documents describe design direction and remaining slices rather than a
guarantee of shipped behavior; reference docs in [overview](../overview.md),
[api](../api.md), and [mcp-tools](../mcp-tools.md) describe shipped contracts.
Earlier plans for shipped foundations (duties, type-driven safety, PWA type
safety, Durable Objects migration, MCP surface, PWA duties screen, and the
historical roadmap checklist) have been retired.
