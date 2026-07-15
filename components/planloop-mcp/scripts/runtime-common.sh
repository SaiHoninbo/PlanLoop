#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"
CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"
TUNNEL_LOG="$RUNTIME_DIR/cloudflared.log"
TUNNEL_PID_FILE="$RUNTIME_DIR/cloudflared.pid"
URL_FILE="$RUNTIME_DIR/connector-url.txt"
TUNNEL_TOKEN_RUNTIME_FILE="$RUNTIME_DIR/cloudflared-token.txt"

launchctl_scope_suffix() {
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$ROOT_DIR" | shasum -a 256 | awk '{print substr($1, 1, 12)}'
    return 0
  fi

  if command -v md5 >/dev/null 2>&1; then
    printf '%s' "$ROOT_DIR" | md5 | awk '{print $NF}'
    return 0
  fi

  printf '%s' "$ROOT_DIR" | cksum | awk '{print $1}'
}

LAUNCHCTL_SCOPE_SUFFIX="$(launchctl_scope_suffix)"
SERVER_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${LAUNCHCTL_SCOPE_SUFFIX}.server"
TUNNEL_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${LAUNCHCTL_SCOPE_SUFFIX}.tunnel"

find_node_bin() {
  local candidate
  for candidate in "${NODE_BIN:-}" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: node" >&2
  exit 1
}

find_cloudflared_bin() {
  local candidate
  for candidate in "${CLOUDFLARED_BIN:-}" "$(command -v cloudflared 2>/dev/null || true)" /opt/homebrew/bin/cloudflared /usr/local/bin/cloudflared; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: cloudflared" >&2
  exit 1
}

launchctl_remove_quiet() {
  launchctl remove "$1" >/dev/null 2>&1 || true
}

launchctl_job_pid() {
  local label="$1"
  launchctl list | awk -v target="$label" '$3 == target { print $1 }'
}

write_pid_file_for_label() {
  local label="$1"
  local pid_file="$2"
  local pid=""

  for _ in {1..20}; do
    pid="$(launchctl_job_pid "$label" || true)"
    if [[ -n "$pid" && "$pid" != "-" ]]; then
      printf '%s\n' "$pid" > "$pid_file"
      return 0
    fi
    sleep 0.25
  done

  rm -f "$pid_file"
  return 1
}

submit_launchctl_job() {
  local label="$1"
  local stdout_path="$2"
  local stderr_path="$3"
  shift 3

  mkdir -p "$RUNTIME_DIR"
  : > "$stdout_path"
  if [[ "$stderr_path" != "$stdout_path" ]]; then
    : > "$stderr_path"
  fi

  launchctl_remove_quiet "$label"
  launchctl submit -l "$label" -o "$stdout_path" -e "$stderr_path" -- "$@"
}

stop_launchctl_job() {
  local label="$1"
  local pid_file="$2"
  local human_label="$3"

  local pid_before=""
  pid_before="$(launchctl_job_pid "$label" || true)"
  launchctl_remove_quiet "$label"

  if [[ -n "$pid_before" && "$pid_before" != "-" ]]; then
    echo "Stopped $human_label (pid $pid_before)."
    rm -f "$pid_file"
    return 0
  fi

  if [[ -f "$pid_file" ]]; then
    echo "Removed stale $human_label pid file."
  fi

  rm -f "$pid_file"
}

launchctl_job_running() {
  local pid
  pid="$(launchctl_job_pid "$1" || true)"
  [[ -n "$pid" && "$pid" != "-" ]]
}

tunnel_job_running() {
  launchctl_job_running "$TUNNEL_LAUNCHD_LABEL"
}

server_job_running() {
  launchctl_job_running "$SERVER_LAUNCHD_LABEL"
}

prepare_tunnel_token_file() {
  local configured_path="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}"

  if [[ -f "$configured_path" ]]; then
    printf '%s\n' "$configured_path"
    return 0
  fi

  if [[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
    mkdir -p "$RUNTIME_DIR"
    local previous_umask
    previous_umask="$(umask)"
    umask 077
    printf '%s\n' "$CLOUDFLARE_TUNNEL_TOKEN" > "$TUNNEL_TOKEN_RUNTIME_FILE"
    chmod 600 "$TUNNEL_TOKEN_RUNTIME_FILE"
    umask "$previous_umask"
    printf '%s\n' "$TUNNEL_TOKEN_RUNTIME_FILE"
    return 0
  fi

  return 1
}

start_named_tunnel_job() {
  submit_launchctl_job \
    "$TUNNEL_LAUNCHD_LABEL" \
    "$TUNNEL_LOG" \
    "$TUNNEL_LOG" \
    "$ROOT_DIR/scripts/run-named-tunnel.sh"
  write_pid_file_for_label "$TUNNEL_LAUNCHD_LABEL" "$TUNNEL_PID_FILE" || true
}
