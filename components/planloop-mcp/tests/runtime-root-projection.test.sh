#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEMP_ROOT"' EXIT
CONFIG_PATH="$TEMP_ROOT/mcp-roots.conf"
SIDECAR_PATH="$TEMP_ROOT/mcp-project-targets.json"
PLANLOOP_ROOT="$TEMP_ROOT/planloop"
CONFIG_ONLY_ROOT="$TEMP_ROOT/config-only"
mkdir -p "$PLANLOOP_ROOT" "$CONFIG_ONLY_ROOT"
git init -q "$PLANLOOP_ROOT"
printf 'planloop=%s\ncodex=/private/tmp\ncodex_2=%s\n' "$PLANLOOP_ROOT" "$CONFIG_ONLY_ROOT" >"$CONFIG_PATH"
node - "$PLANLOOP_ROOT" "$SIDECAR_PATH" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = fs.realpathSync.native(process.argv[2]);
const stat = fs.statSync(root, { bigint: true });
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const target = {
  project_identity: `path:${digest(root)}`,
  display_name: "planloop",
  selected_parent: path.dirname(root),
  alias: "planloop",
  kind: "repository",
  status: "ACTIVE",
  canonical_path: root,
  canonical_path_digest: digest(root),
  scan_depth: 1,
  scan_status: "SCANNED",
  classification_basis: "git_top_level",
  identity: { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() },
  reason: "GIT_TOP_LEVEL",
  discovered_at: new Date().toISOString(),
};
fs.writeFileSync(process.argv[3], `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
NODE

OUTPUT="$(node "$ROOT_DIR/scripts/runtime-root-projection.mjs" \
  --config "$CONFIG_PATH" \
  --sidecar "$SIDECAR_PATH" \
  --format json)"

OUTPUT_JSON="$OUTPUT" node - <<'NODE'
const projection = JSON.parse(process.env.OUTPUT_JSON ?? "{}");
if (projection.schema_version !== 1 || projection.sidecar_state !== "VALID") throw new Error("projection sidecar state mismatch");
if (!Number.isInteger(projection.config_alias_count) || projection.config_alias_count < 1) throw new Error("projection config count mismatch");
if (projection.activated_root_count !== projection.activated.length || projection.activated_root_count + projection.excluded.length !== projection.config_alias_count) throw new Error("projection count mismatch");
const activated = projection.activated.map(item => item.alias);
if (!activated.includes("planloop") || new Set(activated).size !== activated.length) throw new Error(`PlanLoop activation mismatch: ${activated}`);
if (projection.activated.some(item => item.reason !== "ACTIVE_SAFE_TARGET" || typeof item.path !== "string" || !item.path.startsWith("/"))) throw new Error("unsafe activated target");
const excluded = new Map(projection.excluded.map(item => [item.alias, item.reason]));
if (excluded.get("codex") !== "UNSAFE_ROOT") throw new Error("codex must remain config-only and unsafe");
if (excluded.get("codex_2") !== "CONFIG_ONLY") throw new Error("codex_2 must remain config-only");
NODE

DIRECTORY_ROOT="$TEMP_ROOT/engineering-evidence"
mkdir -p "$DIRECTORY_ROOT"
printf 'engineering=%s\n' "$DIRECTORY_ROOT" >"$TEMP_ROOT/directory-roots.conf"
node - "$DIRECTORY_ROOT" "$TEMP_ROOT/directory-targets.json" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = fs.realpathSync.native(process.argv[2]);
const stat = fs.statSync(root, { bigint: true });
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const target = {
  project_identity: `path:${digest(root)}`,
  display_name: path.basename(root),
  selected_parent: path.dirname(root),
  alias: "engineering",
  kind: "directory",
  status: "ACTIVE",
  canonical_path: root,
  canonical_path_digest: digest(root),
  scan_depth: 1,
  scan_status: "SCANNED",
  classification_basis: "explicit_local_root",
  identity: { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() },
  reason: "EXPLICIT_DIRECTORY_ROOT",
  discovered_at: new Date().toISOString(),
};
fs.writeFileSync(process.argv[3], `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
NODE
DIRECTORY_OUTPUT="$(node "$ROOT_DIR/scripts/runtime-root-projection.mjs" \
  --config "$TEMP_ROOT/directory-roots.conf" \
  --sidecar "$TEMP_ROOT/directory-targets.json" \
  --format json)"
DIRECTORY_OUTPUT_JSON="$DIRECTORY_OUTPUT" node - <<'NODE'
const projection = JSON.parse(process.env.DIRECTORY_OUTPUT_JSON ?? "{}");
if (projection.sidecar_state !== "VALID" || projection.activated_root_count !== 1) throw new Error("directory root did not project");
if (projection.activated[0]?.kind !== "directory" || projection.activated[0]?.alias !== "engineering") throw new Error("directory root kind/alias mismatch");
NODE

echo "runtime root projection test passed."
