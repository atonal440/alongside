# worker/src/workspace/db.ts and tables.ts

The typed boundary between the Worker and SQLite. `SqlDriver.exec`/`first` return raw `SqlRow` records; everything above them decodes through Valibot.

- `db.ts` — `queryRows`/`queryFirst`/`queryOne`/`queryExists` decode query results against a schema and throw `StoredRowValidationError` (paths and codes only, never stored values) on a mismatch.
- `tables.ts` — `defineTable` pairs a row schema with per-column codecs. `selectAll`/`selectFirst` are strict (throw). `selectAllLenient`/`selectAllReporting` log and skip a row that fails validation, and `selectAllReporting` also returns the skipped count.
- Bind parameters are typed `SqlValue` only (no booleans). The guarantee is compile-time; `DoSqlDriver` no longer coerces.
- An ESLint rule bans raw `driver.exec`/`driver.first` outside `sqlDriver.ts`, `db.ts`, `tables.ts`, `syncStore.ts` and `dutyScheduler.ts`.

**Strict vs lenient.** Reads that derive meaning from other rows stay strict: task, subtask and link reads (readiness, ancestor dates, rollups), because dropping a corrupt blocker or parent would give a wrong answer. Plain list reads (projects, duties, reminders, action log, audit) skip a bad row. The reminder dispatcher skips bad reminder and task rows, counts them in `ReminderDispatchSummary.corrupt` and logs it, so one bad row cannot stop every other reminder or the alarm.

Migration trigger JSON (`migrations/index.ts`) is frozen text, never derived from the live table definitions; `migrations.test.ts` checks it still matches them.

Migration `008_strict_domain_tables` rebuilds the five core domain tables (`projects`, `duties`, `tasks`, `task_links`, `reminders`) with SQLite `STRICT` typing and `CHECK` constraints for enums, ID prefixes, non-blank required text, finite `position`, and cross-column invariants (preserving legacy `related` self-links). Historical migrations `001`–`007` stay untouched. Valibot at the read boundary remains the second line of defense for semantic formats SQLite cannot verify (ISO-8601 validity, RRULE grammar, canonical JSON key order, full ID regexes, and pre-`008` data).

