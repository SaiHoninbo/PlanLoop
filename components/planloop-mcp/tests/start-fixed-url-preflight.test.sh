#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT

mkdir -p "$TEMP_DIR/scripts" "$TEMP_DIR/bin" "$TEMP_DIR/canonical" "$TEMP_DIR/shared/node_modules/.bin"

# The Finder/command launcher must invoke the server-only script through bash.
# The promoted script is intentionally a non-executable source file (0644), so
# a direct ./scripts/start-fixed-url.sh call would fail before the preflight.
mkdir -p "$TEMP_DIR/launcher/scripts"
cp "$ROOT_DIR/scripts/mcp-command.sh" "$TEMP_DIR/launcher/scripts/mcp-command.sh"
cp "$ROOT_DIR/scripts/runtime-common.sh" "$TEMP_DIR/launcher/scripts/runtime-common.sh"
cat > "$TEMP_DIR/launcher/scripts/start-fixed-url.sh" <<'EOF'
#!/usr/bin/env bash
printf 'launched\n' > "$MCP_COMMAND_LAUNCH_MARKER"
EOF
chmod 0644 "$TEMP_DIR/launcher/scripts/start-fixed-url.sh"
MCP_COMMAND_LAUNCH_MARKER="$TEMP_DIR/mcp-command-launch.marker" \
  bash "$TEMP_DIR/launcher/scripts/mcp-command.sh" root-manager
grep -Fxq "launched" "$TEMP_DIR/mcp-command-launch.marker"

cp "$ROOT_DIR/scripts/start-fixed-url.sh" "$TEMP_DIR/scripts/start-fixed-url.sh"
cp "$ROOT_DIR/scripts/runtime-common.sh" "$TEMP_DIR/scripts/runtime-common.sh"
chmod +x "$TEMP_DIR/scripts/start-fixed-url.sh"

cat > "$TEMP_DIR/bin/cloudflared" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$TEMP_DIR/bin/cloudflared"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TEMP_DIR/shared/node_modules/.bin/tsc"
chmod +x "$TEMP_DIR/shared/node_modules/.bin/tsc"

cat > "$TEMP_DIR/bin/npm" <<'EOF'
#!/usr/bin/env bash
printf 'unexpected npm invocation\n' > "$START_FIXED_URL_NPM_MARKER"
exit 99
EOF
chmod +x "$TEMP_DIR/bin/npm"

printf 'test-token\n' > "$TEMP_DIR/token.txt"
printf '{"schemaVersion":1,"mappings":[]}\n' > "$TEMP_DIR/mappings.json"
printf '{"schemaVersion":1,"approvals":[]}\n' > "$TEMP_DIR/approvals.json"
TOKEN_HASH_BEFORE="$(shasum -a 256 "$TEMP_DIR/token.txt" | awk '{print $1}')"
NPM_MARKER="$TEMP_DIR/npm.marker"

OUTPUT="$TEMP_DIR/output.txt"
set +e
PATH="$TEMP_DIR/bin:/usr/bin:/bin" \
  CLOUDFLARED_BIN="$TEMP_DIR/bin/cloudflared" \
  CLOUDFLARE_TUNNEL_TOKEN_FILE="$TEMP_DIR/token.txt" \
  MCP_ACCESS_EXCHANGE_MODE=true \
  MCP_CONTROL_PLANE_URL="https://cloud.example" \
  MCP_ENDPOINT_IDENTITY="endpoint_identity_123456" \
  MCP_DEVICE_REPO_MAPPINGS_FILE="$TEMP_DIR/mappings.json" \
  MCP_LOCAL_ROOT_APPROVALS_FILE="$TEMP_DIR/approvals.json" \
  PLANLOOP_CANONICAL_ROOT="$TEMP_DIR/canonical" \
  PLANLOOP_SHARED_CONTRACTS_ROOT="$TEMP_DIR/shared" \
  START_FIXED_URL_NPM_MARKER="$NPM_MARKER" \
  bash "$TEMP_DIR/scripts/start-fixed-url.sh" > "$OUTPUT" 2>&1
EXIT_CODE=$?
set -e

if [[ "$EXIT_CODE" -eq 0 ]]; then
  echo "Expected missing local tsc to fail closed." >&2
  exit 1
fi
grep -q "缺少本地 TypeScript compiler" "$OUTPUT"
grep -q "npm ci --no-audit --no-fund" "$OUTPUT"
if [[ -e "$NPM_MARKER" ]]; then
  echo "Expected preflight to stop before npm run build." >&2
  exit 1
fi
TOKEN_HASH_AFTER="$(shasum -a 256 "$TEMP_DIR/token.txt" | awk '{print $1}')"
if [[ "$TOKEN_HASH_BEFORE" != "$TOKEN_HASH_AFTER" ]]; then
  echo "Server-only preflight must not read/write tunnel-token workflow state." >&2
  exit 1
fi

# A stale or absent shared dist must never be used implicitly.  The server-only
# launcher builds Shared Contracts first, then the MCP runtime, and still never
# enters any tunnel/token workflow.
mkdir -p "$TEMP_DIR/node_modules/.bin"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TEMP_DIR/node_modules/.bin/tsc"
chmod +x "$TEMP_DIR/node_modules/.bin/tsc"
mkdir -p "$TEMP_DIR/src" "$TEMP_DIR/dist"
printf 'export const fixture = true;\n' > "$TEMP_DIR/src/index.ts"
printf '{"name":"fixture","scripts":{"build":"true"}}\n' > "$TEMP_DIR/package.json"
printf '{"lockfileVersion":3}\n' > "$TEMP_DIR/package-lock.json"
printf '{"compilerOptions":{}}\n' > "$TEMP_DIR/tsconfig.json"
cat > "$TEMP_DIR/scripts/start-multi-root-from-file.sh" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$TEMP_DIR/scripts/start-multi-root-from-file.sh"
BUILD_LOG="$TEMP_DIR/build-order.log"
cat > "$TEMP_DIR/bin/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$START_FIXED_URL_BUILD_LOG"
printf 'rebuilt fixture\n' > "$START_FIXED_URL_COMPONENT_ROOT/dist/index.js"
exit 0
EOF
chmod +x "$TEMP_DIR/bin/npm"
PATH="$TEMP_DIR/bin:/usr/bin:/bin" \
  MCP_ACCESS_EXCHANGE_MODE=true \
  MCP_CONTROL_PLANE_URL="https://cloud.example" \
  MCP_ENDPOINT_IDENTITY="endpoint_identity_123456" \
  MCP_DEVICE_REPO_MAPPINGS_FILE="$TEMP_DIR/mappings.json" \
  MCP_LOCAL_ROOT_APPROVALS_FILE="$TEMP_DIR/approvals.json" \
  PLANLOOP_CANONICAL_ROOT="$TEMP_DIR/canonical" \
  PLANLOOP_SHARED_CONTRACTS_ROOT="$TEMP_DIR/shared" \
  START_FIXED_URL_BUILD_LOG="$BUILD_LOG" \
  START_FIXED_URL_COMPONENT_ROOT="$TEMP_DIR" \
  bash "$TEMP_DIR/scripts/start-fixed-url.sh" >/dev/null
sed -n '1p' "$BUILD_LOG" | grep -Fxq -- "--prefix $TEMP_DIR/shared run build"
sed -n '2p' "$BUILD_LOG" | grep -Fxq -- "run build"
[[ "$(wc -l < "$BUILD_LOG" | tr -d ' ')" == "2" ]]

echo "start-fixed-url preflight test passed."
