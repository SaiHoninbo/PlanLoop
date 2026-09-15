#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

ROOT_PATH="${ROOT_PATH:-$HOME/mcp-test}"
PORT="${PORT:-$LEGACY_LOCAL_PORT}"
HOST="${HOST:-127.0.0.1}"
FORCE_SERVER_RESTART=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [--root PATH] [--port PORT] [--host HOST] [--restart-server]

Environment overrides:
  ROOT_PATH   Filesystem root exposed by the MCP server
  PORT        Local MCP HTTP port
  HOST        Local MCP HTTP host
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --root)
      ROOT_PATH="${2:-}"
      shift 2
      ;;
    --port)
      PORT="${2:-}"
      shift 2
      ;;
    --host)
      HOST="${2:-}"
      shift 2
      ;;
    --restart-server)
      FORCE_SERVER_RESTART=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]]; then
  echo "restart-tunnel.sh is legacy disposable-port tooling and cannot start or replace managed $MANAGED_RUNTIME_PORT." >&2
  echo "Use PlanLoop Desktop managed startup with materialized Cloud authority." >&2
  exit 1
fi

mkdir -p "$RUNTIME_DIR"

health_url="http://$HOST:$PORT/health"
local_mcp_url="http://$HOST:$PORT/mcp"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_command curl
require_command lsof
find_cloudflared_bin >/dev/null
find_node_bin >/dev/null
require_command npm

if [[ ! -d "$ROOT_PATH" ]]; then
  echo "Root path does not exist: $ROOT_PATH" >&2
  exit 1
fi

find_listener_pid() {
  lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -n 1
}

listener_matches_owned_server() {
  local listener_pid="$1"
  local launchd_info

  [[ -n "$listener_pid" ]] || return 1
  launchd_info="$(launchctl print "gui/$(id -u)/$SERVER_LAUNCHD_LABEL" 2>/dev/null)" || return 1
  grep -Fq -- "pid = $listener_pid" <<< "$launchd_info" || return 1
  grep -Fq -- "$ROOT_DIR/dist/index.js" <<< "$launchd_info" || return 1
  grep -Fq -- "$ROOT_PATH" <<< "$launchd_info" || return 1
  grep -Fq -- $'--port\n\t\t'"$PORT" <<< "$launchd_info" || return 1
}

wait_for_health() {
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

probe_health() {
  for _ in {1..5}; do
    if curl -fsS "$health_url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done

  return 1
}

restart_server_if_needed() {
  local listener_pid
  listener_pid="$(find_listener_pid || true)"

  if probe_health; then
    if listener_matches_owned_server "$listener_pid"; then
      # A healthy process can still be running an older artifact. Verify the
      # current source/artifact pair before reusing it; a rebuild forces a
      # restart so the listener cannot outlive its freshness proof.
      ensure_fresh_build
      if [[ "$MCP_BUILD_REBUILT" -eq 0 ]]; then
        echo "MCP server already healthy at $health_url"
        return 0
      fi
    else
      echo "Port $PORT is responding, but the listener is not the expected PlanLoop server." >&2
      echo "Refusing to treat a foreign MCP runtime as healthy." >&2
      exit 1
    fi
  fi

  local listener_verified=0
  if [[ -n "$listener_pid" ]]; then
    if ! listener_matches_owned_server "$listener_pid"; then
      echo "Port $PORT is already in use by pid $listener_pid, but it is not this repo's launchd server." >&2
      echo "Refusing to kill a process without matching launchd, binary, root, and port identity." >&2
      exit 1
    fi
    listener_verified=1
  fi

  stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"

  if [[ "$listener_verified" -eq 1 ]]; then
    kill "$listener_pid" >/dev/null 2>&1 || true
    for _ in {1..20}; do
      if ! kill -0 "$listener_pid" >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
  fi

  ensure_fresh_build

  echo "Starting MCP server on $local_mcp_url"
  submit_mcp_server_job \
    "$SERVER_LAUNCHD_LABEL" \
    "$SERVER_LOG" \
    "$SERVER_LOG" \
    "$(find_node_bin)" \
    "$ROOT_DIR/dist/index.js" \
    --root "$ROOT_PATH" \
    --port "$PORT" \
    --host "$HOST"

  wait_for_health
  write_pid_file_for_label "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" || true
  echo "MCP server is healthy."
}

extract_tunnel_url() {
  if [[ ! -f "$TUNNEL_LOG" ]]; then
    return 1
  fi

  grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | tail -n 1
}

restart_tunnel() {
  stop_launchctl_job "$TUNNEL_LAUNCHD_LABEL" "$TUNNEL_PID_FILE" "Cloudflare tunnel"
  rm -f "$URL_FILE"

  echo "Starting Cloudflare tunnel for $local_mcp_url" >&2
  submit_launchctl_job \
    "$TUNNEL_LAUNCHD_LABEL" \
    "$TUNNEL_LOG" \
    "$TUNNEL_LOG" \
    "$(find_cloudflared_bin)" \
    tunnel \
    --url "http://$HOST:$PORT" \
    --no-autoupdate
  write_pid_file_for_label "$TUNNEL_LAUNCHD_LABEL" "$TUNNEL_PID_FILE" || true

  for _ in {1..60}; do
    local url
    url="$(extract_tunnel_url || true)"
    if [[ -n "$url" ]]; then
      printf '%s/mcp\n' "$url" > "$URL_FILE"
      TUNNEL_BASE_URL="$url"
      return 0
    fi

    if ! launchctl_job_running "$TUNNEL_LAUNCHD_LABEL"; then
      echo "Cloudflare tunnel exited unexpectedly." >&2
      tail -n 60 "$TUNNEL_LOG" >&2 || true
      exit 1
    fi

    sleep 1
  done

  echo "Timed out waiting for a trycloudflare URL." >&2
  tail -n 60 "$TUNNEL_LOG" >&2 || true
  exit 1
}

restart_server_if_needed
TUNNEL_BASE_URL=""
restart_tunnel
connector_url="${TUNNEL_BASE_URL}/mcp"

cat <<EOF
Connector URL: $connector_url
Local MCP URL: $local_mcp_url
Health check: $health_url

Paste the Connector URL into your ChatGPT MCP connector, then test:
- 請列出 MCP_TEST root 目錄。
- 請讀取 docs/test.txt。
- 請搜尋 hello。
EOF
