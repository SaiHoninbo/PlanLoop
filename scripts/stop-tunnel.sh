#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

stop_launchctl_job "$TUNNEL_LAUNCHD_LABEL" "$TUNNEL_PID_FILE" "Cloudflare tunnel"
stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"
rm -f "$URL_FILE"
