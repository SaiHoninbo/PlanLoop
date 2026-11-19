#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd)"
TOOLCHAIN_DIR="${PLANLOOP_TOOLCHAIN_DIR:-/private/tmp/planloop-desktop-v1-toolchain-772276d}"
MCP_SNAPSHOT="${PLANLOOP_MCP_SOURCE_SNAPSHOT:-/private/tmp/planloop-mcp-snapshot-061ce}"
NODE_ARCHIVE="$TOOLCHAIN_DIR/node-v26.5.0.tar.gz"
CLOUDFLARED_BIN="$TOOLCHAIN_DIR/cloudflared/cloudflared"
RIPGREP_BIN="$TOOLCHAIN_DIR/ripgrep-official/ripgrep-15.1.0-aarch64-apple-darwin/rg"
TEMP_ROOT="$(mktemp -d /private/tmp/planloop-runtime-repro.XXXXXX)"
APP_DIST_DIR="${PLANLOOP_APP_DIST_DIR:-$ROOT_DIR/dist}"
APP_BUNDLE="$APP_DIST_DIR/PlanLoop Desktop.app"

cleanup() {
  rm -rf "$TEMP_ROOT"
}
trap cleanup EXIT

chmod 700 "$TEMP_ROOT"

[[ -f "$NODE_ARCHIVE" ]] || { echo "Pinned Node archive is missing: $NODE_ARCHIVE" >&2; exit 1; }
[[ -x "$CLOUDFLARED_BIN" ]] || { echo "Pinned cloudflared binary is missing: $CLOUDFLARED_BIN" >&2; exit 1; }
[[ -x "$RIPGREP_BIN" ]] || { echo "Pinned ripgrep binary is missing: $RIPGREP_BIN" >&2; exit 1; }
[[ -d "$MCP_SNAPSHOT/.git" ]] || { echo "Clean MCP snapshot is missing: $MCP_SNAPSHOT" >&2; exit 1; }

# Load the source-only helper mode without running the package entrypoint. Set
# every pinned input before sourcing because the build script initializes its
# runtime selectors while it is being loaded.
export PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true
export PLANLOOP_NODE_RUNTIME_ARCHIVE="$NODE_ARCHIVE"
export PLANLOOP_CLOUDFLARED_BIN="$CLOUDFLARED_BIN"
export PLANLOOP_RIPGREP_BIN="$RIPGREP_BIN"
export PLANLOOP_MCP_SOURCE_SNAPSHOT="$MCP_SNAPSHOT"
source "$ROOT_DIR/script/build_and_run.sh"

base_digest="$(snapshot_content_digest "$MCP_SNAPSHOT")"
fixture="$TEMP_ROOT/closure-fixture"
mkdir -p "$fixture"
rsync -a "$MCP_SNAPSHOT/" "$fixture/"
printf '%s\n' 'AppleDouble metadata fixture' > "$fixture/components/planloop-mcp/._runtime-metadata"
[[ "$(snapshot_content_digest "$fixture")" == "$base_digest" ]] || {
  echo "Runtime source digest changed when an untracked AppleDouble sidecar was added." >&2
  exit 1
}
echo "Runtime AppleDouble sidecar exclusion: PASS"
mkdir -p "$fixture/apps/cloud/src" "$fixture/docs/gpl-ma"
printf '%s\n' 'unrelated fixture bytes do not belong to the runtime closure' > "$fixture/apps/cloud/src/ignored.txt"
printf '%s\n' 'unrelated documentation bytes do not belong to the runtime closure' > "$fixture/docs/gpl-ma/ignored.txt"
[[ "$(snapshot_content_digest "$fixture")" == "$base_digest" ]] || {
  echo "Runtime closure digest changed when unrelated paths were added." >&2
  exit 1
}
printf '%s\n' 'closure mutation fixture' >> "$fixture/components/planloop-mcp/src/config.ts"
[[ "$(snapshot_content_digest "$fixture")" != "$base_digest" ]] || {
  echo "Runtime closure digest did not change when a closure file was modified." >&2
  exit 1
}
echo "Runtime closure digest isolation: PASS ($base_digest)"

base_companion_digest="$(companion_source_digest "$MCP_SNAPSHOT")"
companion_fixture="$TEMP_ROOT/companion-closure-fixture"
mkdir -p "$companion_fixture"
rsync -a "$MCP_SNAPSHOT/" "$companion_fixture/"
printf '%s\n' 'AppleDouble metadata fixture' > "$companion_fixture/runtimes/codex-companion/._companion-metadata"
[[ "$(companion_source_digest "$companion_fixture")" == "$base_companion_digest" ]] || {
  echo "Companion source digest changed when an untracked AppleDouble sidecar was added." >&2
  exit 1
}
echo "Companion AppleDouble sidecar exclusion: PASS"
mkdir -p "$companion_fixture/apps/cloud/src"
printf '%s\n' 'unrelated fixture bytes do not belong to the Companion closure' > "$companion_fixture/apps/cloud/src/ignored.txt"
[[ "$(companion_source_digest "$companion_fixture")" == "$base_companion_digest" ]] || {
  echo "Companion source digest changed when unrelated paths were added." >&2
  exit 1
}
printf '%s\n' 'Companion closure mutation fixture' >> "$companion_fixture/runtimes/codex-companion/src/companionProcess.ts"
[[ "$(companion_source_digest "$companion_fixture")" != "$base_companion_digest" ]] || {
  echo "Companion source digest did not change when a Companion source file was modified." >&2
  exit 1
}
echo "Companion source digest isolation: PASS ($base_companion_digest)"

