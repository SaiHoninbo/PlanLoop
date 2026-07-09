#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"
CONFIG_PATH="${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}"

CLOUDFLARED_BIN="$(find_cloudflared_bin)"

if token_file="$(prepare_tunnel_token_file)"; then
  echo "Using Cloudflare tunnel token file."
  exec "$CLOUDFLARED_BIN" tunnel run --token-file "$token_file"
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Provide CLOUDFLARE_TUNNEL_TOKEN or save it to ${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}," >&2
  echo "or copy cloudflared/config.yml.example to cloudflared/config.yml and fill in your tunnel UUID and credentials path." >&2
  exit 1
fi

echo "Using cloudflared config: $CONFIG_PATH"
exec "$CLOUDFLARED_BIN" tunnel --config "$CONFIG_PATH" run
