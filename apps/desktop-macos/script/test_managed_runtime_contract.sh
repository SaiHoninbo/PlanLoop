#!/usr/bin/env bash
set -euo pipefail

APP_PATH="${1:-apps/desktop-macos/dist/PlanLoop Desktop.app}"
RUNTIME_DIR="$APP_PATH/Contents/Resources/Runtime"
NODE_BIN="$RUNTIME_DIR/node"
MCP_ENTRY="$RUNTIME_DIR/planloop-mcp/dist/index.js"
PORT="${PLANLOOP_MANAGED_SMOKE_PORT:-18897}"

[[ -x "$NODE_BIN" ]] || { echo "managed runtime contract: bundled node missing" >&2; exit 1; }
[[ -f "$MCP_ENTRY" ]] || { echo "managed runtime contract: bundled MCP entry missing" >&2; exit 1; }

TEST_ROOT=$(mktemp -d /private/tmp/planloop-g1-managed-contract.XXXXXX)
MCP_PID=""
cleanup() {
  if [[ -n "$MCP_PID" ]] && kill -0 "$MCP_PID" 2>/dev/null; then
    kill "$MCP_PID" 2>/dev/null || true
    wait "$MCP_PID" 2>/dev/null || true
  fi
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

chmod 700 "$TEST_ROOT"
mkdir "$TEST_ROOT/repo"
MAPPINGS_FILE="$TEST_ROOT/device-repo-mappings.json"
APPROVALS_FILE="$TEST_ROOT/local-root-approvals.json"
NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)

node - "$TEST_ROOT" "$NOW" "$MAPPINGS_FILE" "$APPROVALS_FILE" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const [, , testRoot, now, mappingsFile, approvalsFile] = process.argv;
const mapping = {
  deviceId: "managed_smoke_device_v1",
  workspaceId: "managed_smoke_workspace_v1",
  logicalRepoId: "managed_smoke_repository_v1",
  alias: "planloop",
  absolutePath: fs.realpathSync(path.resolve(testRoot, "repo")),
  canonicalRepoPathHash: crypto
    .createHash("sha256")
    .update(fs.realpathSync(path.resolve(testRoot, "repo")))
    .digest("hex"),
  locationRevision: 1,
  registryRevision: 1,
  status: "ACTIVE",
  updatedAt: now,
  filesystemDeviceId: fs.statSync(fs.realpathSync(path.resolve(testRoot, "repo")), { bigint: true }).dev.toString(),
  filesystemInode: fs.statSync(fs.realpathSync(path.resolve(testRoot, "repo")), { bigint: true }).ino.toString(),
};
const fingerprintPayload = {
  deviceId: mapping.deviceId,
  workspaceId: mapping.workspaceId,
  logicalRepoId: mapping.logicalRepoId,
  alias: mapping.alias,
  absolutePath: path.resolve(mapping.absolutePath),
  mappingUpdatedAt: new Date(mapping.updatedAt).toISOString(),
  canonicalRepoPathHash: mapping.canonicalRepoPathHash,
  locationRevision: mapping.locationRevision,
  registryRevision: mapping.registryRevision,
  filesystemDeviceId: mapping.filesystemDeviceId,
  filesystemInode: mapping.filesystemInode,
};
const mappingFingerprint = crypto
  .createHash("sha256")
  .update(JSON.stringify(fingerprintPayload))
  .digest("hex");
const approval = {
  deviceId: mapping.deviceId,
  workspaceId: mapping.workspaceId,
  logicalRepoId: mapping.logicalRepoId,
  alias: mapping.alias,
  mappingFingerprint,
  mappingUpdatedAt: new Date(mapping.updatedAt).toISOString(),
  approvedAt: new Date(mapping.updatedAt).toISOString(),
  approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
  approvalStatus: "APPROVED",
};

fs.writeFileSync(mappingsFile, JSON.stringify({ schemaVersion: 1, mappings: [mapping] }));
fs.writeFileSync(approvalsFile, JSON.stringify({ schemaVersion: 1, approvals: [approval] }));
fs.chmodSync(mappingsFile, 0o600);
fs.chmodSync(approvalsFile, 0o600);
NODE

runtime_env=(
  MCP_REQUIRE_REPO_PROVENANCE=true
  MCP_CONTROL_PLANE_TIMEOUT_MS=100
)
if [[ "$PORT" == "8888" ]]; then
  runtime_env+=(
    MCP_PLUGIN_AUTH_MODE=human_bearer
    MCP_PUBLIC_ORIGIN=https://mcp.foodiebro.tech
    MCP_PLUGIN_OAUTH_ISSUER=https://accounts.example.com
    MCP_PLUGIN_OAUTH_SCOPES="openid profile"
  )
fi

runtime_args=(
  --host 127.0.0.1
  --port "$PORT"
  --allowed-host mcp.foodiebro.tech
  --controlled
)
if [[ "$PORT" == "8888" ]]; then
  runtime_args+=(--root-map "planloop=$TEST_ROOT/repo")
fi
runtime_args+=(
  --endpoint-identity managed_smoke_endpoint_v1
  --control-plane-url https://planloop-cloud-beta.foodiebro.tech
  --device-repo-mappings-file "$MAPPINGS_FILE"
  --local-root-approvals-file "$APPROVALS_FILE"
)

env "${runtime_env[@]}" "$NODE_BIN" "$MCP_ENTRY" "${runtime_args[@]}" \
  >"$TEST_ROOT/runtime.log" 2>&1 &
MCP_PID=$!

health_file="$TEST_ROOT/health.json"
status_file="$TEST_ROOT/status.json"
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >"$health_file" 2>/dev/null; then
    break
  fi
  if ! kill -0 "$MCP_PID" 2>/dev/null; then
    echo "managed runtime contract: process exited before readiness" >&2
    sed -n '1,80p' "$TEST_ROOT/runtime.log" >&2
    exit 1
  fi
  sleep 0.25
done

curl -fsS "http://127.0.0.1:$PORT/health" >"$health_file"
curl -fsS "http://127.0.0.1:$PORT/status" >"$status_file"

jq -e '
  .status == "ok" and
  .mode == "controlled_readonly" and
  .root_label == "PLANLOOP"
' "$health_file" >/dev/null
jq -e '
  .status == "ok" and
  .mode == "controlled_readonly" and
  .active_profile.root_label == "PLANLOOP" and
  .active_profile.root_count == 1 and
  .transport.port == ('"$PORT"' | tonumber)
' "$status_file" >/dev/null

if [[ "$PORT" == "8888" ]]; then
  metadata_file="$TEST_ROOT/protected-resource-metadata.json"
  curl -fsS "http://127.0.0.1:$PORT/.well-known/oauth-protected-resource/mcp" >"$metadata_file"
  jq -e '
    .resource == "https://mcp.foodiebro.tech/mcp" and
    .authorization_servers == ["https://accounts.example.com"] and
    .scopes_supported == ["openid", "profile"] and
    .bearer_methods_supported == ["header"]
  ' "$metadata_file" >/dev/null

  mcp_response_file="$TEST_ROOT/mcp-unauthenticated.json"
  mcp_status="$(curl -sS -o "$mcp_response_file" -w '%{http_code}' \
    -X POST "http://127.0.0.1:$PORT/mcp" \
    -H 'Content-Type: application/json' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}')"
  [[ "$mcp_status" == "401" ]]
  jq -e '.error == "PLUGIN_HUMAN_BEARER_REQUIRED"' "$mcp_response_file" >/dev/null
fi

kill -0 "$MCP_PID" 2>/dev/null
echo "managed runtime contract: PASS"
