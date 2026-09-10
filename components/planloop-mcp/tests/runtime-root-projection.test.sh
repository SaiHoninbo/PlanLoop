#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_PATH="$ROOT_DIR/mcp-roots.conf"
SIDECAR_PATH="$ROOT_DIR/mcp-project-targets.json"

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
console.log("runtime root projection test passed.");
NODE
