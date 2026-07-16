#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-run}"
APP_NAME="PlanLoopDesktop"
BUNDLE_ID="com.planloop.desktop"
MIN_SYSTEM_VERSION="14.0"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
APP_BUNDLE="$DIST_DIR/PlanLoop Desktop.app"
APP_CONTENTS="$APP_BUNDLE/Contents"
APP_MACOS="$APP_CONTENTS/MacOS"
APP_RESOURCES="$APP_CONTENTS/Resources/Runtime"
APP_LIB="$APP_CONTENTS/Resources/lib"
APP_BINARY="$APP_MACOS/$APP_NAME"
INFO_PLIST="$APP_CONTENTS/Info.plist"
MCP_SOURCE="$REPO_DIR/components/planloop-mcp"
MCP_MANIFEST="$ROOT_DIR/Runtime/runtime-manifest.json"
MCP_BUILD_DIR=""
FORBIDDEN_STATUS_BEFORE=""

NODE_RUNTIME_BIN="${PLANLOOP_NODE_RUNTIME:-$(command -v node 2>/dev/null || true)}"
CLOUDFLARED_BIN="${PLANLOOP_CLOUDFLARED_BIN:-$(command -v cloudflared 2>/dev/null || true)}"

cleanup_mcp_snapshot() {
  if [[ -n "$MCP_BUILD_DIR" && -d "$MCP_BUILD_DIR" ]]; then
    rm -rf "$MCP_BUILD_DIR"
  fi
}

trap cleanup_mcp_snapshot EXIT

pkill -x "$APP_NAME" >/dev/null 2>&1 || true

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

binary_architecture() {
  lipo -archs "$1" 2>/dev/null | tr ' ' '\n' | sort | paste -sd, -
}

cloudflared_version() {
  "$1" --version 2>&1 | awk 'NR == 1 { for (i = 1; i <= NF; i++) if ($i == "version") { print $(i + 1); exit } }'
}

manifest_value() {
  jq -er "$1" "$MCP_MANIFEST"
}

capture_forbidden_status() {
  git -C "$REPO_DIR" status --porcelain=v1 --ignored --untracked-files=all -- \
    components/planloop-mcp \
    apps/browser-extension \
    migration/SOURCE_IMPORT_REGISTRY.yaml
}

assert_forbidden_scope_unchanged() {
  local after
  after="$(capture_forbidden_status)"
  if [[ "$after" != "$FORBIDDEN_STATUS_BEFORE" ]]; then
    echo "Imported or forbidden repository scope changed during packaging." >&2
    diff -u <(printf '%s\n' "$FORBIDDEN_STATUS_BEFORE") <(printf '%s\n' "$after") >&2 || true
    exit 1
  fi
}

