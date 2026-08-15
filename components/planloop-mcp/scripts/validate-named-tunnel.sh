#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT_DIR/scripts/runtime-common.sh"
CONFIG_PATH="${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}"
TOKEN_PATH="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}"

CLOUDFLARED_BIN_PATH="$(find_cloudflared_bin)"

TUNNEL_TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
if [[ -z "$TUNNEL_TOKEN" && -f "$TOKEN_PATH" ]]; then
  TUNNEL_TOKEN="$(tr -d '\r\n' < "$TOKEN_PATH")"
fi

if [[ -n "$TUNNEL_TOKEN" ]]; then
  echo "Cloudflare tunnel token found."
  exit 0
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Provide CLOUDFLARE_TUNNEL_TOKEN or save it to $TOKEN_PATH," >&2
  echo "or copy cloudflared/config.yml.example to cloudflared/config.yml and fill in your tunnel UUID and credentials path." >&2
  exit 1
fi

"$CLOUDFLARED_BIN_PATH" tunnel --config "$CONFIG_PATH" ingress validate
