#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_PATH="${CLOUDFLARED_CONFIG:-$ROOT_DIR/cloudflared/config.yml}"

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "Missing required command: cloudflared" >&2
  exit 1
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Copy cloudflared/config.yml.example to cloudflared/config.yml and fill in your tunnel UUID and credentials path." >&2
  exit 1
fi

echo "Using cloudflared config: $CONFIG_PATH"
cloudflared tunnel --config "$CONFIG_PATH" run
