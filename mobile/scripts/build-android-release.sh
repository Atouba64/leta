#!/usr/bin/env bash
# Production Android release build (AAB + APK), signed with the Play upload key.
#
#   npm run build:android:release
#
# Inputs:
#   GOOGLE_SERVICES_JSON     real config (default: mobile/google-services.json, gitignored)
#   LETA_SIGNING_PROPERTIES  properties file with storeFile, storePassword, keyAlias, keyPassword
#                            (default: ~/.leta-secrets/android/upload.properties)
#   ANDROID_UPLOAD_KEYSTORE / ANDROID_UPLOAD_KEYSTORE_PASSWORD / ANDROID_UPLOAD_KEY_ALIAS /
#   ANDROID_UPLOAD_KEY_PASSWORD  alternative to the properties file (CI)
#   ALLOW_DEBUG_SIGNING=1    no upload key (CI without secrets): debug-signed, NOT uploadable
#
# Signing values reach Gradle only through ORG_GRADLE_PROJECT_android.injected.signing.* environment
# variables: never on the command line, never echoed. Output: mobile/dist-android/<versionCode>/.
# Minimal scaffold version; the quality unit hardens it.
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$MOBILE_DIR"

export PATH=/opt/homebrew/opt/node@24/bin:$PATH
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
export ANDROID_SDK_ROOT=${ANDROID_SDK_ROOT:-$ANDROID_HOME}

die() { echo "build-android-release: $*" >&2; exit 1; }

node -v | grep -q '^v24\.' || die "Node 24 required (found $(node -v))"
[ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ] || die "JAVA_HOME must point to a JDK"
[ -d "$ANDROID_HOME" ] || die "ANDROID_HOME not found: $ANDROID_HOME"

GS="${GOOGLE_SERVICES_JSON:-$MOBILE_DIR/google-services.json}"
[ -f "$GS" ] || die "google-services.json not found (set GOOGLE_SERVICES_JSON or copy it to mobile/google-services.json)"
export GOOGLE_SERVICES_JSON="$GS"

# Production variant + production Firebase for prebuild AND for Gradle (Gradle re-evaluates app.config.ts
# when it embeds the app config and bundles the JS).
export APP_VARIANT=production EXPO_PUBLIC_FIREBASE_TARGET=production NODE_ENV=production

# Bash can't export variable names containing dots, so a small Node launcher reads the signing values and runs
# Gradle with ORG_GRADLE_PROJECT_android.injected.signing.* in its environment (never in argv, never printed).
SIGN_MODE=none
if [ "${ALLOW_DEBUG_SIGNING:-}" = "1" ]; then
  echo "WARNING: ALLOW_DEBUG_SIGNING=1 — output is debug-signed and can NOT be uploaded to Play." >&2
else
  PROPS="${LETA_SIGNING_PROPERTIES:-$HOME/.leta-secrets/android/upload.properties}"
  if [ -f "$PROPS" ]; then
    SIGN_MODE=props
    export LETA_SIGNING_PROPERTIES="$PROPS"
  elif [ -n "${ANDROID_UPLOAD_KEYSTORE:-}" ]; then
    SIGN_MODE=env
    : "${ANDROID_UPLOAD_KEYSTORE_PASSWORD:?}" "${ANDROID_UPLOAD_KEY_ALIAS:?}" "${ANDROID_UPLOAD_KEY_PASSWORD:?}"
  else
    die "no upload key: set LETA_SIGNING_PROPERTIES (default ~/.leta-secrets/android/upload.properties), ANDROID_UPLOAD_*, or ALLOW_DEBUG_SIGNING=1"
  fi
fi
export LETA_SIGN_MODE=$SIGN_MODE LETA_MOBILE_DIR="$MOBILE_DIR"

VERSION_CODE="$(node scripts/version.mjs print | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).versionCode))')"
echo "Building repair.leta.app versionCode $VERSION_CODE"

npx expo prebuild -p android --no-install --clean
start=$(date +%s)
node "$MOBILE_DIR/scripts/run-gradle-signed.mjs" bundleRelease assembleRelease --console=plain
echo "BUILD_SECONDS=$(( $(date +%s) - start ))"

OUT="$MOBILE_DIR/dist-android/$VERSION_CODE"
mkdir -p "$OUT"
cp android/app/build/outputs/bundle/release/app-release.aab "$OUT/"
cp android/app/build/outputs/apk/release/app-release.apk "$OUT/"
if [ -f android/app/build/outputs/mapping/release/mapping.txt ]; then cp android/app/build/outputs/mapping/release/mapping.txt "$OUT/"; fi
echo "Artifacts in $OUT:"
ls -la "$OUT"