verify_runtime_inputs() {
  [[ -f "$MCP_MANIFEST" ]] || { echo "Missing runtime manifest: $MCP_MANIFEST" >&2; exit 1; }
  [[ -x "$NODE_RUNTIME_BIN" ]] || { echo "Missing Node runtime input. Set PLANLOOP_NODE_RUNTIME." >&2; exit 1; }
  [[ -x "$CLOUDFLARED_BIN" ]] || { echo "Missing cloudflared input. Set PLANLOOP_CLOUDFLARED_BIN." >&2; exit 1; }

  local expected_node_version expected_node_arch expected_node_sha
  local expected_cloudflared_version expected_cloudflared_arch expected_cloudflared_sha
  local actual_node_version actual_node_arch actual_node_sha
  local actual_cloudflared_version actual_cloudflared_arch actual_cloudflared_sha
  expected_node_version="$(manifest_value '.node.version')"
  expected_node_arch="$(manifest_value '.node.architecture')"
  expected_node_sha="$(manifest_value '.node.sha256')"
  expected_cloudflared_version="$(manifest_value '.cloudflared.version')"
  expected_cloudflared_arch="$(manifest_value '.cloudflared.architecture')"
  expected_cloudflared_sha="$(manifest_value '.cloudflared.sha256')"
  actual_node_version="$("$NODE_RUNTIME_BIN" --version)"
  actual_node_arch="$(binary_architecture "$NODE_RUNTIME_BIN")"
  actual_node_sha="$(sha256_file "$NODE_RUNTIME_BIN")"
  actual_cloudflared_version="$(cloudflared_version "$CLOUDFLARED_BIN")"
  actual_cloudflared_arch="$(binary_architecture "$CLOUDFLARED_BIN")"
  actual_cloudflared_sha="$(sha256_file "$CLOUDFLARED_BIN")"

  [[ "$actual_node_version" == "$expected_node_version" ]] || { echo "Node version mismatch: $actual_node_version != $expected_node_version" >&2; exit 1; }
  [[ "$actual_node_arch" == "$expected_node_arch" ]] || { echo "Node architecture mismatch: $actual_node_arch != $expected_node_arch" >&2; exit 1; }
  [[ "$actual_node_sha" == "$expected_node_sha" ]] || { echo "Node SHA-256 mismatch." >&2; exit 1; }
  [[ "$actual_cloudflared_version" == "$expected_cloudflared_version" ]] || { echo "cloudflared version mismatch: $actual_cloudflared_version != $expected_cloudflared_version" >&2; exit 1; }
  [[ "$actual_cloudflared_arch" == "$expected_cloudflared_arch" ]] || { echo "cloudflared architecture mismatch: $actual_cloudflared_arch != $expected_cloudflared_arch" >&2; exit 1; }
  [[ "$actual_cloudflared_sha" == "$expected_cloudflared_sha" ]] || { echo "cloudflared SHA-256 mismatch." >&2; exit 1; }

  local actual_source_commit actual_source_tree
  actual_source_commit="$(git -C "$REPO_DIR" log -1 --format=%H -- components/planloop-mcp)"
  actual_source_tree="$(git -C "$REPO_DIR" rev-parse HEAD:components/planloop-mcp)"
  [[ "$actual_source_commit" == "$(manifest_value '.planloop_mcp.source_commit')" ]] || { echo "PlanLoopMCP source commit mismatch." >&2; exit 1; }
  [[ "$actual_source_tree" == "$(manifest_value '.planloop_mcp.source_tree')" ]] || { echo "PlanLoopMCP source tree mismatch." >&2; exit 1; }
  git -C "$REPO_DIR" diff --quiet -- components/planloop-mcp || { echo "PlanLoopMCP working tree is dirty." >&2; exit 1; }
  git -C "$REPO_DIR" diff --cached --quiet -- components/planloop-mcp || { echo "PlanLoopMCP index is dirty." >&2; exit 1; }
}

compile_with_swiftc_fallback() {
  local sdk_path
  sdk_path="${PLANLOOP_MACOS_SDK:-$(xcrun --sdk macosx26.5 --show-sdk-path 2>/dev/null || xcrun --sdk macosx --show-sdk-path)}"
  local module_cache="${TMPDIR:-/tmp}/planloop-desktop-swift-module-cache"
  mkdir -p "$module_cache"

  swiftc \
    -sdk "$sdk_path" \
    -module-cache-path "$module_cache" \
    -o "$APP_BINARY" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/App/PlanLoopDesktopApp.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Models/AppModels.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/BundleRuntimeLocator.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/CloudflareTunnelService.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/EphemeralTokenFileStore.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/KeychainStore.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/ManagedProcess.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/PlanLoopRuntimeService.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Services/RuntimeCommandBuilder.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Stores/DesktopStore.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Views/ContentView.swift" \
    "$ROOT_DIR/Sources/PlanLoopDesktop/Views/SettingsView.swift" \
    -framework SwiftUI \
    -framework AppKit \
    -framework Security
}

build_desktop_binary() {
  mkdir -p "$APP_MACOS"
  if swift build -c debug --package-path "$ROOT_DIR"; then
    cp "$(swift build --show-bin-path --configuration debug --package-path "$ROOT_DIR")/$APP_NAME" "$APP_BINARY"
  else
    echo "SwiftPM unavailable; using direct swiftc fallback with the installed macOS SDK." >&2
    compile_with_swiftc_fallback
  fi
  chmod +x "$APP_BINARY"
}

