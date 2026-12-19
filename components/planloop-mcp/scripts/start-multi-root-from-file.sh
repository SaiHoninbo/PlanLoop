#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT_DIR/scripts/runtime-common.sh"
CONFIG_PATH="${1:-${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}}"
PORT="${PORT:-$LEGACY_LOCAL_PORT}"
CANONICAL_REPO_ROOT="${PLANLOOP_CANONICAL_ROOT:-$(cd "$ROOT_DIR/../.." && pwd -P)}"

reject_managed_configuration_on_legacy_port "$PORT"

usage() {
  cat <<EOF
Usage:
  $(basename "$0")
  $(basename "$0") /absolute/path/to/mcp-roots.conf

Default config file:
  $ROOT_DIR/mcp-roots.conf
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ "$PORT" != "$MANAGED_RUNTIME_PORT" || -z "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" ]] && [[ ! -f "$CONFIG_PATH" ]]; then
  echo "Missing config file: $CONFIG_PATH" >&2
  echo "Edit $ROOT_DIR/mcp-roots.conf or pass a config file path." >&2
  exit 1
fi

declare -a ROOT_MAPPINGS=()

load_managed_mappings() {
  local mapping_file="${MCP_DEVICE_REPO_MAPPINGS_FILE:-}"
  local node_bin
  if [[ -z "$mapping_file" || ! -f "$mapping_file" ]]; then
    echo "Missing managed device repository mapping file: $mapping_file" >&2
    return 1
  fi
  if ! node_bin="$(find_node_bin)"; then
    echo "Node.js is required to validate managed device repository mappings." >&2
    return 1
  fi
  local managed_output
  managed_output="$(mktemp)"
  if ! "$node_bin" - "$mapping_file" >"$managed_output" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const file = process.argv[2];
let document;
try {
  document = JSON.parse(fs.readFileSync(file, "utf8"));
} catch {
  process.exit(2);
}
if (document?.schemaVersion !== 1 || !Array.isArray(document.mappings) || document.mappings.length === 0) {
  process.exit(3);
}
if (Object.keys(document).some(key => key !== "schemaVersion" && key !== "mappings")) process.exit(3);
const aliases = new Set();
const logicalIdentities = new Set();
for (const mapping of document.mappings) {
  const allowedKeys = new Set(["deviceId", "workspaceId", "logicalRepoId", "alias", "absolutePath", "status", "updatedAt", "canonicalRepoPathHash", "locationRevision", "registryRevision", "filesystemDeviceId", "filesystemInode"]);
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || Object.keys(mapping).some(key => !allowedKeys.has(key)) ||
      typeof mapping.deviceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(mapping.deviceId) ||
      typeof mapping.workspaceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(mapping.workspaceId) ||
      typeof mapping.logicalRepoId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(mapping.logicalRepoId) ||
      typeof mapping.alias !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(mapping.alias) || aliases.has(mapping.alias) ||
      typeof mapping.absolutePath !== "string" || !path.isAbsolute(mapping.absolutePath) || /[\u0000-\u001f\u007f]/u.test(mapping.absolutePath) ||
      !["ACTIVE", "INACTIVE", "PATH_MISSING", "PERMISSION_DENIED", "INVALID", "UNKNOWN"].includes(mapping.status) ||
      typeof mapping.updatedAt !== "string" || !Number.isFinite(Date.parse(mapping.updatedAt)) ||
      !/^[a-f0-9]{64}$/i.test(mapping.canonicalRepoPathHash) ||
      !Number.isInteger(mapping.locationRevision) || mapping.locationRevision < 1 ||
      !Number.isInteger(mapping.registryRevision) || mapping.registryRevision < 1 ||
      typeof mapping.filesystemDeviceId !== "string" || !/^[1-9][0-9]*$/.test(mapping.filesystemDeviceId) ||
      typeof mapping.filesystemInode !== "string" || !/^[1-9][0-9]*$/.test(mapping.filesystemInode)) {
    process.exit(4);
  }
  const logicalIdentity = `${mapping.deviceId}\0${mapping.workspaceId}\0${mapping.logicalRepoId}`;
  if (logicalIdentities.has(logicalIdentity)) process.exit(4);
  logicalIdentities.add(logicalIdentity);
  aliases.add(mapping.alias);
  if (mapping.status !== "ACTIVE") continue;
  let canonicalPath;
  let stats;
  try {
    canonicalPath = fs.realpathSync(mapping.absolutePath);
    stats = fs.statSync(canonicalPath, { bigint: true });
  } catch {
    continue;
  }
  const digest = crypto.createHash("sha256").update(canonicalPath).digest("hex");
  if (digest !== String(mapping.canonicalRepoPathHash).toLowerCase() ||
      stats.dev.toString() !== mapping.filesystemDeviceId ||
      stats.ino.toString() !== mapping.filesystemInode) continue;
  process.stdout.write(`${mapping.alias}=${canonicalPath}\n`);
}
NODE
  then
    rm -f "$managed_output"
    echo "Managed device repository mappings failed provenance validation." >&2
    return 1
  fi
  while IFS= read -r line; do
    [[ -z "$line" ]] || ROOT_MAPPINGS+=("$line")
  done < "$managed_output"
  rm -f "$managed_output"
  [[ "${#ROOT_MAPPINGS[@]}" -gt 0 ]]
}

