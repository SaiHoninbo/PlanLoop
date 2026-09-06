#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_SNAPSHOT="/private/tmp/planloop-mcp-snapshot-061ce"
NODE_ARCHIVE="/private/tmp/planloop-desktop-v1-toolchain-772276d/node-v26.5.0.tar.gz"
TMP_ROOT="$(mktemp -d /private/tmp/planloop-shared-contracts-regression.XXXXXX)"

cleanup() {
  cleanup_mcp_snapshot >/dev/null 2>&1 || true
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

fail() {
  echo "Shared Contracts regression failed: $*" >&2
  exit 1
}

assert_eq() {
  local expected="$1" actual="$2" message="$3"
  [[ "$expected" == "$actual" ]] || fail "$message (expected $expected, got $actual)"
}

assert_ne() {
  local left="$1" right="$2" message="$3"
  [[ "$left" != "$right" ]] || fail "$message (both were $left)"
}

copy_snapshot() {
  local destination="$1"
  mkdir -p "$destination"
  rsync -a --exclude 'node_modules' --exclude 'dist' "$BASE_SNAPSHOT/" "$destination/"
}

export PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true
export PLANLOOP_NODE_RUNTIME_ARCHIVE="$NODE_ARCHIVE"
export PLANLOOP_CLOUDFLARED_BIN="/private/tmp/planloop-desktop-v1-toolchain-772276d/cloudflared/cloudflared"
export PLANLOOP_RIPGREP_BIN="/private/tmp/planloop-desktop-v1-toolchain-772276d/ripgrep-official/ripgrep-15.1.0-aarch64-apple-darwin/rg"
source "$ROOT_DIR/script/build_and_run.sh"
prepare_node_runtime_input

[[ -d "$BASE_SNAPSHOT/packages/shared-contracts" ]] || fail "accepted source fixture is missing Shared Contracts"

base_digest="$(snapshot_content_digest "$BASE_SNAPSHOT")"

source_fixture="$TMP_ROOT/source-mutation"
copy_snapshot "$source_fixture"
printf '\n// source-only digest regression fixture\n' >> "$source_fixture/packages/shared-contracts/src/index.ts"
source_digest="$(snapshot_content_digest "$source_fixture")"
assert_ne "$base_digest" "$source_digest" "Shared Contracts source mutation must change the digest"

generated_fixture="$TMP_ROOT/generated-output"
copy_snapshot "$generated_fixture"
mkdir -p \
  "$generated_fixture/components/planloop-mcp/dist" \
  "$generated_fixture/packages/planloop-review-skills/dist" \
  "$generated_fixture/packages/shared-contracts/dist" \
  "$generated_fixture/components/planloop-mcp/node_modules" \
  "$generated_fixture/packages/planloop-review-skills/node_modules" \
  "$generated_fixture/packages/shared-contracts/node_modules"
printf 'stale MCP generated output\n' > "$generated_fixture/components/planloop-mcp/dist/stale.js"
printf 'stale Review Skills generated output\n' > "$generated_fixture/packages/planloop-review-skills/dist/stale.js"
printf 'stale generated output\n' > "$generated_fixture/packages/shared-contracts/dist/stale.js"
printf 'ignored MCP dependency output\n' > "$generated_fixture/components/planloop-mcp/node_modules/marker.js"
printf 'ignored Review Skills dependency output\n' > "$generated_fixture/packages/planloop-review-skills/node_modules/marker.js"
printf 'ignored Shared Contracts dependency output\n' > "$generated_fixture/packages/shared-contracts/node_modules/marker.js"
mkdir -p "$generated_fixture/components/planloop-mcp/.mcp-runtime" "$generated_fixture/components/planloop-mcp/.codebase-memory" "$generated_fixture/components/planloop-mcp/cloudflared"
printf 'ignored runtime evidence\n' > "$generated_fixture/components/planloop-mcp/.mcp-runtime/marker.txt"
printf 'ignored memory\n' > "$generated_fixture/components/planloop-mcp/.codebase-memory/marker.txt"
printf 'local root state\n' > "$generated_fixture/components/planloop-mcp/mcp-roots.conf"
printf 'local tunnel secret\n' > "$generated_fixture/components/planloop-mcp/cloudflared/tunnel-token.txt"
printf 'generated log\n' > "$generated_fixture/components/planloop-mcp/generated.log"
generated_digest="$(snapshot_content_digest "$generated_fixture")"
assert_eq "$base_digest" "$generated_digest" "ignored generated/runtime/secret files must not affect the digest"

missing_fixture="$TMP_ROOT/missing-shared"
copy_snapshot "$missing_fixture"
rm -rf "$missing_fixture/packages/shared-contracts"
if snapshot_content_digest "$missing_fixture" >/dev/null 2>&1; then
  fail "missing Shared Contracts subtree must fail closed"
fi

MCP_SOURCE_SNAPSHOT_ACTIVE=true
MCP_SOURCE_OVERRIDE_ACTIVE=false
MCP_BUILD_DIR=""
MCP_SOURCE_REPO="$TMP_ROOT/materialized"
SHARED_CONTRACTS_INPUT_DIR="$MCP_SOURCE_REPO/packages/shared-contracts"
copy_snapshot "$MCP_SOURCE_REPO"
[[ ! -e "$SHARED_CONTRACTS_INPUT_DIR/dist" ]] || fail "clean snapshot unexpectedly contains Shared Contracts dist"

before_build_digest="$(snapshot_content_digest "$MCP_SOURCE_REPO")"
mkdir -p "$SHARED_CONTRACTS_INPUT_DIR/dist"
printf 'inherited stale artifact\n' > "$SHARED_CONTRACTS_INPUT_DIR/dist/index.js"
printf 'inherited stale marker\n' > "$SHARED_CONTRACTS_INPUT_DIR/dist/stale-marker.js"
prepare_shared_contracts_runtime
after_build_digest="$(snapshot_content_digest "$MCP_SOURCE_REPO")"
assert_eq "$before_build_digest" "$after_build_digest" "generated build must not change the source digest"
[[ -f "$SHARED_CONTRACTS_INPUT_DIR/dist/index.js" ]] || fail "clean snapshot did not materialize Shared Contracts dist"
if grep -R -q 'inherited stale' "$SHARED_CONTRACTS_INPUT_DIR/dist"; then
  fail "stale inherited dist content controlled the final Shared Contracts build"
fi

MCP_BUILD_SOURCE_DIR="$MCP_SOURCE_REPO/components/planloop-mcp"
(cd "$MCP_BUILD_SOURCE_DIR" && run_npm ci --ignore-scripts --offline)
dependency_entry="$MCP_BUILD_SOURCE_DIR/node_modules/@planloop/shared-contracts/dist/index.js"
[[ -f "$dependency_entry" ]] || fail "MCP file dependency did not resolve freshly materialized Shared Contracts"
assert_eq "$(sha256_file "$SHARED_CONTRACTS_INPUT_DIR/dist/index.js")" "$(sha256_file "$dependency_entry")" "MCP file dependency does not match freshly materialized Shared Contracts"
(cd "$MCP_BUILD_SOURCE_DIR" && "$NODE_RUNTIME_BIN" --input-type=module -e 'import("@planloop/shared-contracts").then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); })')

echo "Shared Contracts source-only closure and materialization regressions passed."