prepare_mcp_runtime() {
  verify_runtime_inputs
  MCP_BUILD_DIR="$(mktemp -d "${TMPDIR:-/private/tmp}/planloop-mcp-build.XXXXXX")"
  git -C "$REPO_DIR" archive --format=tar HEAD:components/planloop-mcp | tar -x -C "$MCP_BUILD_DIR"
  [[ -f "$MCP_BUILD_DIR/package.json" && -f "$MCP_BUILD_DIR/package-lock.json" ]] || {
    echo "PlanLoopMCP committed snapshot is incomplete." >&2
    exit 1
  }
  echo "Installing PlanLoopMCP dependencies in isolated snapshot..."
  (cd "$MCP_BUILD_DIR" && npm ci --ignore-scripts)
  echo "Building PlanLoopMCP in isolated snapshot..."
  (cd "$MCP_BUILD_DIR" && npm run build)

  local lock_sha artifact_sha
  lock_sha="$(sha256_file "$MCP_BUILD_DIR/package-lock.json")"
  artifact_sha="$(sha256_file "$MCP_BUILD_DIR/dist/index.js")"
  [[ "$lock_sha" == "$(manifest_value '.planloop_mcp.package_lock_sha256')" ]] || { echo "PlanLoopMCP package-lock SHA-256 mismatch." >&2; exit 1; }
  [[ "$artifact_sha" == "$(manifest_value '.planloop_mcp.artifact_sha256')" ]] || { echo "PlanLoopMCP artifact SHA-256 mismatch." >&2; exit 1; }
}

stage_runtime() {
  prepare_mcp_runtime
  rm -rf "$APP_RESOURCES"
  rm -rf "$APP_LIB"
  mkdir -p "$APP_RESOURCES/planloop-mcp" "$APP_LIB"
  cp "$NODE_RUNTIME_BIN" "$APP_RESOURCES/node"
  cp "$CLOUDFLARED_BIN" "$APP_RESOURCES/cloudflared"
  chmod +x "$APP_RESOURCES/node" "$APP_RESOURCES/cloudflared"
  bundle_node_dependencies
  relocate_staged_node_dependencies
  cp -R "$MCP_BUILD_DIR/dist" "$APP_RESOURCES/planloop-mcp/dist"
  cp -R "$MCP_BUILD_DIR/node_modules" "$APP_RESOURCES/planloop-mcp/node_modules"
  cp "$MCP_BUILD_DIR/package.json" "$MCP_BUILD_DIR/package-lock.json" "$APP_RESOURCES/planloop-mcp/"
  cp "$MCP_MANIFEST" "$APP_RESOURCES/runtime-manifest.json"
}

