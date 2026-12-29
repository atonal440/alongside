# Restore points and rollback

`worker/src/workspace/restorePoints.ts` (storage), `worker/src/restorePoints.ts` (endpoints), and the
"Your data" card in the web app's Settings.

Cloudflare keeps 30 days of history for the workspace's SQLite database and can take it back to any
moment in that time ([point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)).
A *restore point* is a bookmark into that history. One is kept automatically before:

- a database change (`migration`), when the new version first starts;
- loading an export (`import`);
- a rollback (`rollback`), so that a rollback can itself be undone.

So there is no need to export before merging a database migration. An export is still the only copy that
outlives 30 days or the Cloudflare account.

## Undoing a database change

The order matters, because a version that has a migration runs it again as soon as it starts:

1. Revert the pull request on GitHub, merge the revert, and wait for the deploy. The earlier version
   leaves the changed database as it is; some things may not load yet.
2. In Settings, "Your data", choose **Go back** next to "Before the database change: …".

Each point says what the deployed version would do: `reapplies` lists the migrations it would run again,
and `newer` those it does not know. Settings warns about both.

If a migration *fails*, none of it is kept and nothing needs restoring: revert the pull request.

## Endpoints

Both need `AUTH_TOKEN`. They are not MCP tools, and the client version gates do not apply to them,
because rolling back is how to recover from a version the app cannot talk to.

```sh
curl -H "Authorization: Bearer $ALONGSIDE_TOKEN" $ALONGSIDE_URL/api/v2/restore-points

curl -X POST -H "Authorization: Bearer $ALONGSIDE_TOKEN" $ALONGSIDE_URL/api/v2/rollback \
  -d '{"contractVersion":2,"target":{"bookmark":"…"}}'      # or {"at":"2026-12-29T10:00:00Z"}
```

A rollback answers with `undo.bookmark`. The same bookmark is in the list afterwards, and in the Worker's
log (`rollback: started; undo bookmark …`) in case the list cannot be read. `rollback_unfinished` means the
workspace did not answer after its restart: look again in 15 minutes, because a rollback that did happen finishes by itself.

## How a rollback runs

Cloudflare restores the database when the object restarts, and the restore covers everything in it,
including the list of restore points. The Worker therefore carries some rows across:

1. **Prepare**: stop serving other requests, read what must survive (`RollbackCarry`), and write a marker.
2. **Journal**: write the carry to a second object of the same class (`owner:default:rollback`), which the restore does not touch.
3. **Restart**: ask the storage to go back at the next start, and abort the object at once. Cloudflare takes such a
   request once per session and it cannot be withdrawn, so nothing may come between the two.
4. **Finish**, on the restored database. The object does this from the journal while it starts, before it answers
   anyone, and the Worker then asks for it once more to learn the outcome:
   - raise the sync epoch above every epoch used before, so each app drops its copy and loads everything again;
   - raise every revision above all that were used before, so no revision number ever stands for two contents;
   - put back the restore points and add the undo;
   - put back OAuth clients and tokens as they were just before, so assistants stay connected and revoked access stays revoked;
   - put back which reminders already rang, so they do not ring twice.

What an interruption leaves behind:

| Interrupted | Result |
| --- | --- |
| before the restart | The object answers requests again after 10 seconds. Nothing changed. |
| after the restart | The data went back, and the object finished it while starting. If it could not read the journal, the next cron run (within 15 minutes) or the next rollback finishes it. |

The marker tells the cases apart. Still `pending` in the database: it did not go back, and the last step does nothing.
Missing: it went back. `done`: the last step already ran and is not repeated.

Every start of the workspace therefore asks the journal once, for at most 3 seconds.

The object that finishes can run an older version than the one that prepared, so `RollbackCarry` may only
gain optional fields. A migration that adds a table whose rows must not go back in time has to be added to the carry.

An app may still hold changes it had not sent. New items are added to the restored data. Edits to existing
items are refused as conflicts, because their revisions moved, and wait for Retry or Discard.

## Limits

- The local runtime keeps no history, so `available` is false there. The tests stand in for it with
  copies of the database (`worker/test/workspace/restorePoints.test.ts`).
- Times are approximate: a rehearsal on Cloudflare (2026-12-29) landed up to about two minutes before the time
  asked for, never after it. The points kept before a change are exact.
- In its first minutes a new database has points but no times to go back to.
- `_restore_points` is created outside the numbered migrations, because a point is written before they run.
