#!/usr/bin/env bash
# Starts the Firebase emulator suite for the app (project demo-leta): auth 9765, firestore 8765,
# functions 5765, websocket 9155, hub 4410, logging 4510, eventarc 9665, UI off.
# Uses read-only copies of the repo's rules and indexes. Minimal scaffold version (the quality unit
# adds functions and seeding).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="${LETA_EMU_DIR:-${TMPDIR:-/tmp}/leta-mobile-emu}"
mkdir -p "$WORK"
cp "$REPO/firestore.rules" "$WORK/firestore.rules"
cp "$REPO/firestore.indexes.json" "$WORK/firestore.indexes.json"
cat > "$WORK/firebase.json" <<JSON
{
  "firestore": { "rules": "firestore.rules", "indexes": "firestore.indexes.json" },
  "emulators": {
    "auth": { "host": "127.0.0.1", "port": 9765 },
    "firestore": { "host": "127.0.0.1", "port": 8765, "websocketPort": 9155 },
    "hub": { "host": "127.0.0.1", "port": 4410 },
    "logging": { "host": "127.0.0.1", "port": 4510 },
    "ui": { "enabled": false },
    "singleProjectMode": true
  }
}
JSON
cd "$WORK"
exec npm exec --prefix "$REPO/functions" -- firebase emulators:start --project demo-leta --config "$WORK/firebase.json" "$@"
