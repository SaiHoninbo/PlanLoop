#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
TUNNEL_LOG="$RUNTIME_DIR/cloudflared.log"
TUNNEL_PID_FILE="$RUNTIME_DIR/cloudflared.pid"
URL_FILE="$RUNTIME_DIR/connector-url.txt"

ROOT_PATH="${ROOT_PATH:-$HOME/mcp-test}"
PORT="${PORT:-8787}"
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
require_command cloudflared
require_command node
require_command npm

if [[ ! -d "$ROOT_PATH" ]]; then
  echo "Root path does not exist: $ROOT_PATH" >&2
  exit 1
fi

is_pid_running() {
  local pid="$1"
  kill -0 "$pid" >/dev/null 2>&1
}

stop_pid_file() {
  local pid_file="$1"
  local label="$2"

  if [[ ! -f "$pid_file" ]]; then
    return 0
  fi

  local pid
  pid="$(cat "$pid_file")"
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
    echo "Stopped $label (pid $pid)."
  fi

  rm -f "$pid_file"
}

find_listener_pid() {
  lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -n 1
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

ensure_build() {
  if [[ ! -f "$ROOT_DIR/dist/index.js" ]]; then
    echo "Build output missing. Running npm run build..."
    (cd "$ROOT_DIR" && npm run build)
  fi
}

restart_server_if_needed() {
  if [[ "$FORCE_SERVER_RESTART" -eq 0 ]] && probe_health; then
    echo "MCP server already healthy at $health_url"
    return 0
  fi

  stop_pid_file "$SERVER_PID_FILE" "MCP server"

  local listener_pid
  listener_pid="$(find_listener_pid || true)"
  if [[ -n "$listener_pid" ]]; then
    if [[ "$FORCE_SERVER_RESTART" -ne 1 ]]; then
      echo "Port $PORT is already in use by pid $listener_pid, but /health is not responding." >&2
      echo "Refusing to kill a process not started by this script. Re-run with --restart-server if you want to replace it." >&2
      exit 1
    fi

    kill "$listener_pid" >/dev/null 2>&1 || true
    for _ in {1..20}; do
      if ! kill -0 "$listener_pid" >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
  fi

  ensure_build

  echo "Starting MCP server on $local_mcp_url"
  : > "$SERVER_LOG"
  (
    cd "$ROOT_DIR"
    nohup node dist/index.js --root "$ROOT_PATH" --port "$PORT" --host "$HOST" >"$SERVER_LOG" 2>&1 &
    echo $! > "$SERVER_PID_FILE"
  )

  wait_for_health
  echo "MCP server is healthy."
}

extract_tunnel_url() {
  if [[ ! -f "$TUNNEL_LOG" ]]; then
    return 1
  fi

  grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | tail -n 1
}

restart_tunnel() {
  stop_pid_file "$TUNNEL_PID_FILE" "Cloudflare tunnel"
  rm -f "$URL_FILE"

  echo "Starting Cloudflare tunnel for $local_mcp_url" >&2
  : > "$TUNNEL_LOG"
  nohup cloudflared tunnel --url "http://$HOST:$PORT" --no-autoupdate >"$TUNNEL_LOG" 2>&1 &
  echo $! > "$TUNNEL_PID_FILE"

  for _ in {1..60}; do
    local url
    url="$(extract_tunnel_url || true)"
    if [[ -n "$url" ]]; then
      printf '%s/mcp\n' "$url" > "$URL_FILE"
      TUNNEL_BASE_URL="$url"
      return 0
    fi

    local pid
    pid="$(cat "$TUNNEL_PID_FILE")"
    if ! is_pid_running "$pid"; then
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
