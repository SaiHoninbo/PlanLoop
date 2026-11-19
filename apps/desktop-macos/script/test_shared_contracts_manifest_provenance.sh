#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d /private/tmp/planloop-shared-contracts-manifest.XXXXXX)"

cleanup() {
  rm -rf "$TEMP_ROOT"
}
trap cleanup EXIT

fail() {
  echo "Shared Contracts manifest provenance regression failed: $*" >&2
  exit 1
}

assert_eq() {
  local expected="$1" actual="$2" message="$3"
  [[ "$expected" == "$actual" ]] || fail "$message (expected $expected, got $actual)"
}

export PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true
source "$ROOT_DIR/script/build_and_run.sh"

MCP_BUILD_SOURCE_DIR="$TEMP_ROOT/mcp"
APP_RESOURCES="$TEMP_ROOT/resources"
mkdir -p "$MCP_BUILD_SOURCE_DIR/dist" "$APP_RESOURCES"
printf '%s\n' 'emitted MCP artifact' > "$MCP_BUILD_SOURCE_DIR/dist/index.js"
printf '%s\n' '{"name":"shared-contracts-fixture"}' > "$MCP_BUILD_SOURCE_DIR/package-lock.json"

MCP_SOURCE_SNAPSHOT_DIGEST=""
MCP_SOURCE_HEAD_CONTEXT="1111111111111111111111111111111111111111"
MCP_SOURCE_COMMIT="2222222222222222222222222222222222222222"
MCP_SOURCE_TREE="3333333333333333333333333333333333333333"
MCP_REVIEW_SOURCE_COMMIT="4444444444444444444444444444444444444444"
MCP_REVIEW_SOURCE_TREE="5555555555555555555555555555555555555555"
MCP_SHARED_SOURCE_COMMIT="6666666666666666666666666666666666666666"
MCP_SHARED_SOURCE_TREE="7777777777777777777777777777777777777777"
MCP_SHARED_PACKAGE_LOCK_SHA256="$(sha256_file "$MCP_BUILD_SOURCE_DIR/package-lock.json")"
COMPANION_BUILD_SOURCE_DIR="$TEMP_ROOT/companion"
COMPANION_ENTRYPOINT="dist/src/companionProcess.js"
COMPANION_SOURCE_COMMIT="8888888888888888888888888888888888888888"
COMPANION_SOURCE_TREE="9999999999999999999999999999999999999999"
COMPANION_SOURCE_SNAPSHOT_DIGEST=""
COMPANION_PACKAGE_LOCK_SHA256="$(sha256_file "$MCP_BUILD_SOURCE_DIR/package-lock.json")"
mkdir -p "$COMPANION_BUILD_SOURCE_DIR/dist/src"
printf '%s\n' '{"name":"companion-fixture"}' > "$COMPANION_BUILD_SOURCE_DIR/package-lock.json"
printf '%s\n' 'emitted Companion artifact' > "$COMPANION_BUILD_SOURCE_DIR/$COMPANION_ENTRYPOINT"
COMPANION_ARTIFACT_SHA256="$(sha256_file "$COMPANION_BUILD_SOURCE_DIR/$COMPANION_ENTRYPOINT")"

cat > "$APP_RESOURCES/runtime-manifest.json" <<'JSON'
{
  "planloop_mcp": {
    "source_head_context": "1111111111111111111111111111111111111111",
    "source_commit": "2222222222222222222222222222222222222222",
    "source_tree": "3333333333333333333333333333333333333333",
    "package_lock_sha256": "9999999999999999999999999999999999999999999999999999999999999999",
    "artifact_sha256": "stale-mcp-artifact"
  },
  "shared_contracts": {
    "source_commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "source_tree": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "package_lock_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  },
  "review_skills": {
    "source_commit": "4444444444444444444444444444444444444444",
    "source_tree": "5555555555555555555555555555555555555555"
  }
}
JSON

cp "$APP_RESOURCES/runtime-manifest.json" "$TEMP_ROOT/template.json"
write_staged_mcp_manifest

manifest="$APP_RESOURCES/runtime-manifest.json"
assert_eq "$MCP_SHARED_SOURCE_COMMIT" "$(jq -r '.shared_contracts.source_commit' "$manifest")" "actual Shared Contracts source commit must replace stale metadata"
assert_eq "$MCP_SHARED_SOURCE_TREE" "$(jq -r '.shared_contracts.source_tree' "$manifest")" "actual Shared Contracts source tree must be emitted"
assert_eq "$MCP_SHARED_PACKAGE_LOCK_SHA256" "$(jq -r '.shared_contracts.package_lock_sha256' "$manifest")" "actual Shared Contracts package-lock digest must be emitted"
assert_eq "$MCP_SOURCE_COMMIT" "$(jq -r '.planloop_mcp.source_commit' "$manifest")" "PlanLoopMCP provenance must remain unchanged"
assert_eq "$MCP_SOURCE_TREE" "$(jq -r '.planloop_mcp.source_tree' "$manifest")" "PlanLoopMCP tree must remain unchanged"
assert_eq "$MCP_REVIEW_SOURCE_COMMIT" "$(jq -r '.review_skills.source_commit' "$manifest")" "Review Skills provenance must remain unchanged"
assert_eq "$MCP_REVIEW_SOURCE_TREE" "$(jq -r '.review_skills.source_tree' "$manifest")" "Review Skills tree must remain unchanged"
assert_eq "$(sha256_file "$MCP_BUILD_SOURCE_DIR/dist/index.js")" "$(jq -r '.planloop_mcp.artifact_sha256' "$manifest")" "MCP artifact digest must match emitted bytes"
assert_eq "GIT_EXACT_HEAD" "$(jq -r '.companion.source_identity_type' "$manifest")" "exact-HEAD Companion source identity must be explicit"
assert_eq "" "$(jq -r '.companion.source_snapshot_digest // empty' "$manifest")" "exact-HEAD Companion provenance must omit snapshot digest"

