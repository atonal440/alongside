---
tags: [android]
---

# Android releases & Obtainium

Signed release APKs are built with R8 optimization and published to GitHub Releases by
[`.github/workflows/android-release.yml`](../../.github/workflows/android-release.yml).

## How releases work

- **Triggers**: pushing changes under `app/` (or the workflow file itself) to `main`, or running
  the workflow manually via **Actions -> Android Release -> Run workflow** (with an optional
  custom `version_name`).
- **Versioning**: each run sets `ANDROID_VERSION_CODE` to `100 + github.run_number` (strictly
  increasing across builds) and `ANDROID_VERSION_NAME` to `1.0.<run_number>` unless overridden.
- **Checks & signing**: runs `:app:testDebugUnitTest :app:assembleRelease`, verifies the signed APK
  with `apksigner`, and publishes tag `android-v<version>` with `alongside-<version>.apk` and
  `SHA256SUMS.txt`.

## One-time setup: signing keystore & GitHub secrets

Create a dedicated release keystore once and back it up somewhere safe (losing it means future
updates cannot install over existing installs without uninstalling first):

### Windows (PowerShell, using Android Studio's bundled JDK)

```powershell
& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" `
  -genkeypair -v `
  -keystore "$HOME\alongside-release.jks" `
  -alias alongside `
  -keyalg RSA -keysize 2048 -validity 10000
```

Encode it as base64 for GitHub Actions:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\alongside-release.jks")) | Set-Clipboard
```

### macOS / Linux

```sh
keytool -genkeypair -v \
  -keystore ~/alongside-release.jks \
  -alias alongside \
  -keyalg RSA -keysize 2048 -validity 10000

base64 -w 0 ~/alongside-release.jks   # macOS: base64 -i ~/alongside-release.jks | tr -d '\n'
```

### GitHub Actions secrets

Add these four repository secrets under **Settings -> Secrets and variables -> Actions** (or via
`gh secret set`):

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded `.jks` / `.keystore` file |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (e.g. `alongside`) |
| `ANDROID_KEY_PASSWORD` | Key password (same as keystore password if unchanged in PKCS12) |

`*.jks` and `*.keystore` are gitignored in `app/.gitignore`. Never commit a keystore to the repo.

## Obtainium setup on Android

1. Install [Obtainium](https://obtainium.im/) on your phone.
2. Tap **Add App** and enter:
   ```text
   https://github.com/atonal440/alongside
   ```
3. Obtainium automatically detects the GitHub Releases source (`android-v1.0.<n>` tags and the
   attached `alongside-*.apk`). Defaults work out of the box.
4. **First switch from a debug build**: if you previously installed a local debug APK via `adb` or
   Android Studio, note down your server URL and `AUTH_TOKEN` first, uninstall the debug app, and
   install the first signed release through Obtainium. Future signed updates will install in place.

## Local signed release builds

Running `./gradlew :app:assembleRelease` with no signing environment variables builds an unsigned
APK (`app-release-unsigned.apk`). To build a signed release locally, set:

- `ANDROID_KEYSTORE_PATH`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
- Optional: `ANDROID_VERSION_CODE`, `ANDROID_VERSION_NAME`
