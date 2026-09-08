#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
# These lanes are part of the cross-component contract. Do not make them
# environment-overridable: the TypeScript admission gate and Desktop
# descriptor must agree with the shell launchers.
LEGACY_LOCAL_PORT=8787
MANAGED_RUNTIME_PORT=8788
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"
CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"
TUNNEL_LOG="$RUNTIME_DIR/cloudflared.log"
TUNNEL_PID_FILE="$RUNTIME_DIR/cloudflared.pid"
URL_FILE="$RUNTIME_DIR/connector-url.txt"
TUNNEL_TOKEN_RUNTIME_FILE="$RUNTIME_DIR/cloudflared-token.txt"

reject_managed_configuration_on_legacy_port() {
  local port="$1"
  [[ "$port" == "$LEGACY_LOCAL_PORT" ]] || return 0

  if [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" == "true" ||
        "${MCP_CONTROLLED_MODE:-false}" == "true" ||
        -n "${MCP_CONTROL_PLANE_URL:-}" ||
        -n "${MCP_ENDPOINT_IDENTITY:-}" ||
        -n "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" ||
        -n "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" ||
        "${MCP_REQUIRE_REPO_PROVENANCE:-false}" == "true" ]]; then
    echo "Legacy port ${LEGACY_LOCAL_PORT} cannot carry managed Cloud authority; use managed port ${MANAGED_RUNTIME_PORT}." >&2
    return 1
  fi
}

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

find_ripgrep_bin() {
  local candidate
  for candidate in "${MCP_RG_BIN:-}" "$(command -v rg 2>/dev/null || true)" /opt/homebrew/bin/rg /usr/local/bin/rg; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: rg" >&2
  echo "Set MCP_RG_BIN or install ripgrep before starting the MCP server." >&2
  exit 1
}

find_cloudflared_bin() {
  local candidate
  for candidate in \
    "${CLOUDFLARED_BIN:-}" \
    "$(command -v cloudflared 2>/dev/null || true)" \
    "$ROOT_DIR/.bin/cloudflared" \
    "$HOME/.local/bin/cloudflared" \
    "$HOME/bin/cloudflared" \
    "$HOME/.homebrew/bin/cloudflared" \
    /opt/homebrew/bin/cloudflared \
    /usr/local/bin/cloudflared \
    /usr/bin/cloudflared; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: cloudflared" >&2
  echo "Searched CLOUDFLARED_BIN, PATH, the MCP .bin directory, user-local bin directories, and common Homebrew paths." >&2
  echo "Install Cloudflare's tunnel client, or set CLOUDFLARED_BIN to an executable absolute path." >&2
  echo "Example: CLOUDFLARED_BIN=/absolute/path/cloudflared \"$ROOT_DIR/MCP Root Manager.command\"" >&2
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

submit_mcp_server_job() {
  local label="$1"
  local stdout_path="$2"
  local stderr_path="$3"
  local node_bin="$4"
  shift 4

  local ripgrep_bin
  local ripgrep_dir
  local -a launch_env
  ripgrep_bin="$(find_ripgrep_bin)"
  ripgrep_dir="$(dirname "$ripgrep_bin")"
  launch_env=(
    "MCP_RG_BIN=$ripgrep_bin"
    "PATH=$ripgrep_dir:$RUNTIME_DIR:/usr/bin:/bin"
    "NODE_OPTIONS=--preserve-symlinks"
  )
  # The sidecar is advisory metadata only, but the local lane must retain its
  # explicit path across launchd's scrubbed environment so LOCAL_ONLY can
  # filter classified active targets. Managed 8788 never relies on it.
  if [[ -n "${MCP_PROJECT_TARGETS_FILE:-}" ]]; then
    launch_env+=("MCP_PROJECT_TARGETS_FILE=$MCP_PROJECT_TARGETS_FILE")
  fi
  # Optional 8787 mcp-local bearer guard.  Pass only the owner-readable token
  # file path; the secret itself is read by the Node process and is never put
  # in launch arguments, logs, or status payloads.
  if [[ -n "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" ]]; then
    launch_env+=("MCP_LOCAL_AUTH_TOKEN_FILE=$MCP_LOCAL_AUTH_TOKEN_FILE")
  fi

  submit_launchctl_job \
    "$label" \
    "$stdout_path" \
    "$stderr_path" \
    /usr/bin/env \
    "${launch_env[@]}" \
    "$node_bin" \
    "$@"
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
  if [[ -n "$pid" && "$pid" != "-" ]]; then
    return 0
  fi

  # `launchctl list` can omit submitted GUI jobs even while they are running.
  # Use the authoritative per-job printout as a bounded fallback so the
  # manager does not report a healthy named tunnel as stopped.
  launchctl print "gui/$(id -u)/$1" 2>/dev/null | grep -Fq -- "state = running"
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
