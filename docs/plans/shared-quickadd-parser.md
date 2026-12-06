# Shared quick-add parser (Kotlin Multiplatform spike)

Question: can the Android quick-add parser (`QuickAddParser.kt`, spec `quickadd-parse-cases.json`) be the only
implementation, with the PWA running it too? Spike code: `quickadd/`.

## What was measured

| | Result |
| --- | --- |
| Spec on the JVM | all cases pass |
| Spec on compiled JavaScript (Node 22) | 224 of 224 pass, no regex rewrites needed |
| Code changed from the Android file | imports, `parse` clock argument, `.day` for `.dayOfMonth`, `isoDayNumber`, `floorDiv` (a dozen lines) plus a 17-line shim file |
| JS size, esbuild minified | 150 KB, 46 KB gzip (the PWA's main bundle is 390 KB, 118 KB gzip) |
| Parse time in Node | about 0.1 ms per capture |

Almost all of the size is Kotlin's standard library and `kotlinx-datetime`, not the parser. A hand-rolled date type in
place of `kotlinx-datetime` would cut it; the spike kept the library to stay close to `java.time`.

## Status

- Module and CI: merged (#108). PWA wrapper and build wiring: #111. Worker endpoint: #112. PWA capture box: this stage;
  see `docs/pwa/overview.md`. Android still ships its own copy of the parser.

## What a cut-over takes

1. Android: `include` the module (or `includeBuild`) and depend on it. `Parsed.date` and `time` become
   `kotlinx.datetime` types, so `QuickAddTape`, `QuickAddSheet` and the tests need a mechanical change. A one-line
   `parse(text)` wrapper supplies the system clock. Not done in the spike because CI does not build Android and this
   container has no Android SDK, so it needs a Studio build to prove.
2. PWA: depend on the compiled output (a workspace package or a committed `dist`), call `parseQuickAdd`, and
   JSON-parse the result. The Kotlin build would need to run before the PWA build in CI and deploy.
3. Delete nothing until both clients run the shared copy; then the app's copy goes.

## Known risks

- Regex dialects differ between Java and JavaScript. Every current case passes, so none bit yet; new rules can still
  differ, which is why the spec runs on both targets in CI.
- The PWA build gains a Gradle and JDK step.
- Kotlin/JS output is a different shape from hand-written TypeScript; only `parseQuickAdd` is meant to be called.
