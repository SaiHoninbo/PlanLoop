#!/bin/bash
set -euo pipefail
set +x
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
RUNTIME_ROOT="${PLANLOOP_8787_RUNTIME_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd -P)}"
AUTOSTART_DIR="${PLANLOOP_8787_AUTOSTART_DIR:-$SCRIPT_DIR}"
APP_SUPPORT_ROOT="${PLANLOOP_MCP_SUPPORT_ROOT:-$HOME/Library/Application Support/PlanLoopMCP}"
NODE_BIN="${NODE_BIN:-$APP_SUPPORT_ROOT/toolchain/node/bin/node}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-$APP_SUPPORT_ROOT/toolchain/bin/cloudflared}"
TOKEN_FILE="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$APP_SUPPORT_ROOT/cloudflare-secrets/planloop-mcp-tunnel.token}"
ROOT_GATE="$AUTOSTART_DIR/check-roots.mjs"
ROOTS_FILE="${MCP_ROOTS_FILE:-$RUNTIME_ROOT/mcp-roots.conf}"
SIDECAR_FILE="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$ROOTS_FILE")/mcp-project-targets.json}"
PREFLIGHT_ONLY="${1:-}"

blocked() {
  echo "CONNECTOR_GATE=BLOCKED reason=$1" >&2
  exit "${2:-78}"
}

if [[ "$PREFLIGHT_ONLY" != "" && "$PREFLIGHT_ONLY" != "--preflight-only" && "$PREFLIGHT_ONLY" != "--preflight-install-only" ]]; then
  blocked INVALID_ARGUMENT 64
fi
if [[ ! -x "$CLOUDFLARED_BIN" ]]; then blocked CLOUDFLARED_NOT_INSTALLED; fi
if [[ ! -x "$NODE_BIN" || ! -f "$ROOT_GATE" ]]; then blocked ROOT_GATE_UNAVAILABLE; fi
if ! MCP_ROOTS_FILE="$ROOTS_FILE" MCP_PROJECT_TARGETS_FILE="$SIDECAR_FILE" "$NODE_BIN" "$ROOT_GATE"; then
  blocked ROOT_IDENTITY_GATE
fi

if [[ ! -f "$TOKEN_FILE" || -L "$TOKEN_FILE" || ! -s "$TOKEN_FILE" ]]; then blocked TOKEN_FILE_MISSING; fi

OWNER_MODE="$(/usr/bin/stat -f '%u:%Lp' "$TOKEN_FILE")"
EXPECTED_OWNER="$(/usr/bin/id -u)"
if [[ "$OWNER_MODE" != "$EXPECTED_OWNER:600" ]]; then blocked TOKEN_FILE_PERMISSIONS; fi
if [[ "$PREFLIGHT_ONLY" == "--preflight-only" ]]; then
  HEALTH_JSON="$(/usr/bin/curl -fsS --max-time 4 "http://127.0.0.1:${PLANLOOP_8787_PORT:-8787}/health")" || blocked 8787_HEALTH_UNAVAILABLE
  if ! printf '%s' "$HEALTH_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{const v=JSON.parse(s);process.exit(v.status==="ok"&&v.mode==="readonly"&&v.root_label==="MULTI_ROOT"?0:1)}catch{process.exit(1)}})'; then
    blocked 8787_HEALTH_IDENTITY_MISMATCH
  fi
  echo "CONNECTOR_GATE=PASS CONNECTOR_NOT_STARTED=true"
  exit 0
fi
if [[ "$PREFLIGHT_ONLY" == "--preflight-install-only" ]]; then
  echo "CONNECTOR_GATE=PASS CONNECTOR_NOT_STARTED=true HEALTH_DEFERRED_UNTIL_SUPERVISOR=true"
  exit 0
fi

HEALTH_JSON="$(/usr/bin/curl -fsS --max-time 4 "http://127.0.0.1:${PLANLOOP_8787_PORT:-8787}/health")" || blocked 8787_HEALTH_UNAVAILABLE
if ! printf '%s' "$HEALTH_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{const v=JSON.parse(s);process.exit(v.status==="ok"&&v.mode==="readonly"&&v.root_label==="MULTI_ROOT"?0:1)}catch{process.exit(1)}})'; then
  blocked 8787_HEALTH_IDENTITY_MISMATCH
fi
echo "CONNECTOR_GATE=PASS starting_existing_tunnel=true"
exec "$CLOUDFLARED_BIN" tunnel run --token-file "$TOKEN_FILE"
