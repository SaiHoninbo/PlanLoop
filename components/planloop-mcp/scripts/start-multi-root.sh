#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

PORT="${PORT:-$LEGACY_LOCAL_PORT}"
HOST="${HOST:-127.0.0.1}"
ALLOWED_HOSTS="${ALLOWED_HOSTS:-${MCP_ALLOWED_HOSTS:-mcp.foodiebro.tech}}"
EXPECTED_ROOT_LABEL="${EXPECTED_ROOT_LABEL:-}"
EXPECTED_ROOT_COUNT="${EXPECTED_ROOT_COUNT:-}"
EXPECTED_ROOT_PATH="${EXPECTED_ROOT_PATH:-}"
EXPECTED_SERVER_BINARY="${EXPECTED_SERVER_BINARY:-}"

reject_managed_configuration_on_legacy_port "$PORT"

usage() {
  cat <<EOF
Usage:
  $(basename "$0") alias=/absolute/path alias2=/absolute/path
  printf '%s\n' 'alias=/absolute/path' 'alias2=/absolute/path' | $(basename "$0")

Environment:
  PORT=$LEGACY_LOCAL_PORT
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

if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]] && {
  [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" != "true" ]] ||
  [[ "${MCP_REQUIRE_REPO_PROVENANCE:-false}" != "true" ]];
}; then
  echo "Managed port $MANAGED_RUNTIME_PORT is reserved for access exchange with repository provenance." >&2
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

if [[ "$PORT" == "$LEGACY_LOCAL_PORT" ]]; then
  ensure_persistent_shared_contracts_dependency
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

wait_for_port_free() {
  for _ in {1..40}; do
    if ! lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done

  echo "Port $PORT is already owned by another listener; refusing to claim it." >&2
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >&2 || true
  return 1
}

verify_expected_identity() {
  if [[ -z "$EXPECTED_ROOT_LABEL" && -z "$EXPECTED_ROOT_COUNT" && -z "$EXPECTED_ROOT_PATH" && -z "$EXPECTED_SERVER_BINARY" ]]; then
    return 0
  fi

  local status_url="http://$HOST:$PORT/status"
  local status_json
  status_json="$(curl -fsS "$status_url")" || {
    echo "Unable to read MCP status for identity verification: $status_url" >&2
    return 1
  }

  if ! STATUS_JSON="$status_json" EXPECTED_ROOT_LABEL="$EXPECTED_ROOT_LABEL" EXPECTED_ROOT_COUNT="$EXPECTED_ROOT_COUNT" node <<'NODE'
const payload = JSON.parse(process.env.STATUS_JSON ?? "{}");
const profile = payload.active_profile ?? {};
const expectedLabel = process.env.EXPECTED_ROOT_LABEL ?? "";
const expectedCount = process.env.EXPECTED_ROOT_COUNT ?? "";
if (expectedLabel && profile.root_label !== expectedLabel) {
  throw new Error(`Unexpected root_label: ${profile.root_label ?? "<missing>"}`);
}
if (expectedCount && Number(profile.root_count) !== Number(expectedCount)) {
  throw new Error(`Unexpected root_count: ${profile.root_count ?? "<missing>"}`);
}
NODE
  then
    echo "MCP status root identity verification failed." >&2
    return 1
  fi

  local launchd_scope="gui/$(id -u)"
  local launchd_info
  launchd_info="$(launchctl print "$launchd_scope/$SERVER_LAUNCHD_LABEL" 2>/dev/null)" || {
    echo "Unable to inspect the PlanLoop launchd job for identity verification." >&2
    return 1
  }

  if [[ -n "$EXPECTED_SERVER_BINARY" ]] && ! grep -Fq -- "$EXPECTED_SERVER_BINARY" <<< "$launchd_info"; then
    echo "Unexpected MCP server binary in launchd arguments." >&2
    return 1
  fi

  if [[ -n "$EXPECTED_ROOT_PATH" ]]; then
    local expected_root_map="planloop=$EXPECTED_ROOT_PATH"
    if ! grep -Fq -- "$expected_root_map" <<< "$launchd_info"; then
      echo "Unexpected canonical root mapping in launchd arguments." >&2
      return 1
    fi
  fi

  if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]] && ! grep -Fq -- $'--port\n\t\t'"$MANAGED_RUNTIME_PORT" <<< "$launchd_info"; then
    echo "Unexpected managed MCP port in launchd arguments." >&2
    return 1
  fi
}

declare -a SERVER_ARGS=(
  "dist/index.js"
  "--port" "$PORT"
  "--host" "$HOST"
)

if [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" == "true" ]]; then
  if [[ -z "${MCP_CONTROL_PLANE_URL:-}" || -z "${MCP_ENDPOINT_IDENTITY:-}" || -z "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" || -z "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" ]]; then
    echo "Managed access exchange startup is missing nonsecret authority configuration." >&2
    exit 1
  fi
  SERVER_ARGS+=(
    "--cloudflare-access-exchange"
    "--control-plane-url" "$MCP_CONTROL_PLANE_URL"
    "--endpoint-identity" "$MCP_ENDPOINT_IDENTITY"
    "--device-repo-mappings-file" "$MCP_DEVICE_REPO_MAPPINGS_FILE"
    "--local-root-approvals-file" "$MCP_LOCAL_ROOT_APPROVALS_FILE"
  )
fi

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

if ! wait_for_port_free; then
  exit 1
fi

echo "Starting MCP server with roots:"
printf '  - %s\n' "${ROOT_MAPPINGS[@]}"
: > "$SERVER_LOG"
NODE_BIN="$(find_node_bin)"
(
  submit_mcp_server_job \
    "$SERVER_LAUNCHD_LABEL" \
    "$SERVER_LOG" \
    "$SERVER_LOG" \
    "$NODE_BIN" \
    "$ROOT_DIR/${SERVER_ARGS[0]}" \
    "${SERVER_ARGS[@]:1}"
)

wait_for_health
if ! verify_expected_identity; then
  echo "MCP server identity verification failed; stopping this PlanLoop job." >&2
  stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"
  exit 1
fi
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
