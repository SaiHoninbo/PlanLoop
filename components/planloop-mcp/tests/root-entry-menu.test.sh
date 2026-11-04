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
grep -Fq '啟動前會檢查已刪除 repo，逐筆詢問是否移除 local mapping' "$MENU"
grep -Fq '4. 顯示 mcp-local repo 清單' "$MENU"
grep -Fq '5. 新增 mcp-local Root（手動輸入；Repo／Evidence／Directory）' "$MENU"
grep -Fq '6. 新增 mcp-local Root（剪貼簿路徑；Repo／Evidence／Directory）' "$MENU"
grep -Fq '7. 移除 mcp-local repo' "$MENU"
grep -Fq '8. 唯讀檢視 Root 設定／管理單檔 Codex 遮蔽診斷' "$MENU"
grep -Fq '9. 清空 mcp-local repo 清單' "$MENU"
grep -Fq '10. 修改 mcp-local repo alias' "$MENU"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8888）' "$MENU"
grep -Fq 'manage-mcp-roots.sh' "$MENU"
grep -Fq '請先選 1 啟動' "$MENU"
grep -Fq '要建立第二個 ACTIVE checkout 嗎？[y/N]' "$SOURCE_ROOT/scripts/manage-mcp-roots.sh"
if grep -Fq '輸入「確認第二個 ACTIVE」' "$SOURCE_ROOT/scripts/manage-mcp-roots.sh"; then
  echo "duplicate checkout confirmation should use y/n instead of a long phrase." >&2
  exit 1
fi
if grep -Fq '請先選 L1 啟動' "$MENU"; then
  echo "local health guidance must point to the numeric local option 1." >&2
  exit 1
fi

MENU_OUTPUT="$(printf '13\n' | bash "$MENU" 2>&1 || true)"
grep -Fq 'mcp-local：127.0.0.1:8787' <<<"$MENU_OUTPUT"
grep -Fq 'Desktop managed：127.0.0.1:8888' <<<"$MENU_OUTPUT"
grep -Fq '1. 啟動 mcp-local temporary local readonly (8787)' <<<"$MENU_OUTPUT"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8888）' <<<"$MENU_OUTPUT"
grep -Fq 'D13. 離開' <<<"$MENU_OUTPUT"
grep -Fq '請選擇 [1-10 / D1-D14]' "$MENU"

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

 D11_OUTPUT="$(MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; curl() { printf "%s" '\''{"tool_surface":{"descriptor_fingerprint":{"algorithm":"PLANLOOP_MCP_TOOL_SURFACE_V1","digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","tool_count":20}},"runtime_diagnosis":{"d11_algorithm":"PLANLOOP_MCP_D11_DIAGNOSTICS_V1","host_observation":"NOT_OBSERVABLE","project_targets_state":"VALID"}}'\''; }; show_d11_runtime_readback' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" 2>&1)"
grep -Fq 'tool surface: algorithm=PLANLOOP_MCP_TOOL_SURFACE_V1' <<<"$D11_OUTPUT"
  grep -Fq 'tool_count=20' <<<"$D11_OUTPUT"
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
LOCAL_REPO_CANONICAL="$(cd "$LOCAL_REPO" && pwd -P)"
printf '5\n%s\nd\ny\nlegacy\n\n10\n1\nrenamed\n\n4\n\n7\nrenamed\n1\n\n13\n' "$LOCAL_REPO" |
  MCP_ROOTS_FILE="$LOCAL_CONFIG" bash "$MENU" >"$LOCAL_OUTPUT" 2>&1
grep -Fq "已加入：legacy -> ${LOCAL_REPO_CANONICAL}（DIRECTORY）" "$LOCAL_OUTPUT"
grep -Fq '已修改 alias：legacy -> renamed' "$LOCAL_OUTPUT"
grep -Fq "1. renamed -> $LOCAL_REPO_CANONICAL [type=DIRECTORY status=ACTIVE read=AVAILABLE git=NOT_APPLICABLE last_validation=PASS]" "$LOCAL_OUTPUT"
grep -Fq 'ROOT_AUDIT=VALID count=2 last_action=ROOT_RENAME' "$LOCAL_OUTPUT"
grep -Fq 'LOCAL_TOOL_SMOKE=PASS list_dir=PASS read_file=PASS search_text=PASS' "$LOCAL_OUTPUT"
grep -Fq '已刪除 legacy local compatibility 設定：renamed' "$LOCAL_OUTPUT"
if [[ -f "$LOCAL_CONFIG" ]] && grep -Ev '^[[:space:]]*(#|$)' "$LOCAL_CONFIG" | grep -q .; then
  echo "local menu add/remove flow must leave the mapping empty after removal." >&2
  exit 1
fi

