#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"

PORT="${PORT:-8787}"
HOST="${HOST:-127.0.0.1}"
ALLOWED_HOSTS="${ALLOWED_HOSTS:-${MCP_ALLOWED_HOSTS:-mcp.foodiebro.tech}}"

usage() {
  cat <<EOF
Usage:
  $(basename "$0") alias=/absolute/path alias2=/absolute/path
  printf '%s\n' 'alias=/absolute/path' 'alias2=/absolute/path' | $(basename "$0")

Environment:
  PORT=8787
  HOST=127.0.0.1
  ALLOWED_HOSTS=mcp.foodiebro.tech[,another-host]

Behavior:
  - stops the current MCP server started by this repo
  - restarts the server with repeated --root-map entries
  - leaves Cloudflare named tunnel settings unchanged
EOF
}

declare -a ROOT_MAPPINGS=()

if [[ "$#" -gt 0 ]]; then
  ROOT_MAPPINGS=("$@")
elif [[ ! -t 0 ]]; then
  while IFS= read -r line; do
    line="$(printf '%s' "$line" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
    if [[ -n "$line" ]]; then
      ROOT_MAPPINGS+=("$line")
    fi
  done
fi

if [[ "${#ROOT_MAPPINGS[@]}" -eq 0 ]]; then
  usage >&2
  exit 1
fi

mkdir -p "$RUNTIME_DIR"

for index in "${!ROOT_MAPPINGS[@]}"; do
  mapping="${ROOT_MAPPINGS[$index]}"
  if [[ "$mapping" != *=* ]]; then
    echo "Invalid mapping: $mapping" >&2
    echo "Expected alias=/absolute/path" >&2
    exit 1
  fi

  alias_name="${mapping%%=*}"
  root_path="${mapping#*=}"

  if [[ "$root_path" == "~/"* ]]; then
    root_path="$HOME/${root_path#~/}"
  elif [[ "$root_path" == "~" ]]; then
    root_path="$HOME"
  fi

  if [[ ! -d "$root_path" ]]; then
    echo "Root path does not exist for alias '$alias_name': $root_path" >&2
    exit 1
  fi

  ROOT_MAPPINGS[$index]="$alias_name=$root_path"
done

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

declare -a SERVER_ARGS=(
  "dist/index.js"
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

for mapping in "${ROOT_MAPPINGS[@]}"; do
  SERVER_ARGS+=("--root-map" "$mapping")
done

stop_pid_file

echo "Starting MCP server with roots:"
printf '  - %s\n' "${ROOT_MAPPINGS[@]}"
: > "$SERVER_LOG"
(
  cd "$ROOT_DIR"
  nohup node "${SERVER_ARGS[@]}" >"$SERVER_LOG" 2>&1 &
  echo $! > "$SERVER_PID_FILE"
)

wait_for_health
printf '%s\n' "${ROOT_MAPPINGS[@]}" > "$CURRENT_ROOTS_FILE"

cat <<EOF
Started multi-root MCP server.
Local MCP endpoint: http://$HOST:$PORT/mcp
Health check: http://$HOST:$PORT/health

Configured roots:
$(printf '  - %s\n' "${ROOT_MAPPINGS[@]}")

If your named tunnel is already running, the fixed connector URL does not change.
EOF
