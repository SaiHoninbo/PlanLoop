#!/bin/bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

cd "$ROOT_DIR"

if ! command -v pbpaste >/dev/null 2>&1; then
  echo "pbpaste is not available on this Mac."
  read -r -p "Press Enter to close..."
  exit 1
fi

ROOT_PATH="$(pbpaste | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"

if [[ -z "$ROOT_PATH" ]]; then
  echo "Clipboard is empty."
  echo "Copy a local repo path first, then double-click this file again."
  read -r -p "Press Enter to close..."
  exit 1
fi

echo "Using copied path:"
echo "$ROOT_PATH"
echo

npm run root:switch -- "$ROOT_PATH"

echo
echo "Checking whether the named tunnel needs to be started..."

if pgrep -f "cloudflared tunnel --config .*cloudflared/config.yml run" >/dev/null 2>&1; then
  echo "Named tunnel is already running."
else
  echo "Starting named tunnel in the background..."
  nohup "$ROOT_DIR/Run Named Tunnel.command" >/tmp/llm-mcp-named-tunnel.log 2>&1 &
  sleep 2
fi

echo
echo "Done."
echo "ChatGPT connector URL stays:"
echo "https://mcp.foodiebro.tech/mcp"
echo
read -r -p "Press Enter to close..."