# Non-ASCII aliases and basenames must not abort add. The persisted protocol
# remains ASCII-only, so the interactive flow should materialize a deterministic
# repo_<digest> fallback instead of returning an empty alias.
UNICODE_ROOT="$LOCAL_TEST_ROOT/測試報告"
UNICODE_CONFIG="$LOCAL_TEST_ROOT/unicode-roots.conf"
UNICODE_OUTPUT="$LOCAL_TEST_ROOT/unicode-output.txt"
mkdir -p "$UNICODE_ROOT"
printf '%s\n' '{"name":"unicode-fixture"}' >"$UNICODE_ROOT/package.json"
printf '5\n%s\ne\ny\n點了沒主程式平板測試報告\n\n13\n' "$UNICODE_ROOT" |
  MCP_ROOTS_FILE="$UNICODE_CONFIG" bash "$MENU" >"$UNICODE_OUTPUT" 2>&1
grep -Eq '輸入 alias 含有不支援字元，已自動產生 ASCII alias：repo_[0-9a-f]{10}' "$UNICODE_OUTPUT"
grep -Eq '^repo_[0-9a-f]{10}=' "$UNICODE_CONFIG"

UNICODE_BASENAME_CONFIG="$LOCAL_TEST_ROOT/unicode-basename-roots.conf"
UNICODE_BASENAME_OUTPUT="$LOCAL_TEST_ROOT/unicode-basename-output.txt"
UNICODE_BASENAME_ROOT="$LOCAL_TEST_ROOT/另一個測試報告"
mkdir -p "$UNICODE_BASENAME_ROOT/src"
printf '%s\n' '{"name":"unicode-basename-fixture"}' >"$UNICODE_BASENAME_ROOT/package.json"
printf '5\n%s\ne\ny\n\n\n13\n' "$UNICODE_BASENAME_ROOT" |
  MCP_ROOTS_FILE="$UNICODE_BASENAME_CONFIG" bash "$MENU" >"$UNICODE_BASENAME_OUTPUT" 2>&1
grep -Eq '資料夾名稱含有不支援字元，已自動產生 ASCII alias：repo_[0-9a-f]{10}' "$UNICODE_BASENAME_OUTPUT"
grep -Eq '^repo_[0-9a-f]{10}=' "$UNICODE_BASENAME_CONFIG"

# Option 1 must detect deleted local repo paths before startup and ask whether
# to remove only the stale mapping. Declining keeps the mapping and blocks
# startup; accepting removes the mapping atomically and allows startup.
STALE_CONFIG="$LOCAL_TEST_ROOT/stale-start-roots.conf"
STALE_MISSING="$LOCAL_TEST_ROOT/deleted-repo"
STALE_LIVE="$LOCAL_TEST_ROOT/live-repo"
mkdir -p "$STALE_LIVE"
printf 'deleted=%s\nlive=%s\n' "$STALE_MISSING" "$STALE_LIVE" >"$STALE_CONFIG"

STALE_DECLINE_OUTPUT="$(printf 'n\n' |
  MCP_ROOTS_FILE="$STALE_CONFIG" MCP_ROOT_ENTRY_MENU_SOURCE_ONLY=1 \
  bash -c 'source "$1"; start_local_runtime() { echo LOCAL_STARTED; }; start_local' bash "$MENU" 2>&1 || true)"
grep -Fq '偵測到以下 local repo 路徑已不存在' <<<"$STALE_DECLINE_OUTPUT"
grep -Fq '仍有 1 筆不存在的 local mapping' <<<"$STALE_DECLINE_OUTPUT"
if grep -Fq 'LOCAL_STARTED' <<<"$STALE_DECLINE_OUTPUT"; then
  echo "declining stale repo cleanup must block option 1 startup." >&2
  exit 1
fi
grep -Fq "deleted=$STALE_MISSING" "$STALE_CONFIG"

STALE_ACCEPT_OUTPUT="$(printf '是\n' |
  MCP_ROOTS_FILE="$STALE_CONFIG" MCP_ROOT_ENTRY_MENU_SOURCE_ONLY=1 \
  bash -c 'source "$1"; start_local_runtime() { echo LOCAL_STARTED; }; start_local' bash "$MENU" 2>&1)"
grep -Fq '已移除 1 筆不存在的 local mapping；準備啟動 8787。' <<<"$STALE_ACCEPT_OUTPUT"
grep -Fq 'LOCAL_STARTED' <<<"$STALE_ACCEPT_OUTPUT"
if grep -Fq "deleted=$STALE_MISSING" "$STALE_CONFIG"; then
  echo "accepting stale repo cleanup must remove the mapping." >&2
  exit 1