mkdir -p "$fixture/apps/desktop-macos/.build"
ln -s "$fixture/components/planloop-mcp/src/config.ts" "$fixture/apps/desktop-macos/.build/runtime-input"
assert_runtime_source_snapshot_has_no_symlinks "$fixture" || {
  echo "Desktop SwiftPM build symlink must not invalidate runtime source closure." >&2
  exit 1
}
ln -s "$fixture/components/planloop-mcp/src/config.ts" "$fixture/runtimes/codex-companion/src/runtime-input"
if assert_runtime_source_snapshot_has_no_symlinks "$fixture" >/dev/null 2>&1; then
  echo "Runtime source symlink guard did not fail closed." >&2
  exit 1
fi
echo "Runtime source symlink boundary: PASS"

generated_output_fixture="$TEMP_ROOT/generated-output-fixture"
mkdir -p "$generated_output_fixture"
rsync -a "$MCP_SNAPSHOT/" "$generated_output_fixture/"
mkdir -p "$generated_output_fixture/components/planloop-mcp/dist"
if assert_runtime_source_snapshot_has_no_generated_outputs "$generated_output_fixture" >/dev/null 2>&1; then
  echo "Runtime source cleanup guard did not reject a pre-existing generated output." >&2
  exit 1
fi
echo "Runtime generated-output cleanup boundary: PASS"

ordered_one="$TEMP_ROOT/order-one"
ordered_two="$TEMP_ROOT/order-two"
mkdir -p "$ordered_one" "$ordered_two"
rsync -a "$MCP_SNAPSHOT/" "$ordered_one/"
rsync -a "$MCP_SNAPSHOT/" "$ordered_two/"
mkdir -p "$ordered_one/components/planloop-mcp/digest-order" "$ordered_two/components/planloop-mcp/digest-order"
printf '%s\n' 'first' > "$ordered_one/components/planloop-mcp/digest-order/a.txt"
printf '%s\n' 'second' > "$ordered_one/components/planloop-mcp/digest-order/b.txt"
printf '%s\n' 'third' > "$ordered_one/components/planloop-mcp/digest-order/c.txt"
printf '%s\n' 'third' > "$ordered_two/components/planloop-mcp/digest-order/c.txt"
printf '%s\n' 'first' > "$ordered_two/components/planloop-mcp/digest-order/a.txt"
printf '%s\n' 'second' > "$ordered_two/components/planloop-mcp/digest-order/b.txt"
[[ "$(snapshot_content_digest "$ordered_one")" == "$(snapshot_content_digest "$ordered_two")" ]] || {
  echo "Runtime closure digest depends on file creation order." >&2
  exit 1
}
echo "Runtime closure digest ordering: PASS"

missing="$TEMP_ROOT/missing-closure"
mkdir -p "$missing"
rsync -a "$MCP_SNAPSHOT/" "$missing/"
rm -rf "$missing/packages/shared-contracts"
if snapshot_content_digest "$missing" >/dev/null 2>&1; then
  echo "Runtime closure digest did not fail closed for a missing subtree." >&2
  exit 1
fi
echo "Runtime closure digest missing-input guard: PASS"

missing_companion="$TEMP_ROOT/missing-companion-closure"
mkdir -p "$missing_companion"
rsync -a "$MCP_SNAPSHOT/" "$missing_companion/"
rm -rf "$missing_companion/runtimes/codex-companion"
if companion_source_digest "$missing_companion" >/dev/null 2>&1; then
  echo "Companion source digest did not fail closed for a missing subtree." >&2
  exit 1
fi
echo "Companion source digest missing-input guard: PASS"

artifact_digest() {
  local bundle="$1"
  (
    cd "$bundle"
    find Contents -type f -print | LC_ALL=C sort | while IFS= read -r path; do
      shasum -a 256 "$path"
    done
  ) | shasum -a 256 | awk '{print $1}'
}

package_once() {
  PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=false \
  PLANLOOP_NODE_RUNTIME_ARCHIVE="$NODE_ARCHIVE" \
  PLANLOOP_CLOUDFLARED_BIN="$CLOUDFLARED_BIN" \
  PLANLOOP_RIPGREP_BIN="$RIPGREP_BIN" \
  PLANLOOP_MCP_SOURCE_SNAPSHOT="$MCP_SNAPSHOT" \
    "$ROOT_DIR/script/build_and_run.sh" package
}

package_once
digest_one="$(artifact_digest "$APP_BUNDLE")"
manifest_one="$(shasum -a 256 "$APP_BUNDLE/Contents/Resources/Runtime/runtime-manifest.json" | awk '{print $1}')"
cp -R "$APP_BUNDLE" "$TEMP_ROOT/package-one.app"

package_once
digest_two="$(artifact_digest "$APP_BUNDLE")"
manifest_two="$(shasum -a 256 "$APP_BUNDLE/Contents/Resources/Runtime/runtime-manifest.json" | awk '{print $1}')"

[[ "$digest_one" == "$digest_two" ]] || {
  echo "Disposable Desktop package artifact digest is not reproducible." >&2
  echo "first=$digest_one second=$digest_two" >&2
  exit 1
}
[[ "$manifest_one" == "$manifest_two" ]] || {
  echo "Disposable Desktop runtime manifest is not reproducible." >&2
  echo "first=$manifest_one second=$manifest_two" >&2
  exit 1
}
[[ "$(artifact_digest "$TEMP_ROOT/package-one.app")" == "$digest_two" ]] || {
  echo "Saved first package differs from the second package." >&2
  exit 1
}

echo "Disposable pinned package reproducibility: PASS"
echo "artifact_digest=$digest_two"
echo "manifest_digest=$manifest_two"
