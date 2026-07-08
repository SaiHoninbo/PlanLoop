#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_PATH="${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}"
TOKEN_PATH="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}"
FIXED_URL="https://mcp.foodiebro.tech/mcp"
TUNNEL_MATCH="cloudflared tunnel run"

print_missing_config_help() {
  cat <<EOF
固定網址模式尚未完成設定。

優先建議使用 token 模式：
1. 在 Cloudflare Zero Trust 的 mcp-local 頁面按 Add a connector
2. 取得 cloudflared tunnel run --token ... 裡的 token
3. 將 token 存到：
   $TOKEN_PATH

或使用舊的 config.yml 模式：
1. cloudflared tunnel login
2. cloudflared tunnel create mcp-local
3. cloudflared tunnel route dns mcp-local mcp.foodiebro.tech
4. 編輯 $CONFIG_PATH
   - 將 tunnel UUID 填入 tunnel:
   - 將 credentials-file 指向 ~/.cloudflared/<UUID>.json
EOF
}

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "Missing required command: cloudflared" >&2
  exit 1
fi

TUNNEL_TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
if [[ -z "$TUNNEL_TOKEN" && -f "$TOKEN_PATH" ]]; then
  TUNNEL_TOKEN="$(tr -d '\r\n' < "$TOKEN_PATH")"
fi

if [[ -z "$TUNNEL_TOKEN" ]]; then
  if [[ ! -f "$CONFIG_PATH" ]]; then
    echo "Missing config file: $CONFIG_PATH" >&2
    print_missing_config_help >&2
    exit 1
  fi

  if grep -Eq 'REPLACE_WITH_TUNNEL_UUID|YOUR_TUNNEL_UUID|YOUR_MAC_USERNAME' "$CONFIG_PATH"; then
    print_missing_config_help >&2
    exit 1
  fi
fi

echo "Starting local MCP server with configured roots..."
(cd "$ROOT_DIR" && npm run roots:start:file)

echo
echo "Validating named tunnel config..."
(cd "$ROOT_DIR" && ./scripts/validate-named-tunnel.sh)

echo
if pgrep -f "$TUNNEL_MATCH" >/dev/null 2>&1; then
  echo "Named tunnel is already running."
else
  echo "Starting named tunnel in the background..."
  nohup "$ROOT_DIR/scripts/run-named-tunnel.sh" >/tmp/llm-mcp-named-tunnel.log 2>&1 &
  sleep 2
fi

echo
echo "Fixed connector URL:"
echo "$FIXED_URL"