load_config_mappings() {
  local sidecar_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local node_bin
  if ! node_bin="$(find_node_bin)"; then
    echo "Node.js is required to validate configured root identities." >&2
    return 1
  fi
  local projection_output
  projection_output="$(mktemp)"
  if ! "$node_bin" "$ROOT_DIR/scripts/runtime-root-projection.mjs" \
    --config "$CONFIG_PATH" \
    --sidecar "$sidecar_path" \
    --format lines > "$projection_output"; then
    rm -f "$projection_output"
    echo "Unable to derive safe runtime roots from the configured bindings and project-target sidecar." >&2
    return 1
  fi
  while IFS= read -r line; do
    [[ -z "$line" ]] || ROOT_MAPPINGS+=("$line")
  done < "$projection_output"
  rm -f "$projection_output"
}

if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]]; then
  if [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" != "true" ]]; then
    echo "Managed port $MANAGED_RUNTIME_PORT requires MCP_ACCESS_EXCHANGE_MODE=true; unbound multi-root startup is forbidden." >&2
    exit 1
  fi
  if [[ -z "${MCP_CONTROL_PLANE_URL:-}" || -z "${MCP_ENDPOINT_IDENTITY:-}" || -z "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" ]]; then
    echo "Managed port $MANAGED_RUNTIME_PORT requires MCP_CONTROL_PLANE_URL, MCP_ENDPOINT_IDENTITY, and MCP_DEVICE_REPO_MAPPINGS_FILE." >&2
    echo "The public runtime must bind one explicitly selected device-declared repository per request." >&2
    exit 1
  fi
  if [[ "${MCP_REQUIRE_REPO_PROVENANCE:-false}" != "true" ]]; then
    echo "Managed port $MANAGED_RUNTIME_PORT requires canonicalRepoPathHash/locationRevision provenance in managed mappings." >&2
    exit 1
  fi
  load_managed_mappings || exit 1
else
  load_config_mappings
fi

if [[ "${#ROOT_MAPPINGS[@]}" -eq 0 ]]; then
  echo "No repo mappings found in: $CONFIG_PATH" >&2
  echo "Expected lines like alias=/absolute/path." >&2
  exit 1
fi

if [[ "$PORT" == "$MANAGED_RUNTIME_PORT" ]]; then
  canonical_planloop_mapping="planloop=$CANONICAL_REPO_ROOT"
  canonical_planloop_matches=0
  for mapping in "${ROOT_MAPPINGS[@]}"; do
    if [[ "$mapping" == "$canonical_planloop_mapping" ]]; then
      canonical_planloop_matches=$((canonical_planloop_matches + 1))
    fi
  done
  if [[ "$canonical_planloop_matches" -ne 1 ]]; then
    echo "Managed port $MANAGED_RUNTIME_PORT requires exactly one validated canonical PlanLoop bootstrap mapping: $canonical_planloop_mapping" >&2
    echo "Other repositories remain request-scoped through the managed mapping file and are not mounted as global startup roots." >&2
    exit 1
  fi

  EXPECTED_ROOT_LABEL="PLANLOOP" \
  EXPECTED_ROOT_COUNT="1" \
  EXPECTED_ROOT_PATH="$CANONICAL_REPO_ROOT" \
  EXPECTED_SERVER_BINARY="$ROOT_DIR/dist/index.js" \
    "$ROOT_DIR/scripts/start-multi-root.sh" "$canonical_planloop_mapping"
  exit 0
fi

"$ROOT_DIR/scripts/start-multi-root.sh" "${ROOT_MAPPINGS[@]}"
