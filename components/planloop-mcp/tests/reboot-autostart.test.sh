#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
INSTALLER="$SOURCE_ROOT/scripts/install-8787-launch-agent.sh"
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEMP_ROOT"' EXIT

[[ -x "$INSTALLER" ]]

PLIST_PATH="$TEMP_ROOT/planloop-8787.plist"
bash "$INSTALLER" render > "$PLIST_PATH"
plutil -lint "$PLIST_PATH" >/dev/null

grep -Fq '<string>tech.foodiebro.planloop.mcp-8787.autostart</string>' "$PLIST_PATH"
grep -Fq '<string>/bin/bash</string>' "$PLIST_PATH"
grep -Fq "<string>$SOURCE_ROOT/scripts/start-mcp-local.sh</string>" "$PLIST_PATH"
grep -Fq "<string>$SOURCE_ROOT/mcp-roots.conf</string>" "$PLIST_PATH"
grep -Fq '<key>RunAtLoad</key>' "$PLIST_PATH"
grep -Fq '<true/>' "$PLIST_PATH"
grep -Fq '<key>KeepAlive</key>' "$PLIST_PATH"
grep -Fq '<false/>' "$PLIST_PATH"
grep -Fq '<integer>30</integer>' "$PLIST_PATH"
grep -Fq '<key>MCP_LOCAL_AUTH_MODE</key>' "$PLIST_PATH"
grep -Fq '<string>cloudflare_access</string>' "$PLIST_PATH"
grep -Fq '<key>PLANLOOP_MCP_LOCAL_START_TUNNEL</key>' "$PLIST_PATH"
grep -Fq '<string>true</string>' "$PLIST_PATH"
! grep -Eqi 'token-file|bearer|authorization|access-token|tunnel-token' "$PLIST_PATH"

echo "reboot autostart plist render/validation test passed."
