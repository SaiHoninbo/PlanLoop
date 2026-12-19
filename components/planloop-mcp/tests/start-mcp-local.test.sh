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
NODE_BIN="$(command -v node || true)"
if [[ -n "$NODE_BIN" ]]; then
  ln -s "$NODE_BIN" "$BIN_DIR/node"
fi
cp "$SOURCE_ROOT/scripts/runtime-common.sh" "$COMPONENT_ROOT/scripts/runtime-common.sh"
cp "$SOURCE_ROOT/scripts/start-mcp-local.sh" "$COMPONENT_ROOT/scripts/start-mcp-local.sh"
mkdir -p "$COMPONENT_ROOT/config"
cp "$SOURCE_ROOT/config/access-identity-binding.json" "$COMPONENT_ROOT/config/access-identity-binding.json"
mkdir -p "$COMPONENT_ROOT/scripts/autostart-8787"
export PLANLOOP_TEST_ROOT="$TEMP_ROOT/repo"
# This test covers the launcher environment handoff; keep Root Gate behavior
# represented by a fixture checker instead of weakening the production gate.
cat > "$COMPONENT_ROOT/scripts/autostart-8787/check-roots.mjs" <<'EOF'
process.stdout.write(`legacy=${process.env.PLANLOOP_TEST_ROOT}\n`);
EOF

BINDING_VALUES="$(node --input-type=module - "$COMPONENT_ROOT/config/access-identity-binding.json" <<'NODE'
import fs from "node:fs";
import crypto from "node:crypto";
const binding = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
process.stdout.write([
  binding.teamDomain,
  binding.publicOrigin,
  binding.canonicalAudience,
  binding.canonicalAudienceDigest,
  String(binding.canonicalAudienceLength),
].join("\t"));
NODE
)"
IFS=$'\t' read -r EXPECTED_TEAM_DOMAIN EXPECTED_PUBLIC_ORIGIN EXPECTED_AUDIENCE EXPECTED_AUDIENCE_DIGEST EXPECTED_AUDIENCE_LENGTH <<< "$BINDING_VALUES"

cat > "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${MCP_ACCESS_EXCHANGE_MODE:-}" || -n "${MCP_CONTROLLED_MODE:-}" || -n "${MCP_CONTROL_PLANE_URL:-}" || -n "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" || -n "${MCP_ENDPOINT_IDENTITY:-}" || -n "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" || -n "${MCP_REQUIRE_REPO_PROVENANCE:-}" ]]; then
  echo "managed authority variables leaked into mcp-local" >&2
  exit 42
fi

printf 'PORT=%s\nHOST=%s\nALLOWED_HOSTS=%s\nMCP_ROOTS_FILE=%s\nPLANLOOP_MCP_MODERN_RUNTIME_ENABLED=%s\nMCP_LOCAL_AUTH_TOKEN_FILE=%s\nMCP_LOCAL_AUTH_MODE=%s\nMCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN=%s\nMCP_CLOUDFLARE_ACCESS_AUDIENCE=%s\nMCP_PUBLIC_ORIGIN=%s\nMCP_LOCAL_PM_CLOUD_ORIGIN=%s\n' "$PORT" "$HOST" "$ALLOWED_HOSTS" "$MCP_ROOTS_FILE" "${PLANLOOP_MCP_MODERN_RUNTIME_ENABLED:-}" "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" "${MCP_LOCAL_AUTH_MODE:-}" "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN:-}" "${MCP_CLOUDFLARE_ACCESS_AUDIENCE:-}" "${MCP_PUBLIC_ORIGIN:-}" "${MCP_LOCAL_PM_CLOUD_ORIGIN:-}" > "$MCP_LOCAL_CAPTURE"
printf 'PLANLOOP_MCP_TRACE_PATH=%s\n' "${PLANLOOP_MCP_TRACE_PATH:-}" >> "$MCP_LOCAL_CAPTURE"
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
grep -Fxq "MCP_ROOTS_FILE=$COMPONENT_ROOT/.mcp-runtime/launch-repository-roots.conf" "$CAPTURE_FILE"
grep -Fxq 'PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true' "$CAPTURE_FILE"
grep -Fxq 'MCP_LOCAL_AUTH_TOKEN_FILE=' "$CAPTURE_FILE"

TRACE_PATH="$COMPONENT_ROOT/.mcp-runtime/mcp-trace.jsonl"
mkdir -p "$COMPONENT_ROOT/.mcp-runtime"
PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  PLANLOOP_MCP_TRACE_PATH="$TRACE_PATH" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null
grep -Fxq "PLANLOOP_MCP_TRACE_PATH=$TRACE_PATH" "$CAPTURE_FILE"

if PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  PLANLOOP_MCP_TRACE_PATH="$TEMP_ROOT/arbitrary-trace.jsonl" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null 2>&1; then
  echo "mcp-local must reject a trace path outside its versioned runtime state." >&2
  exit 1
