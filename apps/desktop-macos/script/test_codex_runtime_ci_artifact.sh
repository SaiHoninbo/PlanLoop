#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SIGNED_ZIP="${1:-${PLANLOOP_CODEX_RUNTIME_SIGNED_BINARIES_ZIP:-}}"
REPORT_ZIP="${2:-${PLANLOOP_CODEX_RUNTIME_SIGNING_REPORT_ZIP:-}}"
[[ "$SIGNED_ZIP" == /private/tmp/* && -f "$SIGNED_ZIP" && ! -L "$SIGNED_ZIP" ]] || {
  echo "Pass the signed-binaries ZIP from /private/tmp." >&2
  exit 2
}
[[ "$REPORT_ZIP" == /private/tmp/* && -f "$REPORT_ZIP" && ! -L "$REPORT_ZIP" ]] || {
  echo "Pass the signing-report ZIP from /private/tmp." >&2
  exit 2
}

TEST_ROOT="$(mktemp -d /private/tmp/planloop-codex-ci-artifact-test.XXXXXX)"
chmod 700 "$TEST_ROOT"
cleanup() {
  [[ -n "${CODEX_RUNTIME_TEMP_DIR:-}" && -d "$CODEX_RUNTIME_TEMP_DIR" ]] && rm -rf -- "$CODEX_RUNTIME_TEMP_DIR"
  rm -rf -- "$TEST_ROOT"
}
trap cleanup EXIT

export PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true
export PLANLOOP_CODEX_RUNTIME_SIGNED_BINARIES_ZIP="$SIGNED_ZIP"
export PLANLOOP_CODEX_RUNTIME_SIGNING_REPORT_ZIP="$REPORT_ZIP"
source "$ROOT_DIR/script/build_and_run.sh"
prepare_codex_runtime_input
[[ "$CODEX_RUNTIME_SOURCE_KIND" == "OPENAI_GITHUB_ACTIONS_SIGNED_ARTIFACT" ]]
[[ "$CODEX_RUNTIME_BINARY_SHA256" == "$CODEX_RUNTIME_BINARY_SHA256_PIN" ]]
[[ "$(shasum -a 256 "$CODEX_RUNTIME_BIN" | awk '{print $1}')" == "$CODEX_RUNTIME_BINARY_SHA256_PIN" ]]

APP_RESOURCES="$TEST_ROOT/resources"
stage_codex_runtime
cp "$ROOT_DIR/Runtime/runtime-manifest.json" "$APP_RESOURCES/runtime-manifest.json"
write_staged_codex_runtime_manifest
[[ "$(jq -er '.codex_runtime.version' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_VERSION" ]]
[[ "$(jq -er '.codex_runtime.source_release_url' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_ARCHIVE_URL" ]]
[[ "$(jq -er '.codex_runtime.artifact_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$CODEX_RUNTIME_BINARY_SHA256_PIN" ]]

for index in 1 2; do
  member="${CODEX_RUNTIME_MEMBER_NAMES[$index]}"
  manifest_sha="$(jq -er --arg member "$member" '.codex_runtime.helper_sha256[$member]' "$APP_RESOURCES/runtime-manifest.json")"
  [[ "$manifest_sha" == "${CODEX_RUNTIME_MEMBER_DIGESTS[$index]}" ]]
  [[ "$manifest_sha" == "$(shasum -a 256 "$APP_RESOURCES/codex/bin/$member" | awk '{print $1}')" ]]
done

mv "$APP_RESOURCES/codex/bin/codex-code-mode-host" "$TEST_ROOT/code-mode-host"
if (write_staged_codex_runtime_manifest) >"$TEST_ROOT/missing-helper.log" 2>&1; then
  echo "Codex packager accepted a runtime without the code-mode host." >&2
  exit 1
fi

printf 'Official signed CI artifact, staged runtime helpers and manifest: PASS\n'
printf 'codex_sha256=%s\n' "$CODEX_RUNTIME_BINARY_SHA256"
