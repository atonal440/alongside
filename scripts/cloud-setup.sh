#!/usr/bin/env bash
# Claude Code cloud environment setup: Android SDK so Gradle can build app/ and test quickadd/.
# Needs network access to dl.google.com. Also api.foojay.io: app/ pins its Gradle daemon to JDK 25
# (gradle-daemon-jvm.properties) and Gradle fetches it from there. JDK 21 is already in the image.
set -euo pipefail

SDK="${ANDROID_HOME:-/opt/android-sdk}"
CMDLINE_ZIP="commandlinetools-linux-11076708_latest.zip"
PLATFORM="android-37.0"  # compileSdk / targetSdk in app/app/build.gradle.kts
BUILD_TOOLS="36.0.0"      # AGP downloads any other version it wants once licenses are accepted

if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  tmp="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$tmp/cmdline.zip" "https://dl.google.com/android/repository/$CMDLINE_ZIP"
  unzip -q "$tmp/cmdline.zip" -d "$tmp"
  mkdir -p "$SDK/cmdline-tools"
  rm -rf "$SDK/cmdline-tools/latest"
  mv "$tmp/cmdline-tools" "$SDK/cmdline-tools/latest"
  rm -rf "$tmp"
fi

SDKMANAGER="$SDK/cmdline-tools/latest/bin/sdkmanager"
yes | "$SDKMANAGER" --sdk_root="$SDK" --licenses >/dev/null || true
[ -f "$SDK/licenses/android-sdk-license" ] || { echo "Android SDK licenses were not accepted" >&2; exit 1; }
"$SDKMANAGER" --sdk_root="$SDK" "platform-tools" "platforms;$PLATFORM" "build-tools;$BUILD_TOOLS"

# Make the SDK visible to every later shell, including Claude's.
JAVA_DIR="$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")"
touch /etc/environment
sed -i '/^ANDROID_HOME=/d;/^ANDROID_SDK_ROOT=/d' /etc/environment
printf 'ANDROID_HOME=%s\nANDROID_SDK_ROOT=%s\n' "$SDK" "$SDK" >> /etc/environment
case "$(grep '^PATH=' /etc/environment || true)" in
  *platform-tools*) ;;
  "") echo "PATH=\"$PATH:$SDK/platform-tools\"" >> /etc/environment ;;
  *) sed -i "s|^PATH=\"\(.*\)\"|PATH=\"\1:$SDK/platform-tools\"|" /etc/environment ;;
esac
grep -q 'ANDROID_HOME=' ~/.bashrc 2>/dev/null || {
  printf 'export ANDROID_HOME=%s\nexport ANDROID_SDK_ROOT=%s\nexport JAVA_HOME=%s\nexport PATH="$PATH:%s/platform-tools"\n' \
    "$SDK" "$SDK" "$JAVA_DIR" "$SDK" >> ~/.bashrc
}
echo "Android SDK ready at $SDK"
