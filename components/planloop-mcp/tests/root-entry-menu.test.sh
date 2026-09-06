#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENTRY="$SOURCE_ROOT/MCP Root Manager.command"
MENU="$SOURCE_ROOT/scripts/mcp-root-manager-menu.sh"

grep -Fq 'scripts/mcp-root-manager-menu.sh' "$ENTRY"
if grep -Fq 'scripts/start-mcp-local.sh' "$ENTRY"; then
  echo ".command must route through the selectable entry menu." >&2
  exit 1
fi

grep -Fq '1. 啟動 mcp-local temporary local readonly (8787)' "$MENU"
grep -Fq '4. 顯示 mcp-local repo 清單' "$MENU"
grep -Fq '5. 新增 mcp-local repo（手動輸入）' "$MENU"
grep -Fq '6. 新增 mcp-local repo（剪貼簿路徑）' "$MENU"
grep -Fq '7. 移除 mcp-local repo' "$MENU"
grep -Fq '8. 編輯 mcp-roots.conf' "$MENU"
grep -Fq '9. 清空 mcp-local repo 清單' "$MENU"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8788）' "$MENU"
grep -Fq 'manage-mcp-roots.sh' "$MENU"
grep -Fq '請先選 1 啟動' "$MENU"
if grep -Fq '請先選 L1 啟動' "$MENU"; then
  echo "local health guidance must point to the numeric local option 1." >&2
  exit 1
fi

MENU_OUTPUT="$(printf '13\n' | bash "$MENU" 2>&1 || true)"
grep -Fq 'mcp-local：127.0.0.1:8787' <<<"$MENU_OUTPUT"
grep -Fq 'Desktop managed：127.0.0.1:8788' <<<"$MENU_OUTPUT"
grep -Fq '1. 啟動 mcp-local temporary local readonly (8787)' <<<"$MENU_OUTPUT"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8788）' <<<"$MENU_OUTPUT"
grep -Fq 'D13. 離開' <<<"$MENU_OUTPUT"
grep -Fq '請選擇 [1-9 / D1-D13]' "$MENU"

OVERRIDE_OUTPUT="$(printf '2\n\n13\n' | LEGACY_LOCAL_PORT=9999 bash "$MENU" 2>&1 || true)"
if grep -Fq '127.0.0.1:9999' <<<"$OVERRIDE_OUTPUT"; then
  echo "entry menu must keep mcp-local health on fixed port 8787." >&2
  exit 1
fi
grep -Fq 'http://127.0.0.1:8787/health' <<<"$OVERRIDE_OUTPUT"

FORMAL_OUTPUT="$(printf 'D3\n\n13\n' | bash "$MENU" 2>&1 || true)"
if grep -Fq '無效選項' <<<"$FORMAL_OUTPUT"; then
  echo "formal options must pause before returning to the combined menu." >&2
  exit 1
fi

D11_OUTPUT="$(MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; curl() { printf "%s" '\''{"tool_surface":{"descriptor_fingerprint":{"algorithm":"PLANLOOP_MCP_TOOL_SURFACE_V1","digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","tool_count":18}},"runtime_diagnosis":{"d11_algorithm":"PLANLOOP_MCP_D11_DIAGNOSTICS_V1","host_observation":"NOT_OBSERVABLE","project_targets_state":"VALID"}}'\''; }; show_d11_runtime_readback' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" 2>&1)"
grep -Fq 'tool surface: algorithm=PLANLOOP_MCP_TOOL_SURFACE_V1' <<<"$D11_OUTPUT"
grep -Fq 'tool_count=18' <<<"$D11_OUTPUT"
grep -Fq 'host_observation=NOT_OBSERVABLE' <<<"$D11_OUTPUT"
if grep -Eq '/Users/|/private/|Bearer |eyJ[A-Za-z0-9_-]+\.' <<<"$D11_OUTPUT"; then
  echo "D11 readback must not print local paths or credential material." >&2
  exit 1
