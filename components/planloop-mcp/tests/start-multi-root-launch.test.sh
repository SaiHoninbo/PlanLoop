#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEMP_ROOT"' EXIT

REPO_ROOT="$TEMP_ROOT/repo"
COMPONENT_ROOT="$REPO_ROOT/components/planloop-mcp"
DURABLE_SOURCE="$REPO_ROOT/packages/shared-contracts"
BIN_DIR="$TEMP_ROOT/bin"
CAPTURE_FILE="$TEMP_ROOT/launchctl-submit.txt"
STATE_FILE="$TEMP_ROOT/launchctl-label.txt"
mkdir -p "$COMPONENT_ROOT/scripts" "$COMPONENT_ROOT/dist" "$COMPONENT_ROOT/src" "$COMPONENT_ROOT/node_modules/@planloop" "$DURABLE_SOURCE/dist" "$BIN_DIR"
cp "$SOURCE_ROOT/scripts/runtime-common.sh" "$COMPONENT_ROOT/scripts/runtime-common.sh"
cp "$SOURCE_ROOT/scripts/start-multi-root.sh" "$COMPONENT_ROOT/scripts/start-multi-root.sh"
cp "$SOURCE_ROOT/scripts/start-multi-root-from-file.sh" "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh"
touch "$COMPONENT_ROOT/dist/index.js"
printf 'export const fixture = true;\n' > "$COMPONENT_ROOT/src/index.ts"
printf '{"name":"fixture","scripts":{"build":"true"}}\n' > "$COMPONENT_ROOT/package.json"
printf '{"lockfileVersion":3}\n' > "$COMPONENT_ROOT/package-lock.json"
printf '{"compilerOptions":{}}\n' > "$COMPONENT_ROOT/tsconfig.json"
printf '%s\n' '{"name":"@planloop/shared-contracts","main":"./dist/index.js"}' > "$DURABLE_SOURCE/package.json"
mkdir -p "$DURABLE_SOURCE/node_modules/.bin"
printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$DURABLE_SOURCE/node_modules/.bin/tsc"
chmod +x "$DURABLE_SOURCE/node_modules/.bin/tsc"
printf '%s\n' 'export const durable = true;' > "$DURABLE_SOURCE/dist/index.js"
ln -s "$DURABLE_SOURCE" "$COMPONENT_ROOT/node_modules/@planloop/shared-contracts"
chmod +x "$COMPONENT_ROOT/scripts/"*.sh

for alias_name in planloop desktop_control idin_pm; do
  mkdir -p "$TEMP_ROOT/$alias_name"
done
PLANLOOP_ROOT="$(cd "$TEMP_ROOT/planloop" && pwd -P)"

path_digest() {
  printf '%s' "$(cd "$1" && pwd -P)" | shasum -a 256 | awk '{print $1}'
}

fs_device() {
  stat -f '%d' "$1"
}

fs_inode() {
  stat -f '%i' "$1"
}

MAPPINGS_FILE="$TEMP_ROOT/device-repo-mappings.json"
APPROVALS_FILE="$TEMP_ROOT/local-root-approvals.json"
cat > "$MAPPINGS_FILE" <<EOF
{"schemaVersion":1,"mappings":[
  {"deviceId":"device-1","workspaceId":"workspace-1","logicalRepoId":"repo-planloop","alias":"planloop","absolutePath":"$PLANLOOP_ROOT","status":"ACTIVE","updatedAt":"2026-08-09T00:00:00.000Z","canonicalRepoPathHash":"$(path_digest "$TEMP_ROOT/planloop")","locationRevision":3,"registryRevision":7,"filesystemDeviceId":"$(fs_device "$TEMP_ROOT/planloop")","filesystemInode":"$(fs_inode "$TEMP_ROOT/planloop")"},
  {"deviceId":"device-1","workspaceId":"workspace-1","logicalRepoId":"repo-desktop","alias":"desktop_control","absolutePath":"$(cd "$TEMP_ROOT/desktop_control" && pwd -P)","status":"ACTIVE","updatedAt":"2026-08-09T00:00:00.000Z","canonicalRepoPathHash":"$(path_digest "$TEMP_ROOT/desktop_control")","locationRevision":4,"registryRevision":7,"filesystemDeviceId":"$(fs_device "$TEMP_ROOT/desktop_control")","filesystemInode":"$(fs_inode "$TEMP_ROOT/desktop_control")"},
  {"deviceId":"device-1","workspaceId":"workspace-1","logicalRepoId":"repo-idin","alias":"idin_pm","absolutePath":"$(cd "$TEMP_ROOT/idin_pm" && pwd -P)","status":"ACTIVE","updatedAt":"2026-08-09T00:00:00.000Z","canonicalRepoPathHash":"$(path_digest "$TEMP_ROOT/idin_pm")","locationRevision":5,"registryRevision":7,"filesystemDeviceId":"$(fs_device "$TEMP_ROOT/idin_pm")","filesystemInode":"$(fs_inode "$TEMP_ROOT/idin_pm")"}
]}
EOF
printf '{"schemaVersion":1,"approvals":[]}\n' > "$APPROVALS_FILE"

