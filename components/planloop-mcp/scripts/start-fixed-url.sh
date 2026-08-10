#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"
FIXED_URL="https://mcp.foodiebro.tech/mcp"
SHARED_CONTRACTS_ROOT="${PLANLOOP_SHARED_CONTRACTS_ROOT:-$ROOT_DIR/../../packages/shared-contracts}"

if [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" != "true" || -z "${MCP_CONTROL_PLANE_URL:-}" || -z "${MCP_ENDPOINT_IDENTITY:-}" || -z "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" || -z "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" ]]; then
  echo "Fixed URL server startup is fail-closed until request-scoped authority is configured." >&2
  echo "Required: MCP_ACCESS_EXCHANGE_MODE=true, MCP_CONTROL_PLANE_URL, MCP_ENDPOINT_IDENTITY, MCP_DEVICE_REPO_MAPPINGS_FILE, MCP_LOCAL_ROOT_APPROVALS_FILE." >&2
  exit 1
fi

NODE_RUNTIME_BIN="$(find_node_bin)"
if ! "$NODE_RUNTIME_BIN" -e 'const u=new URL(process.argv[1]); if(u.protocol!=="https:"||!u.hostname||u.username||u.password||u.search||u.hash||(u.pathname!==""&&u.pathname!=="/")||process.argv[1]!==u.origin)process.exit(1)' "$MCP_CONTROL_PLANE_URL"; then
  echo "Managed $MANAGED_RUNTIME_PORT requires a credential-free HTTPS Cloud control-plane origin." >&2
  exit 1
fi

if [[ ! -f "$MCP_DEVICE_REPO_MAPPINGS_FILE" ]]; then
  echo "Missing managed device repository mapping file: $MCP_DEVICE_REPO_MAPPINGS_FILE" >&2
  echo "Declare repositories through authenticated Desktop/Cloud authority before starting the server." >&2
  exit 1
fi

if [[ ! -f "$MCP_LOCAL_ROOT_APPROVALS_FILE" ]]; then
  echo "Missing local repository approval file: $MCP_LOCAL_ROOT_APPROVALS_FILE" >&2
  exit 1
fi

LOCAL_TSC_BIN="$ROOT_DIR/node_modules/.bin/tsc"
SHARED_TSC_BIN="$SHARED_CONTRACTS_ROOT/node_modules/.bin/tsc"
if [[ ! -x "$SHARED_TSC_BIN" ]]; then
  echo "Missing local Shared Contracts TypeScript compiler: $SHARED_TSC_BIN" >&2
  echo "Install the existing workspace dependencies before starting; startup never installs or changes dependencies." >&2
  exit 1
fi
if [[ ! -x "$LOCAL_TSC_BIN" ]]; then
  cat >&2 <<EOF
缺少本地 TypeScript compiler：$LOCAL_TSC_BIN
請先安裝此 MCP runtime 的依賴，再重新啟動：
  cd "$ROOT_DIR"
  npm ci --no-audit --no-fund
EOF
  exit 1
fi

echo "Building PlanLoop Shared Contracts runtime..."
npm --prefix "$SHARED_CONTRACTS_ROOT" run build

echo "Building PlanLoop MCP runtime..."
(cd "$ROOT_DIR" && npm run build)

echo "Starting local MCP server with Cloud-validated request-scoped repository binding..."
(
  cd "$ROOT_DIR"
PORT="$MANAGED_RUNTIME_PORT" MCP_REQUIRE_REPO_PROVENANCE=true bash ./scripts/start-multi-root-from-file.sh
)

echo
echo "Local MCP server is ready. Existing tunnel, Cloudflare, DNS, and token state were not read or changed."
echo "Connector URL (when an independently managed tunnel is healthy):"
echo "$FIXED_URL"
