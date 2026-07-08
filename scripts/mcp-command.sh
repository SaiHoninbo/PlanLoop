#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXED_URL="https://mcp.foodiebro.tech/mcp"
TUNNEL_MATCH="cloudflared tunnel run|cloudflared tunnel --config .*cloudflared/config.yml run"

pause_and_exit() {
  local code="${1:-0}"
  echo
  read -r -p "Press Enter to close..."
  exit "$code"
}

start_fixed_url() {
  cd "$ROOT_DIR"
  ./scripts/start-fixed-url.sh
}

run_named_tunnel() {
  cd "$ROOT_DIR"
  ./scripts/run-named-tunnel.sh
}

use_copied_repo() {
  cd "$ROOT_DIR"

  if ! command -v pbpaste >/dev/null 2>&1; then
    echo "pbpaste is not available on this Mac."
    pause_and_exit 1
  fi

  local root_path
  root_path="$(pbpaste | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"

  if [[ -z "$root_path" ]]; then
    echo "Clipboard is empty."
    echo "Copy a local repo path first, then double-click this file again."
    pause_and_exit 1
  fi

  echo "Using copied path:"
  echo "$root_path"
  echo

  npm run root:switch -- "$root_path"

  echo
  echo "Checking whether the named tunnel needs to be started..."

  if pgrep -f "$TUNNEL_MATCH" >/dev/null 2>&1; then
    echo "Named tunnel is already running."
  else
    echo "Starting named tunnel in the background..."
    nohup "$ROOT_DIR/scripts/run-named-tunnel.sh" >/tmp/llm-mcp-named-tunnel.log 2>&1 &
    sleep 2
  fi

  echo
  echo "Done."
  echo "ChatGPT connector URL stays:"
  echo "$FIXED_URL"
}

usage() {
  cat <<EOF
Usage:
  $(basename "$0") root-manager
  $(basename "$0") run-tunnel
  $(basename "$0") use-copied-repo
EOF
}

main() {
  local mode="${1:-}"

  case "$mode" in
    root-manager)
      start_fixed_url
      ;;
    run-tunnel)
      run_named_tunnel
      ;;
    use-copied-repo)
      use_copied_repo
      ;;
    *)
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"
