#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEMP_ROOT"' EXIT

grep -Fq 'scripts/mcp-root-manager-menu.sh' "$SOURCE_ROOT/MCP Root Manager.command"
if grep -Fq 'scripts/start-mcp-local.sh' "$SOURCE_ROOT/MCP Root Manager.command"; then
  echo ".command must route through the selectable entry menu." >&2
  exit 1
fi

COMPONENT_ROOT="$TEMP_ROOT/planloop-mcp"
BIN_DIR="$TEMP_ROOT/bin"
CONFIG_FILE="$TEMP_ROOT/mcp-roots.conf"
CAPTURE_FILE="$TEMP_ROOT/local-launch.txt"
mkdir -p "$COMPONENT_ROOT/scripts" "$BIN_DIR" "$TEMP_ROOT/repo"
cp "$SOURCE_ROOT/scripts/runtime-common.sh" "$COMPONENT_ROOT/scripts/runtime-common.sh"
cp "$SOURCE_ROOT/scripts/start-mcp-local.sh" "$COMPONENT_ROOT/scripts/start-mcp-local.sh"

cat > "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${MCP_ACCESS_EXCHANGE_MODE:-}" || -n "${MCP_CONTROLLED_MODE:-}" || -n "${MCP_CONTROL_PLANE_URL:-}" || -n "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" || -n "${MCP_ENDPOINT_IDENTITY:-}" || -n "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" || -n "${MCP_REQUIRE_REPO_PROVENANCE:-}" ]]; then
  echo "managed authority variables leaked into mcp-local" >&2
  exit 42
fi

printf 'PORT=%s\nHOST=%s\nALLOWED_HOSTS=%s\nMCP_ROOTS_FILE=%s\nMCP_LOCAL_AUTH_TOKEN_FILE=%s\n' "$PORT" "$HOST" "$ALLOWED_HOSTS" "$MCP_ROOTS_FILE" "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" > "$MCP_LOCAL_CAPTURE"
EOF
chmod +x "$COMPONENT_ROOT/scripts/start-mcp-local.sh" "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh"

cat > "$BIN_DIR/launchctl" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$BIN_DIR/launchctl"

printf 'legacy=%s\n' "$TEMP_ROOT/repo" > "$CONFIG_FILE"

PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  MCP_ACCESS_EXCHANGE_MODE=true \
  MCP_CONTROL_PLANE_URL="https://should-not-leak.example" \
  MCP_ENDPOINT_IDENTITY="should-not-leak" \
  MCP_DEVICE_REPO_MAPPINGS_FILE="$TEMP_ROOT/mappings.json" \
  MCP_LOCAL_ROOT_APPROVALS_FILE="$TEMP_ROOT/approvals.json" \
  MCP_REQUIRE_REPO_PROVENANCE=true \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null

grep -Fxq 'PORT=8787' "$CAPTURE_FILE"
# The public-looking host is an HTTP Host-header allowlist entry only; the
# process must still bind loopback and never receive mcp.foodiebro.tech as HOST.
grep -Fxq 'HOST=127.0.0.1' "$CAPTURE_FILE"
grep -Fxq 'ALLOWED_HOSTS=127.0.0.1,localhost,[::1],mcp.foodiebro.tech' "$CAPTURE_FILE"
if grep -Fxq 'HOST=mcp.foodiebro.tech' "$CAPTURE_FILE"; then
  echo "mcp.foodiebro.tech must not become the local socket bind address." >&2
  exit 1
fi
grep -Fxq "MCP_ROOTS_FILE=$CONFIG_FILE" "$CAPTURE_FILE"
grep -Fxq 'MCP_LOCAL_AUTH_TOKEN_FILE=' "$CAPTURE_FILE"

AUTH_FILE="$TEMP_ROOT/mcp-local-auth-token"
printf '%s\n' 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKL' > "$AUTH_FILE"
chmod 600 "$AUTH_FILE"
PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  MCP_LOCAL_AUTH_TOKEN_FILE="$AUTH_FILE" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null
grep -Fxq "MCP_LOCAL_AUTH_TOKEN_FILE=$AUTH_FILE" "$CAPTURE_FILE"

# A normal menu restart must retain the secure mode once the default runtime
# token exists, even when the caller does not repeat the enable flag.
mkdir -p "$COMPONENT_ROOT/.mcp-runtime"
DEFAULT_AUTH_FILE="$COMPONENT_ROOT/.mcp-runtime/mcp-local-auth-token"
printf '%s\n' 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKL' > "$DEFAULT_AUTH_FILE"
chmod 600 "$DEFAULT_AUTH_FILE"
PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null
grep -Fxq "MCP_LOCAL_AUTH_TOKEN_FILE=$DEFAULT_AUTH_FILE" "$CAPTURE_FILE"

if PATH="$BIN_DIR:/usr/bin:/bin" \
  PORT=8787 \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_ACCESS_EXCHANGE_MODE=true \
  MCP_CONTROL_PLANE_URL="https://should-not-run.example" \
  bash "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh" >/dev/null 2>&1; then
  echo "legacy 8787 launcher must reject managed authority variables." >&2
  exit 1
fi

echo "mcp-local temporary launcher test passed."