cat > "$BIN_DIR/launchctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  remove)
    exit 0
    ;;
  submit)
    printf '%s\n' "$@" > "$CAPTURE_FILE"
    while [[ "$#" -gt 0 ]]; do
      if [[ "$1" == "-l" ]]; then
        printf '%s\n' "$2" > "$STATE_FILE"
        break
      fi
      shift
    done
    ;;
  list)
    if [[ -f "$STATE_FILE" ]]; then
      printf '123\t0\t%s\n' "$(cat "$STATE_FILE")"
    fi
    ;;
  print)
    printf '%s\n' "$EXPECTED_SERVER_BINARY_FOR_STUB"
    printf '%s\n' "planloop=$PLANLOOP_ROOT_FOR_STUB"
    printf '%s\n\t\t%s\n' '--port' '8888'
    ;;
esac
EOF

cat > "$BIN_DIR/lsof" <<'EOF'
#!/usr/bin/env bash
exit 1
EOF

BUILD_COUNT_FILE="$TEMP_ROOT/build-count"
printf '0\n' > "$BUILD_COUNT_FILE"
cat > "$BIN_DIR/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "--prefix" && "${3:-}" == "run" && "${4:-}" == "build" && "${2:-}" == */packages/shared-contracts ]]; then
  exit 0
fi
[[ "$*" == "run build" ]] || exit 1
count="$(cat "$MCP_TEST_BUILD_COUNT_FILE")"
printf '%s\n' "$((count + 1))" > "$MCP_TEST_BUILD_COUNT_FILE"
printf 'rebuilt fixture %s\n' "$((count + 1))" > "$MCP_TEST_COMPONENT_ROOT/dist/index.js"
EOF
chmod +x "$BIN_DIR/npm"

cat > "$BIN_DIR/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
last="${!#}"
if [[ "$last" == */status ]]; then
  printf '%s\n' '{"active_profile":{"root_label":"PLANLOOP","root_count":1}}'
fi
EOF

chmod +x "$BIN_DIR/launchctl" "$BIN_DIR/lsof" "$BIN_DIR/curl"

PATH="$BIN_DIR:$PATH" \
CAPTURE_FILE="$CAPTURE_FILE" \
STATE_FILE="$STATE_FILE" \
EXPECTED_SERVER_BINARY_FOR_STUB="$COMPONENT_ROOT/dist/index.js" \
PLANLOOP_ROOT_FOR_STUB="$PLANLOOP_ROOT" \
MCP_TEST_COMPONENT_ROOT="$COMPONENT_ROOT" \
MCP_TEST_BUILD_COUNT_FILE="$BUILD_COUNT_FILE" \
PLANLOOP_CANONICAL_ROOT="$PLANLOOP_ROOT" \
MCP_ACCESS_EXCHANGE_MODE=true \
MCP_REQUIRE_REPO_PROVENANCE=true \
MCP_CONTROL_PLANE_URL="https://cloud.example" \
MCP_ENDPOINT_IDENTITY="endpoint_identity_123456" \
MCP_DEVICE_REPO_MAPPINGS_FILE="$MAPPINGS_FILE" \
MCP_LOCAL_ROOT_APPROVALS_FILE="$APPROVALS_FILE" \
MCP_RG_BIN="$(command -v rg)" \
PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true \
PORT=8888 \
  "$COMPONENT_ROOT/scripts/start-multi-root-from-file.sh" >/dev/null

[[ "$(cat "$BUILD_COUNT_FILE")" == "1" ]]

grep -Fxq -- '--cloudflare-access-exchange' "$CAPTURE_FILE"
grep -Fxq -- '--control-plane-url' "$CAPTURE_FILE"
grep -Fxq -- 'https://cloud.example' "$CAPTURE_FILE"
grep -Fxq -- '--endpoint-identity' "$CAPTURE_FILE"
grep -Fxq -- 'endpoint_identity_123456' "$CAPTURE_FILE"
grep -Fxq -- '--device-repo-mappings-file' "$CAPTURE_FILE"
grep -Fxq -- "$MAPPINGS_FILE" "$CAPTURE_FILE"
grep -Fxq -- '--local-root-approvals-file' "$CAPTURE_FILE"
grep -Fxq -- "$APPROVALS_FILE" "$CAPTURE_FILE"
grep -Fxq -- "planloop=$PLANLOOP_ROOT" "$CAPTURE_FILE"
! grep -Fq -- 'MCP_LOCAL_PM_CLOUD_ORIGIN=' "$CAPTURE_FILE"

