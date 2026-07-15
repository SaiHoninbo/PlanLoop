#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANAGER="$ROOT_DIR/scripts/manage-mcp-roots.sh"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT

REPO_DIR="$TEMP_DIR/Repo With Spaces"
mkdir -p "$REPO_DIR"

OUTPUT="$TEMP_DIR/output.txt"
printf '9\n\047%s\047\n\n\n13\n' "$REPO_DIR" \
  | MCP_ROOTS_FILE="$TEMP_DIR/mcp-roots.conf" bash "$MANAGER" > "$OUTPUT" 2>&1

grep -q "已加入：repo_with_spaces -> $REPO_DIR" "$OUTPUT"

COUNT="$(grep -c 'MCP 本機管理器' "$OUTPUT")"
if [[ "$COUNT" -lt 2 ]]; then
  echo "Expected the menu to be shown again after completing option 9." >&2
  exit 1
fi

COLLISION_ROOT="$TEMP_DIR/PlanLoopMCP"
COLLISION_REPO="$TEMP_DIR/PlanLoop"
mkdir -p "$COLLISION_ROOT" "$COLLISION_REPO"

COLLISION_CONFIG="$TEMP_DIR/collision-roots.conf"
printf '# test config\nplanloop=%s\n' "$COLLISION_ROOT" > "$COLLISION_CONFIG"

COLLISION_OUTPUT="$TEMP_DIR/collision-output.txt"
printf '9\n%s\n\n\n13\n' "$COLLISION_REPO" \
  | MCP_ROOTS_FILE="$COLLISION_CONFIG" bash "$MANAGER" > "$COLLISION_OUTPUT" 2>&1

grep -q "已加入：planloop_2 -> $COLLISION_REPO" "$COLLISION_OUTPUT"

DUPLICATE_OUTPUT="$TEMP_DIR/duplicate-output.txt"
printf '9\n%s\n\n\n9\n%s\n\n\n13\n' "$REPO_DIR" "$REPO_DIR" \
  | MCP_ROOTS_FILE="$TEMP_DIR/duplicate-roots.conf" bash "$MANAGER" > "$DUPLICATE_OUTPUT" 2>&1

grep -q "Repo 已存在：repo_with_spaces -> $REPO_DIR" "$DUPLICATE_OUTPUT"

ERROR_OUTPUT="$TEMP_DIR/error-output.txt"
printf '9\n%s\n\n13\n' "$TEMP_DIR/missing-repo" \
  | MCP_ROOTS_FILE="$TEMP_DIR/error-roots.conf" bash "$MANAGER" > "$ERROR_OUTPUT" 2>&1

grep -q "路徑不存在：$TEMP_DIR/missing-repo" "$ERROR_OUTPUT"
ERROR_COUNT="$(grep -c 'MCP 本機管理器' "$ERROR_OUTPUT")"
if [[ "$ERROR_COUNT" -lt 2 ]]; then
  echo "Expected the menu to be shown again after a failed option 9." >&2
  exit 1
fi
