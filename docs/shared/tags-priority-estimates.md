---
tags: [shared, worker, commands]
---

# Tags, priority and estimates

Three things a person can say about a task or a routine besides its dates. All are optional, and
none of them hides a task or makes it ready.

| Field | Values | Empty |
| --- | --- | --- |
| `priority` | `low`, `normal`, `high`, `urgent` | `none`: not judged |
| `estimate_minutes` | whole minutes, 1 to 60000 | `null`: unknown, never treated as 0 |
| `tag_ids` | up to 20 tag IDs, stored as sorted JSON text | `[]` |

A tag has a `title` and an optional `position`. Projects say where a task belongs and nest; tags cut
across them and are flat. An ID whose tag is gone is ignored by readers and does not block other edits. Positioned tags sort first, then the rest by name (`compareTags` in `shared/tags.ts`).

## Commands

| Command | Notes |
| --- | --- |
| `task.priority.set`, `task.estimate.set` | Ordinary guarded edits, standalone or in a batch. |
| `task.tags.set` | Replaces the whole list. Every tag must exist when the command runs; a batch can create a tag and use it. |
| `tag.create`, `tag.content.set` | A name is one line of at most 50 characters without a leading `@` or `#`. |
| `tag.delete` | Takes the tag off every task and routine, in one transaction. Standalone. |

`duty.create` and `duty.content.set` take `priority`, `estimateMinutes` and `tagIds` too. Left out of an
edit they keep what the routine has, so an app that predates them cannot erase them. Each new
occurrence copies all three; tasks already created keep theirs.

**One name, one tag.** Two tags cannot share a name, ignoring case. The planner checks this, not a unique
index, because only the planner can say which tag has the name: a clash fails with `title_taken` and the
existing tag in `currentEntity`. A client that made the same tag offline uses that ID and carries on.

**Deleting says what it changes.** A client predicts the revision of everything it has queued, so a
command that writes rows it does not name would break the guard of the next write. `tag.delete` therefore
lists every task and routine that carries the tag, with its revision, in `affected`
(`shared/wire/affected.ts`). A row missing, extra or at another revision refuses the whole command with
`revision_conflict`. Loose intent fills the list in. The rows keep their `updated_at`, which both apps
read as when a task was finished; setting a priority, an estimate or tags on a finished task keeps it for the
same reason. A delete whose changes pass 800 KB is refused with `capacity_exceeded`: untag some tasks first.

## In the sync engines

- `task.tags` queues what to add and remove; the whole list is built from the row when it is sent.
- `tag.delete` is queued with its `affected` list, worked out from the workspace plus what is queued ahead,
  and counts as a write to each of those rows. A retry works it out again.
- A `tag.create` refused with `title_taken` is dropped, and what was queued or is waiting for review uses the
  existing tag instead. A rename or deletion of the dropped tag is left to be refused and reviewed.
- A tag deleted on another device can get a routine that names it refused. A retry leaves out tags known to be deleted, but
  keeps one that is only unknown on this device. If that leaves nothing to change, nothing is sent.
- Any other refused `tag.create` holds back what puts the tag on something. A refused rename does not.

## Reading and ordering

`find` filters tasks and duties by `tags`, `priority` and `max_estimate_minutes`, sorts tasks by `priority`,
and lists the tags themselves with `entity: "tag"`. Priority also nudges the ready order:
see [[readiness]].

## In the PWA

`domain/planning.ts` holds the labels, parsing, picking and filtering that tasks and routines share.

- A form queues only what changed since it was opened. Tags go in as a `TagChange` (put on, take off, make), so
  a tag another device added meanwhile stays. `context/actions.ts` turns the names to make into `tag.create`
  commands queued just ahead, or into the tag that has taken the name since.
- A name typed in the tag box counts when the form is saved, even if it was never added.
- The Tags view renames and deletes. Deleting says first how many tasks and routines the tag comes off.
- Rows leave out a normal priority, as they do an unset one. The details show it.

## On Android

`domain/Planning.kt` is the same for the phone: `PlanningDraft` is what the task, routine and new-task forms hold, and
`PlanningChanges` turns it into queued changes under the rules above. `ui/screens/PlanningFields.kt` draws the fields.

- "Say it your way" reads the marks before the dates. Text that is only marks adds to a task already being filled in.
- Lists show top-level tasks, but searching and narrowing by tag, priority or estimate find subtasks too.
- A tag that is gone drops out of the filter instead of hiding everything.

## Quick-add marks

`shared/quickadd/marks.ts` and Android's `QuickAddMarks.kt` read the same marks, checked against
`shared/quickadd/quickadd-mark-cases.json`. A mark starts the text or
follows a space, ends before a space or closing punctuation, and is taken out of the title.

| Typed | Means |
| --- | --- |
| `#garden` | An existing project, in any spelling of its spaces. An unknown name stays in the title. |
| `@phone` | A tag, created if there is none by that name. |
| `!low` `!normal` `!high` `!urgent`, `!!`, `!!!` | Priority; `!!` is high and `!!!` is urgent. |
| `~45m` `~2h` `~1h30m` `~1.5h` | Estimate |
