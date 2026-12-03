# quickadd: the quick-add parser as shared Kotlin

A spike: `QuickAddParser` (dates, times and recurrence from free text) as a pure-Kotlin Multiplatform module, so the
Android app and the PWA can run the same code instead of two ports that drift apart.

- `src/commonMain` is `QuickAddParser.kt` copied from the app, with `java.time` swapped for `kotlinx-datetime`
  (`Dates.kt` adds the few `plusDays`-style helpers so the parser body stays as it was) and `parse` taking the clock as a
  required argument (no `LocalDateTime.now()` in common code).
- `src/jsMain` exports `parseQuickAdd(text, nowIso)` and returns the parse as a JSON string.
- The spec is the app's `quickadd-parse-cases.json`. It runs on the JVM (`QuickAddSpecTest`) and on the compiled
  JavaScript (`scripts/spec.mjs`).

```sh
cd quickadd
./gradlew jvmTest                                   # spec on the JVM
./gradlew jsNodeProductionLibraryDistribution       # compile to ES modules in build/dist/js/productionLibrary
node scripts/spec.mjs                               # same spec against the JavaScript
```

Needs JDK 17+ and Node 22. It builds without the Android SDK. The Android app does not use it yet, and the parser in
`app/` is still the one that ships; see `docs/plans/shared-quickadd-parser.md` for what a cut-over takes.