fi

LOCAL_TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$LOCAL_TEST_ROOT"' EXIT
LOCAL_REPO="$LOCAL_TEST_ROOT/repo"
LOCAL_CONFIG="$LOCAL_TEST_ROOT/mcp-roots.conf"
LOCAL_OUTPUT="$LOCAL_TEST_ROOT/menu-output.txt"
mkdir -p "$LOCAL_REPO/src"
printf '%s\n' '{"name":"legacy-fixture"}' >"$LOCAL_REPO/package.json"
printf '5\n%s\nlegacy\n\n4\n\n7\n1\n\n13\n' "$LOCAL_REPO" |
  MCP_ROOTS_FILE="$LOCAL_CONFIG" bash "$MENU" >"$LOCAL_OUTPUT" 2>&1
grep -Fq "已加入：legacy -> $LOCAL_REPO" "$LOCAL_OUTPUT"
grep -Fq "1. legacy -> $LOCAL_REPO" "$LOCAL_OUTPUT"
grep -Fq '已刪除 legacy local compatibility 設定：legacy' "$LOCAL_OUTPUT"
if [[ -f "$LOCAL_CONFIG" ]] && grep -Ev '^[[:space:]]*(#|$)' "$LOCAL_CONFIG" | grep -q .; then
  echo "local menu add/remove flow must leave the mapping empty after removal." >&2
  exit 1
fi

# The raw config editor must use the shared sidecar loader and preserve its
# tri-state guard: ABSENT permits the legacy editor, VALID blocks raw edits,
# and INVALID fails closed without invoking the editor.
EDITOR_ROOT="$(mktemp -d)"
EDITOR_CONFIG="$EDITOR_ROOT/mcp-roots.conf"
EDITOR_METADATA="$EDITOR_ROOT/mcp-project-targets.json"
EDITOR_ABSENT_OUTPUT="$(MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; open_config_in_editor' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq 'OPEN_CALLED' <<<"$EDITOR_ABSENT_OUTPUT"
[[ ! -f "$EDITOR_METADATA" ]]
printf '%s\n' '{"schemaVersion":1,"targets":[]}' >"$EDITOR_METADATA"
EDITOR_VALID_OUTPUT="$(MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; open_config_in_editor' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq 'VALID' <<<"$EDITOR_VALID_OUTPUT"
if grep -Fq 'OPEN_CALLED' <<<"$EDITOR_VALID_OUTPUT"; then
  echo "valid sidecar must block raw editor." >&2
  exit 1
fi
printf '%s\n' 'not-json' >"$EDITOR_METADATA"
EDITOR_CONFIG_BEFORE="$(shasum -a 256 "$EDITOR_CONFIG" | awk '{print $1}')"
set +e
EDITOR_INVALID_OUTPUT="$(MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; open_config_in_editor' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" 2>&1)"
EDITOR_INVALID_RC=$?
set -e
[[ "$EDITOR_INVALID_RC" -eq 1 ]]
grep -Fq 'sidecar invalid' <<<"$EDITOR_INVALID_OUTPUT"
if grep -Fq 'OPEN_CALLED' <<<"$EDITOR_INVALID_OUTPUT"; then
  echo "invalid sidecar must fail closed without opening editor." >&2
  exit 1
fi
[[ "$(shasum -a 256 "$EDITOR_CONFIG" | awk '{print $1}')" == "$EDITOR_CONFIG_BEFORE" ]]
INVALID_ONLY_ROOT="$(mktemp -d)"
printf '%s\n' 'not-json' >"$INVALID_ONLY_ROOT/mcp-project-targets.json"
set +e
MCP_ROOTS_FILE="$INVALID_ONLY_ROOT/mcp-roots.conf" MCP_PROJECT_TARGETS_FILE="$INVALID_ONLY_ROOT/mcp-project-targets.json" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; open_config_in_editor' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" >"$INVALID_ONLY_ROOT/output" 2>&1
INVALID_ONLY_RC=$?
set -e
[[ "$INVALID_ONLY_RC" -eq 1 ]]
[[ ! -f "$INVALID_ONLY_ROOT/mcp-roots.conf" ]]
if grep -Fq 'OPEN_CALLED' "$INVALID_ONLY_ROOT/output"; then
  echo "invalid sidecar must not create a config or open the editor." >&2
  exit 1
