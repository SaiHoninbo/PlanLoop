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

AUTO_FLOW_OUTPUT="$TEMP_DIR/auto-flow-output.txt"
printf '%s\n\n' "$REPO_DIR" \
  | MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$TEMP_DIR/auto-flow-roots.conf" \
    bash -c '
      source "$1"
      start_server_and_tunnel() { echo "STUB_START"; }
      show_health_status() { echo "STUB_HEALTH"; }
      run_repo_add_flow add_repo_manually
    ' bash "$MANAGER" > "$AUTO_FLOW_OUTPUT" 2>&1

grep -q "STUB_START" "$AUTO_FLOW_OUTPUT"
grep -q "STUB_HEALTH" "$AUTO_FLOW_OUTPUT"
START_LINE="$(grep -n 'STUB_START' "$AUTO_FLOW_OUTPUT" | head -1 | cut -d: -f1)"
HEALTH_LINE="$(grep -n 'STUB_HEALTH' "$AUTO_FLOW_OUTPUT" | head -1 | cut -d: -f1)"
if (( START_LINE >= HEALTH_LINE )); then
  echo "Expected the health check to run after the MCP start." >&2
  exit 1
fi

ONE_FLOW_OUTPUT="$TEMP_DIR/one-flow-output.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c '
  source "$1"
  start_server_and_tunnel() { echo "STUB_START"; }
  show_health_status() { echo "STUB_HEALTH"; }
  run_start_and_health_check
' bash "$MANAGER" > "$ONE_FLOW_OUTPUT" 2>&1

grep -q "STUB_START" "$ONE_FLOW_OUTPUT"
grep -q "STUB_HEALTH" "$ONE_FLOW_OUTPUT"
ONE_START_LINE="$(grep -n 'STUB_START' "$ONE_FLOW_OUTPUT" | head -1 | cut -d: -f1)"
ONE_HEALTH_LINE="$(grep -n 'STUB_HEALTH' "$ONE_FLOW_OUTPUT" | head -1 | cut -d: -f1)"
if (( ONE_START_LINE >= ONE_HEALTH_LINE )); then
  echo "Expected option 1 to report the health check after starting." >&2
  exit 1
fi

MANUAL_ONE_OUTPUT="$TEMP_DIR/manual-one-output.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$TEMP_DIR/manual-one-roots.conf" bash -c '
  source "$1"
  start_server_and_tunnel() { echo "STUB_START"; }
  show_health_status() { echo "STUB_HEALTH"; }
  printf "1\\n\\n13\\n" | main
' bash "$MANAGER" > "$MANUAL_ONE_OUTPUT" 2>&1

grep -q "STUB_START" "$MANUAL_ONE_OUTPUT"
if grep -q "STUB_HEALTH" "$MANUAL_ONE_OUTPUT"; then
  echo "Expected a successful manual option 1 to return without auto-running option 2." >&2
  exit 1
fi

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
