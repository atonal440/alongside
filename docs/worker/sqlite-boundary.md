# worker/src/workspace/db.ts and tables.ts

The typed boundary between the Worker and SQLite. `SqlDriver.exec`/`first` return raw `SqlRow` records; everything above them decodes through Valibot.

- `db.ts` — `queryRows`/`queryFirst`/`queryOne`/`queryExists` decode query results against a schema and throw `StoredRowValidationError` (paths and codes only, never stored values) on a mismatch.
- `tables.ts` — `defineTable` pairs a row schema with per-column codecs. `selectAll`/`selectFirst` are strict (throw). `selectAllLenient`/`selectAllReporting` log and skip a row that fails validation, and `selectAllReporting` also returns the skipped count.
- Bind parameters are typed `SqlValue` only (no booleans). The guarantee is compile-time; `DoSqlDriver` no longer coerces.
- An ESLint rule bans raw `driver.exec`/`driver.first` outside `sqlDriver.ts`, `db.ts`, `tables.ts`, `syncStore.ts` and `dutyScheduler.ts`.

**Strict vs lenient.** Reads that derive meaning from other rows stay strict: task, subtask and link reads (readiness, ancestor dates, rollups), because dropping a corrupt blocker or parent would give a wrong answer. Plain list reads (projects, duties, reminders, action log, audit) skip a bad row. The reminder dispatcher skips bad reminder and task rows, counts them in `ReminderDispatchSummary.corrupt` and logs it, so one bad row cannot stop every other reminder or the alarm.

Migration trigger JSON (`migrations/index.ts`) is frozen text, never derived from the live table definitions; `migrations.test.ts` checks it still matches them.

Migration `008_strict_domain_tables` rebuilds the five core domain tables (`projects`, `duties`, `tasks`, `task_links`, `reminders`) with SQLite `STRICT` typing and `CHECK` constraints for enums, ID prefixes, non-blank required text, finite `position`, and cross-column invariants (preserving legacy `related` self-links). Historical migrations `001`–`007` stay untouched. Valibot at the read boundary remains the second line of defense for semantic formats SQLite cannot verify (ISO-8601 validity, RRULE grammar, canonical JSON key order, full ID regexes).

`008` cannot carry rows that break its constraints, and the pre-`008` tables had none of them. Before copying, it saves every row it repairs or deletes for breaking a constraint (references cleared as a side effect, and links dropped with a deleted task, are not saved separately) to `legacy_invalid_rows` (entity, key, reason, `row_json`), then repairs it in place (blank title becomes `Untitled`, bad enum falls back to its default (an unknown project status becomes `archived`, so removed projects do not reappear), a done task loses its defer/focus, an invalid `parent_id` is cleared, `due_all_day` is coerced to 0/1, a half-set duty/occurrence pair is detached) or deletes it where there is no safe repair (missing ID prefix, blank `rrule`, bad link type, blocks self-link, dangling link, unusable standalone reminder). References to a deleted project or duty are cleared. The migration therefore never aborts on old data. Title blank checks treat space, tab, newlines and NBSP as blank; Valibot still catches the rest.
