# Android screenshots on the JVM

`app/app/src/test/java/com/atonal440/alongside/screenshots/` renders the main screens (Tasks, Task detail,
Task editor, Tags, Projects, Routines, Quick add) from `SampleData` to PNGs with [Roborazzi](https://github.com/takahirom/roborazzi)
on Robolectric native graphics. No emulator or device is needed; a cloud session with the Android SDK is enough.
The real fonts, shapes and Material 3 Expressive components render, not an approximation.

## Render

```bash
cd app
ANDROID_HOME=/opt/android-sdk ./gradlew :app:testDebugUnitTest --tests '*ScreenshotTest*' -Proborazzi.test.record=true
```

Output (relative to `app/`): `app/build/screenshots/{light,dark}/<screen>.png` (392x852 dp at 420 dpi), and
`system-light` and `system-dark` for the "System colors" choice (Android's default blue, since there is no wallpaper).
Without `-Proborazzi.test.record=true` the screenshot tests are skipped, so normal test runs and CI are unaffected. Dates in the sample data are relative to the run date, so renders change day to day.

## Try other palettes

Point `ALONGSIDE_PALETTES` at a JSON file and run the same command:

```json
{ "moss": { "light": { "peach": "#F5A623", "ground": "#F2F4EA" }, "dark": { "peach": "#FFB84A" } } }
```

Keys are `AlongsideColors` property names (see `ui/theme/Theme.kt`); anything left out keeps the built-in value.
Each palette and mode renders to `build/screenshots/palettes/<name>-<mode>/<screen>.png`. The hook is
`AlongsideTheme(paletteOverride = ...)`.

## Maven Central rate limits

Shared egress IPs (CI runners, cloud sessions) sometimes get HTTP 429 from `repo.maven.apache.org`, both from Gradle and
from Robolectric's run-time download of its `android-all` jar. `maven-central.storage-download.googleapis.com/maven2/` is
Google's mirror of Maven Central. `app/settings.gradle.kts` lists it ahead of `mavenCentral()` (which stays as the fallback)
for both plugins and dependencies, so Gradle needs no local setup. Robolectric reads its repository from the environment:
set `ROBOLECTRIC_DEPENDENCY_REPO_URL=https://maven-central.storage-download.googleapis.com/maven2/`. Both Android
workflows (`checks.yml`, `android-release.yml`) set it and cache `~/.m2/repository/org/robolectric`.