fi
rm -rf "$INVALID_ONLY_ROOT"
rm -rf "$EDITOR_ROOT"

DISCOVERY_PARENT="$LOCAL_TEST_ROOT/project"
DISCOVERY_REPO="$DISCOVERY_PARENT/repo"
DISCOVERY_EVIDENCE="$DISCOVERY_PARENT/測試報告"
DISCOVERY_CONFIG="$LOCAL_TEST_ROOT/discovery-roots.conf"
DISCOVERY_METADATA="$LOCAL_TEST_ROOT/discovery-targets.json"
mkdir -p "$DISCOVERY_REPO/frontend/src" "$DISCOVERY_REPO/integrations" "$DISCOVERY_EVIDENCE"
printf '%s\n' '{"name":"frontend"}' >"$DISCOVERY_REPO/frontend/package.json"
git init -q "$DISCOVERY_REPO"
DISCOVERY_REPO_CANONICAL="$(cd "$DISCOVERY_REPO" && pwd -P)"
DISCOVERY_EVIDENCE_CANONICAL="$(cd "$DISCOVERY_EVIDENCE" && pwd -P)"
DISCOVERY_OUTPUT="$(printf '%s\n確認匯入\n' "$DISCOVERY_PARENT" |
  MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$DISCOVERY_CONFIG" MCP_PROJECT_TARGETS_FILE="$DISCOVERY_METADATA" \
  bash -c 'source "$1"; discover_and_import_repos' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq 'module_hint: repo/frontend' <<<"$DISCOVERY_OUTPUT"
grep -Fq 'module_hint: repo/integrations' <<<"$DISCOVERY_OUTPUT"
grep -Fq "repo=$DISCOVERY_REPO_CANONICAL" "$DISCOVERY_CONFIG"
grep -Fq "=$DISCOVERY_EVIDENCE_CANONICAL" "$DISCOVERY_CONFIG"
grep -Fq '"kind": "evidence"' "$DISCOVERY_METADATA"

# A valid existing sidecar makes a later scan preserve existing ACTIVE roots
# while keeping a newly discovered child pending until an explicit approval.
DISCOVERY_NEW_REPO="$DISCOVERY_PARENT/new-repo"
mkdir -p "$DISCOVERY_NEW_REPO"
git init -q "$DISCOVERY_NEW_REPO"
printf '%s\n' '確認匯入' |
  MCP_ROOTS_FILE="$DISCOVERY_CONFIG" MCP_PROJECT_TARGETS_FILE="$DISCOVERY_METADATA" \
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$DISCOVERY_PARENT" "$DISCOVERY_CONFIG" "$DISCOVERY_METADATA" \
  >"$LOCAL_TEST_ROOT/valid-rescan-output.txt" 2>&1
if grep -Fq 'new-repo=' "$DISCOVERY_CONFIG"; then
  echo "a valid sidecar rescan must not auto-activate a new child." >&2
  exit 1
fi
grep -Fq '"display_name": "new-repo"' "$DISCOVERY_METADATA"
grep -Fq '"status": "PENDING"' "$DISCOVERY_METADATA"