# Exercise the snapshot writer branch as well. The source identity values are
# still derived from the same build input; only the snapshot marker changes.
cp "$TEMP_ROOT/template.json" "$manifest"
MCP_SOURCE_SNAPSHOT_DIGEST="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
COMPANION_SOURCE_SNAPSHOT_DIGEST="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
write_staged_mcp_manifest
assert_eq "$MCP_SOURCE_SNAPSHOT_DIGEST" "$(jq -r '.planloop_mcp.source_snapshot_digest' "$manifest")" "snapshot identity must be preserved"
assert_eq "$MCP_SHARED_SOURCE_COMMIT" "$(jq -r '.shared_contracts.source_commit' "$manifest")" "snapshot branch must emit Shared Contracts source commit"
assert_eq "$MCP_SHARED_SOURCE_TREE" "$(jq -r '.shared_contracts.source_tree' "$manifest")" "snapshot branch must emit Shared Contracts source tree"
assert_eq "$MCP_SHARED_PACKAGE_LOCK_SHA256" "$(jq -r '.shared_contracts.package_lock_sha256' "$manifest")" "snapshot branch must emit Shared Contracts package-lock digest"
assert_eq "CONTENT_ADDRESSED_SOURCE_SNAPSHOT" "$(jq -r '.companion.source_identity_type' "$manifest")" "dirty Companion source identity must be explicit"
assert_eq "$MCP_SOURCE_HEAD_CONTEXT" "$(jq -r '.companion.source_head_context' "$manifest")" "Companion snapshot must retain candidate HEAD context"
assert_eq "$COMPANION_SOURCE_SNAPSHOT_DIGEST" "$(jq -r '.companion.source_snapshot_digest' "$manifest")" "Companion candidate bytes must be content-addressed"

# Desktop source identity ignores only untracked AppleDouble sidecars.
identity_repo="$TEMP_ROOT/desktop-source-identity"
mkdir -p "$identity_repo/apps/desktop-macos"
git -C "$identity_repo" init -q
git -C "$identity_repo" config user.name "PlanLoop Test"
git -C "$identity_repo" config user.email "planloop-test@example.invalid"
printf '%s\n' 'tracked source' > "$identity_repo/apps/desktop-macos/Tracked.swift"
git -C "$identity_repo" add apps/desktop-macos/Tracked.swift
git -C "$identity_repo" commit -qm "fixture base"
desktop_source_is_clean "$identity_repo" || fail "clean Desktop source should be accepted"
printf '%s\n' 'AppleDouble metadata' > "$identity_repo/apps/desktop-macos/._Tracked.swift"
desktop_source_is_clean "$identity_repo" || fail "untracked AppleDouble sidecar should not dirty Desktop source identity"
printf '%s\n' 'ordinary untracked source' > "$identity_repo/apps/desktop-macos/Extra.swift"
if desktop_source_is_clean "$identity_repo"; then fail "ordinary untracked Desktop source must be rejected"; fi
rm "$identity_repo/apps/desktop-macos/Extra.swift"
printf '%s\n' 'modified tracked source' > "$identity_repo/apps/desktop-macos/Tracked.swift"
if desktop_source_is_clean "$identity_repo"; then fail "modified tracked Desktop source must be rejected"; fi
git -C "$identity_repo" checkout -- apps/desktop-macos/Tracked.swift
printf '%s\n' 'staged tracked source' > "$identity_repo/apps/desktop-macos/Tracked.swift"
git -C "$identity_repo" add apps/desktop-macos/Tracked.swift
if desktop_source_is_clean "$identity_repo"; then fail "staged tracked Desktop changes must be rejected"; fi
git -C "$identity_repo" reset -q -- apps/desktop-macos/Tracked.swift
git -C "$identity_repo" checkout -- apps/desktop-macos/Tracked.swift
rm "$identity_repo/apps/desktop-macos/Tracked.swift"
if desktop_source_is_clean "$identity_repo"; then fail "deleted tracked Desktop source must be rejected"; fi
git -C "$identity_repo" checkout -- apps/desktop-macos/Tracked.swift
echo "Desktop source identity AppleDouble boundary: PASS"

echo "Shared Contracts manifest provenance regression: PASS"
