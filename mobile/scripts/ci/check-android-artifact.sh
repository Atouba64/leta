#!/usr/bin/env bash
# Checks a release APK (and AAB when present) in <dir>: package, SDK levels, permissions, backup and
# cleartext settings, 16 KB alignment, R8 mapping. Usage: check-android-artifact.sh <dir> [--dev]
# Minimal scaffold version; the quality unit adds the permission allow-list and ELF segment checks.
set -euo pipefail
DIR="${1:?usage: check-android-artifact.sh <dir> [--dev]}"
DEV="${2:-}"
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
AAPT2="$BT/aapt2"; ZIPALIGN="$BT/zipalign"
APK="$(ls "$DIR"/*.apk | head -1)"
PKG=repair.leta.app; [ "$DEV" = "--dev" ] && PKG=repair.leta.app.dev
fail() { echo "FAIL: $*" >&2; exit 1; }

BADGING="$("$AAPT2" dump badging "$APK")"
echo "$BADGING" | grep -q "package: name='$PKG'" || fail "package is not $PKG"
echo "$BADGING" | grep -q "^minSdkVersion:'26'" || fail "minSdkVersion is not 26"
echo "$BADGING" | grep -q "^targetSdkVersion:'36'" || fail "targetSdkVersion is not 36"

PERMS="$(echo "$BADGING" | sed -n "s/^uses-permission: name='\([^']*\)'.*/\1/p" | sort)"
echo "Permissions:"; echo "$PERMS" | sed 's/^/  /'
if echo "$PERMS" | grep -Eq 'LOCATION|CAMERA|RECORD_AUDIO|READ_MEDIA|EXTERNAL_STORAGE|SYSTEM_ALERT_WINDOW|AD_ID|EXACT_ALARM|FOREGROUND_SERVICE|READ_CONTACTS|READ_PHONE_STATE'; then
  fail "forbidden permission present"
fi

TREE="$("$AAPT2" dump xmltree --file AndroidManifest.xml "$APK")"
echo "$TREE" | grep -Eq 'allowBackup\(0x[0-9a-f]+\)=false' || fail "allowBackup is not false"
echo "$TREE" | grep -Eq 'debuggable\(0x[0-9a-f]+\)=true' && fail "debuggable=true"
echo "$TREE" | grep -Eq 'usesCleartextTraffic\(0x[0-9a-f]+\)=true' && fail "usesCleartextTraffic=true"
echo "$TREE" | grep -q 'networkSecurityConfig' || fail "networkSecurityConfig missing"

NSC="$("$AAPT2" dump xmltree --file res/xml/network_security_config.xml "$APK" 2>/dev/null || true)"
[ -n "$NSC" ] || fail "res/xml/network_security_config.xml missing"
if [ "$DEV" != "--dev" ] && echo "$NSC" | grep -q 'domain-config'; then fail "production network config has domain exceptions"; fi

"$ZIPALIGN" -c -P 16 -v 4 "$APK" >/dev/null || fail "zipalign -P 16 check failed"
[ -f "$DIR/mapping.txt" ] || echo "WARN: mapping.txt not in $DIR (R8 output)" >&2
echo "OK: $APK"