ROOT_MAP_COUNT="$(grep -Fxc -- '--root-map' "$CAPTURE_FILE")"
[[ "$ROOT_MAP_COUNT" == "1" ]]
! grep -Eqi 'cloudflared|tunnel-token|bearer|authorization|access-token' "$CAPTURE_FILE"
! grep -Fxq -- 'PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true' "$CAPTURE_FILE"
! grep -Fq -- "desktop_control=$(cd "$TEMP_ROOT/desktop_control" && pwd -P)" "$CAPTURE_FILE"
! grep -Fq -- "idin_pm=$(cd "$TEMP_ROOT/idin_pm" && pwd -P)" "$CAPTURE_FILE"

# The explicit public local launcher is the only lane allowed to propagate
# the modern MCP opt-in.  Exercise the shared launch helper directly with a
# disposable 8787 mapping and verify the flag reaches launchd there.
rm -f "$COMPONENT_ROOT/node_modules/@planloop/shared-contracts"
ln -s "$TEMP_ROOT/deleted-isolated-worktree/packages/shared-contracts" "$COMPONENT_ROOT/node_modules/@planloop/shared-contracts"
PATH="$BIN_DIR:$PATH" \
MCP_RG_BIN="$(command -v rg)" \
CAPTURE_FILE="$CAPTURE_FILE" \
STATE_FILE="$STATE_FILE" \
EXPECTED_SERVER_BINARY_FOR_STUB="$COMPONENT_ROOT/dist/index.js" \
PLANLOOP_ROOT_FOR_STUB="$PLANLOOP_ROOT" \
MCP_TEST_COMPONENT_ROOT="$COMPONENT_ROOT" \
MCP_TEST_BUILD_COUNT_FILE="$BUILD_COUNT_FILE" \
PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true \
MCP_LOCAL_PM_CLOUD_ORIGIN="https://cloud.example.test" \
  PORT=8787 \
  "$COMPONENT_ROOT/scripts/start-multi-root.sh" "planloop=$PLANLOOP_ROOT" >/dev/null
grep -Fxq -- 'PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true' "$CAPTURE_FILE"
grep -Fxq -- 'MCP_LOCAL_PM_CLOUD_ORIGIN=https://cloud.example.test' "$CAPTURE_FILE"
[[ "$(realpath "$COMPONENT_ROOT/node_modules/@planloop/shared-contracts")" == "$(realpath "$DURABLE_SOURCE")" ]]
[[ "$(cat "$BUILD_COUNT_FILE")" == "1" ]]

# Existing dist must not survive a source mutation without a rebuild.
printf 'export const fixture = false;\n' > "$COMPONENT_ROOT/src/index.ts"
PATH="$BIN_DIR:$PATH" \
MCP_RG_BIN="$(command -v rg)" \
CAPTURE_FILE="$CAPTURE_FILE" \
STATE_FILE="$STATE_FILE" \
EXPECTED_SERVER_BINARY_FOR_STUB="$COMPONENT_ROOT/dist/index.js" \
PLANLOOP_ROOT_FOR_STUB="$PLANLOOP_ROOT" \
MCP_TEST_COMPONENT_ROOT="$COMPONENT_ROOT" \
MCP_TEST_BUILD_COUNT_FILE="$BUILD_COUNT_FILE" \
PLANLOOP_CANONICAL_ROOT="$PLANLOOP_ROOT" \
PORT=8787 \
  "$COMPONENT_ROOT/scripts/start-multi-root.sh" "planloop=$PLANLOOP_ROOT" >/dev/null
[[ "$(cat "$BUILD_COUNT_FILE")" == "2" ]]

# Artifact tampering is also stale even when source inputs are unchanged.
printf 'tampered fixture\n' > "$COMPONENT_ROOT/dist/index.js"
PATH="$BIN_DIR:$PATH" \
MCP_RG_BIN="$(command -v rg)" \
CAPTURE_FILE="$CAPTURE_FILE" \
STATE_FILE="$STATE_FILE" \
EXPECTED_SERVER_BINARY_FOR_STUB="$COMPONENT_ROOT/dist/index.js" \
PLANLOOP_ROOT_FOR_STUB="$PLANLOOP_ROOT" \
MCP_TEST_COMPONENT_ROOT="$COMPONENT_ROOT" \
MCP_TEST_BUILD_COUNT_FILE="$BUILD_COUNT_FILE" \
PLANLOOP_CANONICAL_ROOT="$PLANLOOP_ROOT" \
PORT=8787 \
  "$COMPONENT_ROOT/scripts/start-multi-root.sh" "planloop=$PLANLOOP_ROOT" >/dev/null
[[ "$(cat "$BUILD_COUNT_FILE")" == "3" ]]

echo "start-multi-root controlled launch propagation test passed."
