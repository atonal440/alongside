# Reliable task and project deletion

`task.delete` and `project.delete` use the v2 command envelope with a stable
command ID, numeric `expectedRevision`, and `expectedStructuralRevision`.
Read the target with `get_entity` / `POST /api/v2/entity` before planning.
Preview returns the entire affected diff without writes. Apply commits the
same semantic effects, revision guards, receipt, audit and feed atomically.

```json
{
  "contractVersion": 2,
  "commandId": "c_delete1",
  "actor": "user",
  "commands": [{
    "kind": "task.delete",
    "id": "t_first1",
    "expectedRevision": 3,
    "expectedStructuralRevision": 12
  }]
}
```

Deleting a task removes its incident blocks/related edges through the existing
foreign-key cascade. The target deletion comes first in the result, followed
by every deleted edge with its exact identity and before image. This includes
legacy reversed related edges. Endpoints other than the deleted task survive;
recurring tasks do not generate a successor on deletion.

Deleting a project keeps its tasks and routines and detaches each by setting
`project_id: null`. The project deletion comes first in the diff, followed by
every detached row's complete before/after image. Nothing else on the row
changes, `updated_at` included: the apps read it as the time a done task was
finished. (Receipts from before 2026-12 carry the deletion time there; result
validation accepts both.) A project that has subprojects is refused.

`project.delete` also pauses the project's active routines when the project is hidden
by archiving (they were stopped, and would restart unasked).

`project.delete` changes rows it does not name, so it carries `affected`: every
task and routine in the project, finished ones too, as
`{entity: "task" | "duty", id, expectedRevision}` (`shared/wire/affected.ts`).
If the list and the project disagree, or the list is missing and the project is
not empty, the command is refused as `revision_conflict` at
`commands.<n>.affected`. Clients predict the revisions of queued edits, so a
deletion must change exactly the rows its sender knew about. Loose intent fills
the list in.

## Coherent effects and bounds

One transaction reads the target, revisions, structural counter, and incident
edges or project members with their ledger versions. There is no statement cap;
a deletion that would produce more than 10,000 changes is refused with
`capacity_exceeded`, because the receipt could not hold it. Retain intent and
inspect the scope; never turn one atomic deletion into silently chunked deletes.

Entity and structural guards execute inside the transaction. A concurrent
member, edge, endpoint or other tracked structural write invalidates the
planned graph, including changes absent from the preview. The structural
counter must have room for every cascade/detachment plus the target, and every
affected entity revision must have room for its next version. Exhaustion is a
durable error; counters never reset. Late failures roll back rows, tombstones,
structural revisions and all provenance together.

## Results, conflicts and replay

Deleted task/project/link images use `after: {revision, deleted: true}` and a
live `{revision, row}` before image. Detached tasks use complete before/after
rows with one revision increment. Diffs preserve the data needed for future
compensating operations but do not enable undo yet. Storage deletion timestamps
come from retained ledger records, readable with `get_entity`/`get_link`.

Successful receipt replay returns the original complete result, even after
later writes or endpoint deletion. Same ID with different payload returns
`command_id_conflict`. A stale target returns `revision_conflict` with
`currentEntity`, including retained deletion history; a stale aggregate returns
`structural_conflict` with current values and expected structural revision.
Retain the deletion intent, inspect all affected rows, and explicitly rebase
with a fresh command ID. No timestamp-based overwrite occurs.

No schema migration is needed: migration 013 already supports deletion feed
images and the existing ledger tracks cascades. Legacy PWA writes remain usable. Deletion composes in
[bounded mixed batches](reliable-batches.md) with grouped derived effects;
workspace sync/restore and retained offline overlays follow. Broad
reliability/delta gates remain disabled.
