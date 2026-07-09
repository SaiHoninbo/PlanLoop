#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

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

stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"

echo "Starting MCP server with roots:"
printf '  - %s\n' "${ROOT_MAPPINGS[@]}"
: > "$SERVER_LOG"
NODE_BIN="$(find_node_bin)"
(
  submit_launchctl_job \
    "$SERVER_LAUNCHD_LABEL" \
    "$SERVER_LOG" \
    "$SERVER_LOG" \
    "$NODE_BIN" \
    "$ROOT_DIR/${SERVER_ARGS[0]}" \
    "${SERVER_ARGS[@]:1}"
)

wait_for_health
write_pid_file_for_label "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" || true
printf '%s\n' "${ROOT_MAPPINGS[@]}" > "$CURRENT_ROOTS_FILE"

cat <<EOF
Started multi-root MCP server.
Local MCP endpoint: http://$HOST:$PORT/mcp
Health check: http://$HOST:$PORT/health

Configured roots:
$(printf '  - %s\n' "${ROOT_MAPPINGS[@]}")

If your named tunnel is already running, the fixed connector URL does not change.
EOF
