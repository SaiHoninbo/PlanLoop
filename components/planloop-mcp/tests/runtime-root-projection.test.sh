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
if (projection.config_alias_count !== 13 || projection.activated_root_count !== 11) throw new Error("projection count mismatch");
const activated = projection.activated.map(item => item.alias);
const expected = ["codexusagestatus", "crm", "idin", "idin_admin", "idin_pm", "iosandroid_app", "mac", "old-idin-pm_adminboss", "planloop", "pos", "testreport"];
if (JSON.stringify(activated) !== JSON.stringify(expected)) throw new Error(`activated aliases mismatch: ${activated}`);
const excluded = new Map(projection.excluded.map(item => [item.alias, item.reason]));
if (excluded.get("codex") !== "UNSAFE_ROOT") throw new Error("codex must remain config-only and unsafe");
if (excluded.get("codex_2") !== "CONFIG_ONLY") throw new Error("codex_2 must remain config-only");
console.log("runtime root projection test passed.");
NODE