# Removing a materialized alias must fence stale metadata: deleting the path
# must not resurrect its config entry, and recreating the path must require a
# fresh confirmation/materialization instead of inheriting ACTIVE metadata.
STALE_PARENT="$LOCAL_TEST_ROOT/stale-parent"
STALE_REPO="$STALE_PARENT/stale-repo"
STALE_CONFIG="$LOCAL_TEST_ROOT/stale-roots.conf"
STALE_METADATA="$LOCAL_TEST_ROOT/stale-targets.json"
mkdir -p "$STALE_REPO"
git init -q "$STALE_REPO"
printf '%s\n' '確認匯入' |
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$STALE_PARENT" "$STALE_CONFIG" "$STALE_METADATA" \
  >"$LOCAL_TEST_ROOT/stale-initial-output.txt" 2>&1
grep -Fq "$STALE_REPO" "$STALE_CONFIG"
grep -v -F "$STALE_REPO" "$STALE_CONFIG" >"$LOCAL_TEST_ROOT/stale-filtered.conf"
mv "$LOCAL_TEST_ROOT/stale-filtered.conf" "$STALE_CONFIG"
rm -rf "$STALE_REPO"
printf '%s\n' '確認匯入' |
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$STALE_PARENT" "$STALE_CONFIG" "$STALE_METADATA" \
  >"$LOCAL_TEST_ROOT/stale-deleted-output.txt" 2>&1
if grep -Fq "$STALE_REPO" "$STALE_CONFIG"; then
  echo "stale metadata must not re-add a deleted root." >&2
  exit 1
fi
mkdir -p "$STALE_REPO"
git init -q "$STALE_REPO"
printf '%s\n' '確認匯入' |
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$STALE_PARENT" "$STALE_CONFIG" "$STALE_METADATA" \
  >"$LOCAL_TEST_ROOT/stale-recreated-output.txt" 2>&1
if grep -Fq "$STALE_REPO" "$STALE_CONFIG"; then
  echo "recreated roots must not inherit ACTIVE metadata without a current alias." >&2
  exit 1
fi
grep -Fq '"status": "PENDING"' "$STALE_METADATA"

# A malformed/tampered sidecar must fail closed before the confirmation prompt
# and must not mutate either the roots config or the sidecar itself.
DISCOVERY_CONFIG_BEFORE="$LOCAL_TEST_ROOT/discovery-roots.before"
DISCOVERY_METADATA_BEFORE="$LOCAL_TEST_ROOT/discovery-targets.before"
cp "$DISCOVERY_CONFIG" "$DISCOVERY_CONFIG_BEFORE"
cp "$DISCOVERY_METADATA" "$DISCOVERY_METADATA_BEFORE"
printf 'not-json\n' >"$DISCOVERY_METADATA"
DISCOVERY_INVALID_NEW_REPO="$DISCOVERY_PARENT/invalid-new-repo"
mkdir -p "$DISCOVERY_INVALID_NEW_REPO"
git init -q "$DISCOVERY_INVALID_NEW_REPO"
set +e
printf '%s\n確認匯入\n' "$DISCOVERY_PARENT" |
  MCP_ROOTS_FILE="$DISCOVERY_CONFIG" MCP_PROJECT_TARGETS_FILE="$DISCOVERY_METADATA" \
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$DISCOVERY_PARENT" "$DISCOVERY_CONFIG" "$DISCOVERY_METADATA" \
  >"$LOCAL_TEST_ROOT/invalid-sidecar-output.txt" 2>&1
INVALID_SIDECAR_RC=$?
set -e
[[ "$INVALID_SIDECAR_RC" -eq 4 ]]
cmp -s "$DISCOVERY_CONFIG_BEFORE" "$DISCOVERY_CONFIG"
cmp -s <(printf 'not-json\n') "$DISCOVERY_METADATA"
if grep -Fq 'new-repo' "$DISCOVERY_CONFIG"; then
  echo "invalid sidecar must not auto-activate newly discovered children." >&2
  exit 1
fi
if grep -Fq 'invalid-new-repo' "$DISCOVERY_CONFIG"; then
  echo "invalid sidecar must not auto-activate newly discovered children." >&2
  exit 1
fi

echo "root entry menu contract test passed."
