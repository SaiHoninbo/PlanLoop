#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_PATH="${1:-${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}}"

usage() {
  cat <<EOF
Usage:
  $(basename "$0")
  $(basename "$0") /absolute/path/to/mcp-roots.conf

Default config file:
  $ROOT_DIR/mcp-roots.conf
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Edit $ROOT_DIR/mcp-roots.conf or pass a config file path." >&2
  exit 1
fi

declare -a ROOT_MAPPINGS=()

while IFS= read -r line; do
  line="$(printf '%s' "$line" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  if [[ -z "$line" || "$line" == \#* ]]; then
    continue
  fi
  ROOT_MAPPINGS+=("$line")
done < "$CONFIG_PATH"

if [[ "${#ROOT_MAPPINGS[@]}" -eq 0 ]]; then
  echo "No repo mappings found in: $CONFIG_PATH" >&2
  echo "Expected lines like alias=/absolute/path" >&2
  exit 1
fi

"$ROOT_DIR/scripts/start-multi-root.sh" "${ROOT_MAPPINGS[@]}"
