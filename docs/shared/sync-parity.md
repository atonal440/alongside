---
tags: [shared, sync, testing]
---

# Sync parity cases

The PWA and the Android app each have their own copy of the sync engine
([PWA](../pwa/sync/canonical-workspace.md), [Android](../android/sync.md)).
`shared/sync-parity-cases.json` is the one description of what both must do, and each app's
ordinary test run plays every case through its real engine:

- PWA: `pwa/test/sync/syncParity.test.ts`
- Android: `app/app/src/test/java/com/atonal440/alongside/SyncParityTest.kt`

A change to sync behaviour starts here: change or add a case, then make both engines pass it.
Editing the file triggers the Android job in CI even when nothing under `app/` changed.

## A scenario

Each scenario starts from `start`, the entities of a first snapshot at sequence 10 (leave it out to
start with nothing synced), and runs its `steps` in order:

| Step | Meaning |
| --- | --- |
| `commit` | The person makes these changes. Intents are spelled as in the PWA's `IntentSchema`. |
| `sync` | One sync cycle. The list is every request the engine must make, in order, with the server's reply. A missing, extra or different request fails. `ends` is `idle` or `failed`. |
| `retry` | Retry the refused command with this number, and what goes with it. A step that is not allowed yet changes nothing. |
| `discard` | Discard the refused command with this number, and what only makes sense with it. |
| `expect` | What is true now. Only what is named is checked: `queue` and `retained` in order, `tasks`, `projects`, `duties`, `tags` and `filters` as the complete set of ids with some of their fields, `links` as the complete set. |

Positions in cases are written with a fraction (`1.5`): Kotlin prints a whole one as `1.0`, which the text comparison refuses.

Commands are numbered 1, 2, 3… in the order they are queued; a retry queues a new number.

## Requests and replies

`changes` names the `command` and the exact `commands` it sends; `entity` the `entity` and `id`;
`delta` the `from` sequence and, on a later page, the `watermark`. Replies are one of:

- `"applied"` (accepted) or `"lost"` (no reply arrived)
- `{ "found": entity or null, "structural": n }` for an entity read
- `{ "snapshot": [...], "at": n }`
- `{ "delta": [[sequence, entity], ...], "to": n, "watermark": n }`; there is another page while `to` is below `watermark`
- `{ "status", "error" }` for a worker error, or `{ "status", "body" }` / `{ "status", "text" }` for anything else, such as a gateway's own page

An object with `$like` is the named entry of `templates` with the rest merged over it.

## Out of scope

Only behaviour both apps have belongs here. Android's bundled create (project, dates and blockers in
one command batch) and undo of a repeat, and the PWA's `replaces` hold and
several-tabs handling, are tested in their own suites. So is the wording of messages.