resolve_node_dependency() {
  local dependency="$1"
  local basename="$(basename "$dependency")"
  if [[ "$dependency" == /opt/homebrew/* || "$dependency" == /usr/local/* ]]; then
    [[ -e "$dependency" ]] && printf '%s\n' "$dependency" && return 0
  fi
  if [[ "$dependency" == @rpath/* || "$dependency" == @loader_path/* ]]; then
    local node_prefix="$(cd "$(dirname "$NODE_RUNTIME_BIN")/.." && pwd)"
    find "$node_prefix" /opt/homebrew/opt /usr/local/opt -name "$basename" \( -type f -o -type l \) -print -quit 2>/dev/null
  fi
}

bundle_one_node_dependency() {
  local source="$1"
  local basename="$(basename "$source")"
  local destination="$APP_LIB/$basename"
  [[ -f "$destination" ]] && return 0
  cp "$source" "$destination"
  chmod 644 "$destination"
  install_name_tool -id "@rpath/$basename" "$destination" >/dev/null 2>&1 || true
  install_name_tool -add_rpath "@loader_path/../lib" "$destination" >/dev/null 2>&1 || true

  while IFS= read -r dependency; do
    [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
    local resolved
    resolved="$(resolve_node_dependency "$dependency" || true)"
    [[ -n "$resolved" && -e "$resolved" ]] || continue
    bundle_one_node_dependency "$resolved"
    install_name_tool -change "$dependency" "@rpath/$(basename "$resolved")" "$destination" >/dev/null 2>&1 || true
  done < <(otool -L "$destination" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
}

bundle_node_dependencies() {
  install_name_tool -add_rpath "@loader_path/../lib" "$APP_RESOURCES/node" >/dev/null 2>&1 || true
  while IFS= read -r dependency; do
    [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
    local resolved
    resolved="$(resolve_node_dependency "$dependency" || true)"
    [[ -n "$resolved" && -e "$resolved" ]] || continue
    bundle_one_node_dependency "$resolved"
    install_name_tool -change "$dependency" "@rpath/$(basename "$resolved")" "$APP_RESOURCES/node" >/dev/null 2>&1 || true
  done < <(otool -L "$APP_RESOURCES/node" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
}

relocate_staged_node_dependencies() {
  local target dependency basename
  for target in "$APP_RESOURCES/node" "$APP_LIB"/*.dylib; do
    [[ -f "$target" ]] || continue
    install_name_tool -add_rpath "@loader_path/../lib" "$target" >/dev/null 2>&1 || true
    while IFS= read -r dependency; do
      [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* || "$dependency" == @rpath/* || "$dependency" == @loader_path/* ]] && continue
      basename="$(basename "$dependency")"
      [[ -f "$APP_LIB/$basename" ]] || continue
      install_name_tool -change "$dependency" "@rpath/$basename" "$target" >/dev/null 2>&1 || true
    done < <(otool -L "$target" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
  done
}

write_info_plist() {
  rm -f "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string $APP_NAME" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleName string PlanLoop Desktop" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleInfoDictionaryVersion string 6.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string 0.1.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string 0.1.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundlePackageType string APPL" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :LSMinimumSystemVersion string $MIN_SYSTEM_VERSION" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :NSPrincipalClass string NSApplication" "$INFO_PLIST"
}

sign_local_bundle() {
  codesign --force --sign - --timestamp=none "$APP_RESOURCES/node" >/dev/null
  codesign --force --sign - --timestamp=none "$APP_RESOURCES/cloudflared" >/dev/null
  for library in "$APP_LIB"/*.dylib; do
    [[ -f "$library" ]] || continue
    codesign --force --sign - --timestamp=none "$library" >/dev/null
  done
  local node_sha cloudflared_sha artifact_sha
  node_sha="$(sha256_file "$APP_RESOURCES/node")"
  cloudflared_sha="$(sha256_file "$APP_RESOURCES/cloudflared")"
  artifact_sha="$(sha256_file "$APP_RESOURCES/planloop-mcp/dist/index.js")"
  jq \
    --arg node "$node_sha" \
    --arg cloudflared "$cloudflared_sha" \
    --arg artifact "$artifact_sha" \
    '.packaged_sha256 = {node: $node, cloudflared: $cloudflared, planloop_mcp_artifact: $artifact}' \
    "$MCP_MANIFEST" > "$APP_RESOURCES/runtime-manifest.json.tmp"
  mv "$APP_RESOURCES/runtime-manifest.json.tmp" "$APP_RESOURCES/runtime-manifest.json"
  codesign --force --deep --sign - --timestamp=none "$APP_BUNDLE" >/dev/null
}

build_bundle() {
  rm -rf "$APP_BUNDLE"
  mkdir -p "$APP_MACOS"
  build_desktop_binary
  stage_runtime
  write_info_plist
  sign_local_bundle
}

open_app() {
  /usr/bin/open -n "$APP_BUNDLE"
}

case "$MODE" in
  run)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    assert_forbidden_scope_unchanged
    open_app
    ;;
  package|--package)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    assert_forbidden_scope_unchanged
    echo "PlanLoop Desktop bundle created and imported subtree unchanged."
    ;;
  --debug|debug)
    build_bundle
    lldb -- "$APP_BINARY"
    ;;
  --logs|logs)
    build_bundle
    open_app
    /usr/bin/log stream --info --style compact --predicate "process == \"$APP_NAME\""
    ;;
  --telemetry|telemetry)
    build_bundle
    open_app
    /usr/bin/log stream --info --style compact --predicate "subsystem == \"$BUNDLE_ID\""
    ;;
  --verify|verify)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    assert_forbidden_scope_unchanged
    open_app
    sleep 2
    pgrep -x "$APP_NAME" >/dev/null
    echo "PlanLoop Desktop launched successfully."
    ;;
  *)
    echo "usage: $0 [run|package|--debug|--logs|--telemetry|--verify]" >&2
    exit 2
    ;;
esac
