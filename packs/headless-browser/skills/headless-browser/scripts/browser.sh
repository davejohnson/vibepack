#!/usr/bin/env bash
# Runs playwright-cli with its session files somewhere a sandbox lets it write.
set -euo pipefail

if ! command -v playwright-cli >/dev/null 2>&1; then
  echo "playwright-cli is not installed. Install it with:" >&2
  echo "  npm install -g @playwright/cli && playwright-cli install-browser chromium" >&2
  exit 127
fi

# On Linux the CLI keeps its session files and socket under ~/.cache and
# /run/user, which agent sandboxes mount read-only. Browsers stay where they
# were installed; only the session state moves to the temp folder.
if [[ "$(uname -s)" == "Linux" ]]; then
  state="${TMPDIR:-/tmp}/playwright-cli-$(id -u)"
  mkdir -p "$state/cache" "$state/run"
  chmod 700 "$state"
  export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright}"
  export XDG_CACHE_HOME="$state/cache"
  export XDG_RUNTIME_DIR="$state/run"
fi

exec playwright-cli "$@"
