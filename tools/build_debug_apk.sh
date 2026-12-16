#!/usr/bin/env bash
# Build a debug APK with the Android SDK tools directly, no Gradle and no
# network: aapt2 -> javac -> d8 -> zipalign -> apksigner.
#
# The Gradle build (./gradlew assembleDebug) is the normal path and what CI
# runs. This script exists because the first development environment could
# not give Java any network access, so Gradle could not fetch the Android
# Gradle Plugin there, and because a shop-ledger app that claims to be
# offline should be buildable offline too. Both paths compile the same
# manifest, resources, Java source and assets with the same SDK tools.
#
# Requires: JAVA_HOME (JDK 17), ANDROID_HOME with platforms/android-35 and
# build-tools/35.0.0. Optional: DEBUG_KEYSTORE, OUT_APK.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17}"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
BT="$ANDROID_HOME/build-tools/35.0.0"
ANDROID_JAR="$ANDROID_HOME/platforms/android-35/android.jar"
PACKAGE="io.github.sharifalmahmodi.groceryledger"
MIN_SDK=24
TARGET_SDK=35
VERSION_CODE=2
VERSION_NAME="0.2.0"
OUT_APK="${OUT_APK:-$ROOT/app/build/outputs/apk/debug/app-debug.apk}"
DEBUG_KEYSTORE="${DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"
WORK="$ROOT/app/build/manual"

export PATH="$JAVA_HOME/bin:$PATH"
rm -rf "$WORK"
mkdir -p "$WORK/compiled" "$WORK/gen" "$WORK/classes" "$WORK/dex" "$(dirname "$OUT_APK")"

echo "== aapt2 compile"
"$BT/aapt2" compile --dir "$ROOT/app/src/main/res" -o "$WORK/compiled"

echo "== aapt2 link"
# The manifest has no package attribute (Gradle supplies the namespace and
# rejects the attribute), but aapt2 alone requires one. Inject it into a
# throwaway copy, with the same SDK levels and version as app/build.gradle.
# Keep the two in sync.
sed "s|<manifest |<manifest package=\"$PACKAGE\" |" \
  "$ROOT/app/src/main/AndroidManifest.xml" > "$WORK/AndroidManifest.xml"
grep -q "package=\"$PACKAGE\"" "$WORK/AndroidManifest.xml"
"$BT/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest "$WORK/AndroidManifest.xml" \
  --min-sdk-version "$MIN_SDK" \
  --target-sdk-version "$TARGET_SDK" \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  -A "$ROOT/app/src/main/assets" \
  --java "$WORK/gen" \
  -o "$WORK/base.apk" \
  "$WORK"/compiled/*.flat

echo "== javac"
find "$ROOT/app/src/main/java" "$WORK/gen" -name '*.java' > "$WORK/sources.txt"
# core-lambda-stubs supplies LambdaMetafactory, which android.jar stubs out;
# d8 desugars the lambdas for API 24.
"$JAVA_HOME/bin/javac" \
  -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$ANDROID_JAR:$BT/core-lambda-stubs.jar" \
  -d "$WORK/classes" \
  @"$WORK/sources.txt"

echo "== d8"
# shellcheck disable=SC2046
JAVA_OPTS="-Xmx512m" "$BT/d8" \
  --lib "$ANDROID_JAR" \
  --min-api "$MIN_SDK" \
  --output "$WORK/dex" \
  $(find "$WORK/classes" -name '*.class')

echo "== package, align, sign"
cp "$WORK/base.apk" "$WORK/unsigned.apk"
(cd "$WORK/dex" && zip -q -X "$WORK/unsigned.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"

if [ ! -f "$DEBUG_KEYSTORE" ]; then
  mkdir -p "$(dirname "$DEBUG_KEYSTORE")"
  # The standard, public Android debug key. Debug only: never a release key,
  # and the keystore lives outside the repository.
  "$JAVA_HOME/bin/keytool" -genkeypair -v \
    -keystore "$DEBUG_KEYSTORE" -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass android -keypass android \
    -dname "CN=Android Debug,O=Android,C=US" > /dev/null
fi

"$BT/apksigner" sign \
  --ks "$DEBUG_KEYSTORE" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android \
  --out "$OUT_APK" "$WORK/aligned.apk"

echo "Built $OUT_APK"
ls -lh "$OUT_APK"
