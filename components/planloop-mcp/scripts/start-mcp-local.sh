#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

CONFIG_PATH="${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}"
PROJECT_TARGETS_PATH="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
# HOST is the socket bind address. ALLOWED_HOSTS only validates the HTTP Host
# header; it does not widen the listener or publish DNS. Keep this distinction
# explicit so a named tunnel may address the loopback-only runtime safely.
LOCAL_HOST="127.0.0.1"
LOCAL_ALLOWED_HOSTS="127.0.0.1,localhost,[::1],mcp.foodiebro.tech"
LOCAL_PORT="${LEGACY_LOCAL_PORT:-8787}"

config_has_mappings() {
  [[ -f "$CONFIG_PATH" ]] && grep -Eq '^[[:space:]]*[^#[:space:]][^=]*=[^=].*$' "$CONFIG_PATH"
}

if ! config_has_mappings; then
  if [[ ! -t 0 ]]; then
    echo "mcp-local 尚未設定 repo mapping：$CONFIG_PATH" >&2
    echo "請先建立 alias=/absolute/path 設定；互動式 .command 會在首次啟動時提示輸入。" >&2
    exit 1
  fi

  echo "mcp-local 尚未設定 repo；先建立 temporary legacy mapping。"
  if ! MCP_ROOTS_FILE="$CONFIG_PATH" MCP_ROOT_MANAGER_SOURCE_ONLY=1 \
    bash -c 'source "$1"; add_repo_manually' bash "$ROOT_DIR/scripts/manage-mcp-roots.sh"; then
    echo "mcp-local repo mapping 建立失敗。" >&2
    exit 1
  fi
fi

if ! config_has_mappings; then
  echo "mcp-local 的 repo mapping 仍為空：$CONFIG_PATH" >&2
  exit 1
fi

echo "啟動 mcp-local temporary local readonly runtime：http://$LOCAL_HOST:$LOCAL_PORT/mcp"
echo "此入口不使用 Desktop descriptor／Cloud authority，且固定只綁定 loopback。"

env \
  -u MCP_ACCESS_EXCHANGE_MODE \
  -u MCP_CONTROLLED_MODE \
  -u MCP_CONTROL_PLANE_URL \
  -u MCP_DEVICE_REPO_MAPPINGS_FILE \
  -u MCP_ENDPOINT_IDENTITY \
  -u MCP_LOCAL_ROOT_APPROVALS_FILE \
  -u MCP_REQUIRE_REPO_PROVENANCE \
  -u MCP_ROOTS \
  PORT="$LOCAL_PORT" \
  HOST="$LOCAL_HOST" \
  ALLOWED_HOSTS="$LOCAL_ALLOWED_HOSTS" \
  MCP_ROOTS_FILE="$CONFIG_PATH" \
  MCP_PROJECT_TARGETS_FILE="$PROJECT_TARGETS_PATH" \
  bash "$ROOT_DIR/scripts/start-multi-root-from-file.sh" "$CONFIG_PATH"

if [[ "${PLANLOOP_MCP_LOCAL_START_TUNNEL:-true}" != "true" ]]; then
  echo "mcp-local tunnel 已由設定停用；只保留本機 ${LOCAL_HOST}:${LOCAL_PORT}。"
  exit 0
fi

if tunnel_job_running; then
  echo "mcp-local named tunnel 已在執行；Cloudflare tunnel identity 由既有 token/config 決定。"
elif prepare_tunnel_token_file || [[ -f "${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}" ]]; then
  echo "啟動 mcp-local named tunnel；Cloudflare route 仍由既有 tunnel 設定管理。"
  start_named_tunnel_job
else
  echo "找不到 mcp-local tunnel token/config；只啟動本機 runtime，未修改 tunnel。" >&2
fi

echo "mcp-local local endpoint: http://$LOCAL_HOST:$LOCAL_PORT/mcp"
echo "mcp-local health: http://$LOCAL_HOST:$LOCAL_PORT/health"
