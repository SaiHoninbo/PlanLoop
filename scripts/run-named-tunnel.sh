#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_PATH="${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}"
TOKEN_PATH="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}"

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "Missing required command: cloudflared" >&2
  exit 1
fi

TUNNEL_TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
if [[ -z "$TUNNEL_TOKEN" && -f "$TOKEN_PATH" ]]; then
  TUNNEL_TOKEN="$(tr -d '\r\n' < "$TOKEN_PATH")"
fi

if [[ -n "$TUNNEL_TOKEN" ]]; then
  echo "Using Cloudflare tunnel token."
  exec cloudflared tunnel run --token "$TUNNEL_TOKEN"
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Provide CLOUDFLARE_TUNNEL_TOKEN or save it to $TOKEN_PATH," >&2
  echo "or copy cloudflared/config.yml.example to cloudflared/config.yml and fill in your tunnel UUID and credentials path." >&2
  exit 1
fi

echo "Using cloudflared config: $CONFIG_PATH"
exec cloudflared tunnel --config "$CONFIG_PATH" run
