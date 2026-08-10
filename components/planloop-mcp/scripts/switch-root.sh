#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

PORT="${PORT:-$LEGACY_LOCAL_PORT}"
HOST="${HOST:-127.0.0.1}"
ALLOWED_HOSTS="${ALLOWED_HOSTS:-${MCP_ALLOWED_HOSTS:-mcp.foodiebro.tech}}"
ROOT_PATH="${1:-}"
CANONICAL_REPO_ROOT="${PLANLOOP_CANONICAL_ROOT:-$(cd "$ROOT_DIR/../.." && pwd -P)}"

usage() {
  cat <<EOF
Usage:
  $(basename "$0") /absolute/path/to/repo
  pbpaste | $(basename "$0")

Behavior:
  - stops the current MCP server started by this repo
  - restarts the server on the same port with a new --root
  - leaves Cloudflare named tunnel settings unchanged
EOF
}

if [[ -z "$ROOT_PATH" ]] && [[ ! -t 0 ]]; then
  ROOT_PATH="$(cat)"
fi

ROOT_PATH="$(printf '%s' "$ROOT_PATH" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"

if [[ -z "$ROOT_PATH" ]]; then
  usage >&2
  exit 1
fi

mkdir -p "$RUNTIME_DIR"

if [[ "$ROOT_PATH" == "~/"* ]]; then
  ROOT_PATH="$HOME/${ROOT_PATH#~/}"
elif [[ "$ROOT_PATH" == "~" ]]; then
  ROOT_PATH="$HOME"
fi

if [[ ! -d "$ROOT_PATH" ]]; then
  echo "Root path does not exist: $ROOT_PATH" >&2
  exit 1
fi

if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]]; then
  echo "Refusing legacy single-root switch on managed $MANAGED_RUNTIME_PORT; use PlanLoop Desktop managed startup." >&2
  exit 1
fi

if [[ ! -f "$ROOT_DIR/dist/index.js" ]]; then
  echo "Build output missing. Running npm run build..."
  (cd "$ROOT_DIR" && npm run build)
fi

wait_for_health() {
  local health_url="http://$HOST:$PORT/health"
  for _ in {1..40}; do
    if curl -fsS "$health_url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done

  echo "MCP server did not become healthy at $health_url" >&2
  if [[ -f "$SERVER_LOG" ]]; then
    tail -n 40 "$SERVER_LOG" >&2 || true
  fi
  exit 1
}

stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"

echo "Starting MCP server with root: $ROOT_PATH"
: > "$SERVER_LOG"
NODE_BIN="$(find_node_bin)"
declare -a SERVER_ARGS=(
  "dist/index.js"
  "--root" "$ROOT_PATH"
  "--port" "$PORT"
  "--host" "$HOST"
)

if [[ -n "$ALLOWED_HOSTS" ]]; then
  IFS=',' read -r -a ALLOWED_HOST_ENTRIES <<< "$ALLOWED_HOSTS"
  for allowed_host in "${ALLOWED_HOST_ENTRIES[@]}"; do
    allowed_host="$(printf '%s' "$allowed_host" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
    if [[ -n "$allowed_host" ]]; then
      SERVER_ARGS+=("--allowed-host" "$allowed_host")
    fi
  done
fi

submit_mcp_server_job \
  "$SERVER_LAUNCHD_LABEL" \
  "$SERVER_LOG" \
  "$SERVER_LOG" \
  "$NODE_BIN" \
  "$ROOT_DIR/${SERVER_ARGS[0]}" \
  "${SERVER_ARGS[@]:1}"

wait_for_health
write_pid_file_for_label "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" || true
printf '%s\n' "$ROOT_PATH" > "$CURRENT_ROOT_FILE"

cat <<EOF
Switched MCP root to: $ROOT_PATH
Local MCP endpoint: http://$HOST:$PORT/mcp
Health check: http://$HOST:$PORT/health

If your named tunnel is already running, the fixed connector URL does not change.
EOF
