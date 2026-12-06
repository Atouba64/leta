#!/usr/bin/env bash
# Portable manual & scheduler entrypoint for the Leta twice-daily 1099 opportunity pipeline.
# Safe to invoke directly, from macOS launchd, or from Linux crontab regardless of working dir.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT_DIR}"

# Load NVM default Node when not already resolved (launchd/cron start with minimal PATH),
# and append Homebrew/local fallbacks AFTER existing PATH so user toolchains take precedence.
if ! command -v node >/dev/null 2>&1 && [[ -s "${HOME}/.nvm/nvm.sh" ]]; then
  # shellcheck disable=SC1091
  source "${HOME}/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi
export PATH="${PATH:-}:${HOME}/.volta/bin:${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

if ! command -v node >/dev/null 2>&1; then
  echo "error: Node.js (>=22) not found in PATH=${PATH}" >&2
  exit 3
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "${NODE_MAJOR}" -lt 22 ]]; then
  echo "error: Node.js >=22 required, found $(node -v)" >&2
  exit 3
fi

mkdir -p "${ROOT_DIR}/.leta/logs" "${ROOT_DIR}/.leta/reports"

exec node "${ROOT_DIR}/scripts/ops/bootstrap-1099.mjs" "$@"
