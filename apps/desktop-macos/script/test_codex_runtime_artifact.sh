#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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
if (stage_codex_runtime) >"$TEST_ROOT/incomplete-artifact.log" 2>&1; then
  echo "Codex packager accepted the single-executable TAR as a complete runtime." >&2
  exit 1
fi
rg -F "Desktop packaging requires the complete signed Codex runtime." "$TEST_ROOT/incomplete-artifact.log" >/dev/null
codesign --verify --strict --verbose=2 "$CODEX_RUNTIME_BIN" >/dev/null 2>&1
lipo -verify_arch arm64 "$CODEX_RUNTIME_BIN" >/dev/null

printf 'Pinned Codex release executable and incomplete-runtime rejection: PASS\n'
printf 'version=%s\n' "$CODEX_VERSION"
printf 'archive_sha256=%s\n' "$CODEX_ARCHIVE_SHA256"
printf 'artifact_sha256=%s\n' "$CODEX_RUNTIME_BINARY_SHA256"
