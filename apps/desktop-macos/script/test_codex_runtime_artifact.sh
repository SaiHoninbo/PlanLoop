#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd)"
ARCHIVE="${1:-${PLANLOOP_CODEX_RUNTIME_ARCHIVE:-}}"
[[ "$ARCHIVE" == /private/tmp/* && -f "$ARCHIVE" && ! -L "$ARCHIVE" ]] || {
  echo "Pass the pinned Codex release archive from /private/tmp." >&2
  exit 2
}

TEST_ROOT="$(mktemp -d /private/tmp/planloop-codex-artifact-test.XXXXXX)"
chmod 700 "$TEST_ROOT"
cleanup() {
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

bad_archive="$TEST_ROOT/not-the-pinned-release.tar.gz"
printf '%s\n' 'not the approved Codex release archive' > "$bad_archive"
if PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true PLANLOOP_CODEX_RUNTIME_ARCHIVE="$bad_archive" \
  bash -c 'source "$1/script/build_and_run.sh"; prepare_codex_runtime_input' _ "$ROOT_DIR" \
  >/dev/null 2>&1; then
  echo "Codex packager accepted an archive with the wrong pinned digest." >&2
  exit 1
fi

PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true \
PLANLOOP_CODEX_RUNTIME_ARCHIVE="$ARCHIVE" \
PLANLOOP_APP_DIST_DIR="$TEST_ROOT/dist" \
  source "$ROOT_DIR/script/build_and_run.sh"

prepare_codex_runtime_input
[[ "$CODEX_RUNTIME_BINARY_SHA256" == "$(shasum -a 256 "$CODEX_RUNTIME_BIN" | awk '{print $1}')" ]] || {
  echo "Codex runtime verifier returned a mismatched executable digest." >&2
  exit 1
}

APP_RESOURCES="$TEST_ROOT/PlanLoop Desktop.app/Contents/Resources/Runtime"
mkdir -p "$APP_RESOURCES/codex/bin"
cp "$CODEX_RUNTIME_BIN" "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH"
cp "$ROOT_DIR/Runtime/runtime-manifest.json" "$APP_RESOURCES/runtime-manifest.json"
write_staged_codex_runtime_manifest

[[ "$(jq -er '.codex_runtime.version' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_VERSION" ]]
[[ "$(jq -er '.codex_runtime.source_release_url' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_ARCHIVE_URL" ]]
[[ "$(jq -er '.codex_runtime.relative_path' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_RUNTIME_RELATIVE_PATH" ]]
[[ "$(jq -er '.codex_runtime.artifact_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_RUNTIME_BINARY_SHA256" ]]
[[ "$(shasum -a 256 "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH" | awk '{print $1}')" == "$CODEX_RUNTIME_BINARY_SHA256" ]]
codesign --verify --strict --verbose=2 "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH" >/dev/null 2>&1
lipo -verify_arch arm64 "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH" >/dev/null

printf 'Pinned Codex artifact, signature, architecture, and staged manifest: PASS\n'
printf 'version=%s\n' "$CODEX_VERSION"
printf 'archive_sha256=%s\n' "$CODEX_ARCHIVE_SHA256"
printf 'artifact_sha256=%s\n' "$CODEX_RUNTIME_BINARY_SHA256"