fi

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
if grep -Fxq 'MCP_LOCAL_PM_CLOUD_ORIGIN=https://planloop-cloud.up.railway.app' "$CAPTURE_FILE"; then
  echo "PM Cloud origin must not be passed outside Cloudflare Access mode." >&2
  exit 1
fi

PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  MCP_LOCAL_AUTH_MODE=cloudflare_access \
  PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE="$COMPONENT_ROOT/config/access-identity-binding.json" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null
grep -Fxq 'MCP_LOCAL_AUTH_MODE=cloudflare_access' "$CAPTURE_FILE"
grep -Fxq "MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN=$EXPECTED_TEAM_DOMAIN" "$CAPTURE_FILE"
grep -Fxq "MCP_CLOUDFLARE_ACCESS_AUDIENCE=$EXPECTED_AUDIENCE" "$CAPTURE_FILE"
grep -Fxq "MCP_PUBLIC_ORIGIN=$EXPECTED_PUBLIC_ORIGIN" "$CAPTURE_FILE"
grep -Fxq 'MCP_LOCAL_PM_CLOUD_ORIGIN=https://planloop-cloud.up.railway.app' "$CAPTURE_FILE"

# An inherited Cloudflare value cannot override or silently drift from the
# single binding source.
if PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  MCP_LOCAL_AUTH_MODE=cloudflare_access \
  MCP_CLOUDFLARE_ACCESS_AUDIENCE=stale-audience \
  PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE="$COMPONENT_ROOT/config/access-identity-binding.json" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null 2>&1; then
  echo "stale inherited Cloudflare audience must fail closed." >&2
  exit 1
fi

# A damaged binding is rejected before the child launcher is invoked.
INVALID_BINDING="$TEMP_ROOT/invalid-binding.json"
sed "s/\"canonicalAudienceLength\": $EXPECTED_AUDIENCE_LENGTH/\"canonicalAudienceLength\": 63/" \
  "$COMPONENT_ROOT/config/access-identity-binding.json" > "$INVALID_BINDING"
if PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  MCP_LOCAL_AUTH_MODE=cloudflare_access \
  PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE="$INVALID_BINDING" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null 2>&1; then
  echo "invalid access identity binding must fail closed." >&2
  exit 1
fi

# A 65-character audience with a self-consistent length and digest is still
# rejected because Cloudflare's audience contract is capped at 64 characters.
OVERSIZED_BINDING="$TEMP_ROOT/oversized-binding.json"
node --input-type=module - "$COMPONENT_ROOT/config/access-identity-binding.json" "$OVERSIZED_BINDING" <<'NODE'
import fs from "node:fs";
import crypto from "node:crypto";
const source = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
source.canonicalAudience = "a".repeat(65);
source.canonicalAudienceLength = source.canonicalAudience.length;
source.canonicalAudienceDigest = crypto.createHash("sha256").update(source.canonicalAudience).digest("hex");
fs.writeFileSync(process.argv[3], `${JSON.stringify(source)}\n`);
NODE
if PATH="$BIN_DIR:/usr/bin:/bin" \
  MCP_ROOTS_FILE="$CONFIG_FILE" \
  MCP_LOCAL_CAPTURE="$CAPTURE_FILE" \
  MCP_LOCAL_AUTH_MODE=cloudflare_access \
  PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE="$OVERSIZED_BINDING" \
  PLANLOOP_MCP_LOCAL_START_TUNNEL=false \
  bash "$COMPONENT_ROOT/scripts/start-mcp-local.sh" >/dev/null 2>&1; then
  echo "a self-consistent 65-character audience must fail closed." >&2
  exit 1
fi

for duplicated_setting in \
  'LOCAL_CLOUDFLARE_ACCESS_TEAM_DOMAIN=' \
  'LOCAL_CLOUDFLARE_ACCESS_AUDIENCE=' \
  'LOCAL_PUBLIC_ORIGIN='; do
  if grep -Fq "$duplicated_setting" "$SOURCE_ROOT/scripts/mcp-root-manager-menu.sh"; then
    echo "mcp-root-manager-menu.sh must not own a second hardcoded access identity setting: $duplicated_setting" >&2
    exit 1
  fi
done

READBACK="$TEMP_ROOT/binding-readback.txt"
PATH="$BIN_DIR:/usr/bin:/bin" \
  PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE="$COMPONENT_ROOT/config/access-identity-binding.json" \
  bash -c 'source "$1/scripts/runtime-common.sh"; access_identity_binding_readback' bash "$COMPONENT_ROOT" > "$READBACK"
grep -Fxq "canonicalAudienceLength=$EXPECTED_AUDIENCE_LENGTH" "$READBACK"
grep -Fxq "canonicalAudienceDigest=$EXPECTED_AUDIENCE_DIGEST" "$READBACK"
if grep -Fq "$EXPECTED_AUDIENCE" "$READBACK"; then
  echo "binding readback must not expose the full audience." >&2
  exit 1
fi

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