fi
grep -Fq "live=$STALE_LIVE" "$STALE_CONFIG"
if [[ ! -d "$STALE_LIVE" ]]; then
  echo "stale repo cleanup must not remove the live repo directory." >&2
  exit 1
fi

# Option 8 is a read-only config preview. It never creates a config, launches
# an editor, or bypasses the explicit root type and audit mutation flow.
EDITOR_ROOT="$(mktemp -d)"
EDITOR_CONFIG="$EDITOR_ROOT/mcp-roots.conf"
EDITOR_METADATA="$EDITOR_ROOT/mcp-project-targets.json"
EDITOR_ABSENT_OUTPUT="$(MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" CODEX_HOME="$EDITOR_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq '尚不存在' <<<"$EDITOR_ABSENT_OUTPUT"
[[ ! -f "$EDITOR_METADATA" ]]
[[ ! -f "$EDITOR_CONFIG" ]]
mkdir -p "$EDITOR_ROOT/codex-home"
printf '[model]\nmodel = "MOCK_CODEX_CONFIG_SECRET_SENTINEL"\n' >"$EDITOR_ROOT/codex-home/config.toml"
printf '# roots stay read-only here\n' >"$EDITOR_CONFIG"
printf '%s\n' '{"schemaVersion":1,"targets":[]}' >"$EDITOR_METADATA"
EDITOR_CONFIG_BEFORE="$(shasum -a 256 "$EDITOR_CONFIG" | awk '{print $1}')"
EDITOR_VALID_OUTPUT="$(printf 'n\n' | MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" CODEX_HOME="$EDITOR_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq '唯讀預覽' <<<"$EDITOR_VALID_OUTPUT"
grep -Fq '# roots stay read-only here' <<<"$EDITOR_VALID_OUTPUT"
if grep -Fq 'OPEN_CALLED' <<<"$EDITOR_VALID_OUTPUT"; then
  echo "read-only config preview unexpectedly launched an editor." >&2
  exit 1
fi
if grep -Fq 'MOCK_CODEX_CONFIG_SECRET_SENTINEL' <<<"$EDITOR_VALID_OUTPUT"; then
  echo "Root Manager authorization preview unexpectedly read raw Codex settings." >&2
  exit 1
fi
[[ "$(shasum -a 256 "$EDITOR_CONFIG" | awk '{print $1}')" == "$EDITOR_CONFIG_BEFORE" ]]
EDITOR_BINDING="$EDITOR_ROOT/mcp-codex-config-diagnostics.json"
[[ ! -f "$EDITOR_BINDING" ]]
EDITOR_GRANT_OUTPUT="$(printf 'y\n' | MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" CODEX_HOME="$EDITOR_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq 'CODEX_CONFIG_DIAGNOSTICS=AUTHORIZED_MASKED_ONLY' <<<"$EDITOR_GRANT_OUTPUT"
[[ -f "$EDITOR_BINDING" ]]
if grep -Fq 'MOCK_CODEX_CONFIG_SECRET_SENTINEL' <<<"$EDITOR_GRANT_OUTPUT"; then
  echo "Root Manager diagnostic grant exposed raw Codex config bytes." >&2
  exit 1
fi
EDITOR_REVOKE_OUTPUT="$(printf 'y\n' | MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" CODEX_HOME="$EDITOR_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh")"
grep -Fq 'CODEX_CONFIG_DIAGNOSTICS=REVOKED' <<<"$EDITOR_REVOKE_OUTPUT"
[[ ! -e "$EDITOR_BINDING" ]]
printf '%s\n' 'not-json' >"$EDITOR_METADATA"
set +e
EDITOR_INVALID_OUTPUT="$(MCP_ROOTS_FILE="$EDITOR_CONFIG" MCP_PROJECT_TARGETS_FILE="$EDITOR_METADATA" CODEX_HOME="$EDITOR_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" 2>&1)"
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
MCP_ROOTS_FILE="$INVALID_ONLY_ROOT/mcp-roots.conf" MCP_PROJECT_TARGETS_FILE="$INVALID_ONLY_ROOT/mcp-project-targets.json" CODEX_HOME="$INVALID_ONLY_ROOT/codex-home" MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c 'source "$1"; open() { echo OPEN_CALLED; }; view_root_config' bash "$SOURCE_ROOT/scripts/manage-mcp-roots.sh" >"$INVALID_ONLY_ROOT/output" 2>&1
INVALID_ONLY_RC=$?
set -e
[[ "$INVALID_ONLY_RC" -eq 1 ]]
[[ ! -f "$INVALID_ONLY_ROOT/mcp-roots.conf" ]]
if grep -Fq 'OPEN_CALLED' "$INVALID_ONLY_ROOT/output"; then
  echo "invalid sidecar must not create a config or launch an editor." >&2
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
