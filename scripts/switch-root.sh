#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"

PORT="${PORT:-8787}"
HOST="${HOST:-127.0.0.1}"
ALLOWED_HOSTS="${ALLOWED_HOSTS:-${MCP_ALLOWED_HOSTS:-mcp.foodiebro.tech}}"
ROOT_PATH="${1:-}"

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

if [[ ! -f "$ROOT_DIR/dist/index.js" ]]; then
  echo "Build output missing. Running npm run build..."
  (cd "$ROOT_DIR" && npm run build)
fi

is_pid_running() {
  local pid="$1"
  kill -0 "$pid" >/dev/null 2>&1
}

stop_pid_file() {
  if [[ ! -f "$SERVER_PID_FILE" ]]; then
    return 0
  fi

  local pid
  pid="$(cat "$SERVER_PID_FILE")"
  if [[ -n "$pid" ]] && is_pid_running "$pid"; then
    kill "$pid" >/dev/null 2>&1 || true
    for _ in {1..20}; do
      if ! is_pid_running "$pid"; then
        break
      fi
      sleep 0.5
    done
    if is_pid_running "$pid"; then
      kill -9 "$pid" >/dev/null 2>&1 || true
    fi
    echo "Stopped existing MCP server (pid $pid)."
  fi

  rm -f "$SERVER_PID_FILE"
}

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

stop_pid_file

echo "Starting MCP server with root: $ROOT_PATH"
: > "$SERVER_LOG"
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

(
  cd "$ROOT_DIR"
  nohup node "${SERVER_ARGS[@]}" >"$SERVER_LOG" 2>&1 &
  echo $! > "$SERVER_PID_FILE"
)

wait_for_health
printf '%s\n' "$ROOT_PATH" > "$CURRENT_ROOT_FILE"

cat <<EOF
Switched MCP root to: $ROOT_PATH
Local MCP endpoint: http://$HOST:$PORT/mcp
Health check: http://$HOST:$PORT/health

If your named tunnel is already running, the fixed connector URL does not change.
EOF
