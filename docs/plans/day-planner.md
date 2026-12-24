# Day planner

One view of the day: tasks, reminders, routines and Google Calendar events together. Accepted by Vee on 2026-12-24.

1. **Connect and read Google Calendar.** Built. See [the Worker side](../worker/calendar.md).
2. **Show the events.** Built: on the PWA [timeline](../pwa/task-layouts.md), and what is left of today at the top
   of the Android [task list](../android/overview.md).
3. **Free time.** Hours that are open for tasks, and the free gaps between events in those hours.
4. **Time blocks.** Give a task a place in the day. A block is its own record, so planning never moves a due date.
5. **Suggestions.** Offer places for tasks that have an estimate, for the owner to accept.

Choices that hold for all of it:

- Google is read-only. Alongside's blocks are not written to it.
- Events are not tasks. They stay out of the task sync, the history and backups.
- Assistants see events only when the owner allows it.
- The owner mostly adds and changes tasks by talking to an assistant, so each stage must work through MCP as well as on
  screen.
