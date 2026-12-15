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
grep -Fq '5. 新增 mcp-local Root（手動輸入；Repository／Evidence／Directory）' "$MENU"
grep -Fq '6. 新增 mcp-local Root（剪貼簿路徑；Repository／Evidence／Directory）' "$MENU"
grep -Fq '7. 移除 mcp-local repo' "$MENU"
grep -Fq '8. 編輯 mcp-roots.conf' "$MENU"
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
grep -Fq '請選擇 [1-10 / D1-D15]' "$MENU"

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

# Exercise the Finder entrypoint with a disposable managed installation.
# The fixture never starts a service or touches the user's LaunchAgents.
SUPPORT_ROOT="$LOCAL_TEST_ROOT/support"
LAUNCH_PLIST="$LOCAL_TEST_ROOT/launch-agent.plist"
python3 - "$SUPPORT_ROOT" "$LAUNCH_PLIST" <<'PY'
import hashlib, json, pathlib, plistlib, sys
root, plist = map(pathlib.Path, sys.argv[1:])
bundle_id = 'a' * 64
install = root / 'installations' / '8787' / bundle_id
manager = install / 'MCP Root Manager.command'
install.mkdir(parents=True)
manager.write_text('#!/bin/bash\nprintf "MANAGED_FIXTURE|%s|%s|%s\\n" "$MCP_ROOTS_FILE" "$MCP_PROJECT_TARGETS_FILE" "$1"\n')
manager.chmod(0o700)
manifest = {'bundle_id': bundle_id, 'files': [{'path': manager.name,
    'staged_sha256': hashlib.sha256(manager.read_bytes()).hexdigest(), 'staged_mode': 0o700}]}
(install / 'source-install-manifest.json').write_text(json.dumps(manifest))
supervisor = install / 'scripts/autostart-8787/supervise-8787.mjs'
plist.write_bytes(plistlib.dumps({'Label': 'tech.foodiebro.planloop.mcp-8787.autostart',
                                 'ProgramArguments': ['/usr/bin/node', str(supervisor)]}))
PY
MANAGED_OUTPUT="$(PLANLOOP_MCP_SUPPORT_ROOT="$SUPPORT_ROOT" PLANLOOP_8787_LAUNCH_AGENT_PLIST="$LAUNCH_PLIST" bash "$ENTRY" fixture-arg)"
grep -Fq "MANAGED_FIXTURE|$SUPPORT_ROOT/PlanLoop/components/planloop-mcp/mcp-roots.conf|$SUPPORT_ROOT/PlanLoop/components/planloop-mcp/mcp-project-targets.json|fixture-arg" <<<"$MANAGED_OUTPUT"
printf '\n# changed after manifest\n' >> "$SUPPORT_ROOT/installations/8787/$(printf '%064d' 0 | tr 0 a)/MCP Root Manager.command"
if PLANLOOP_MCP_SUPPORT_ROOT="$SUPPORT_ROOT" PLANLOOP_8787_LAUNCH_AGENT_PLIST="$LAUNCH_PLIST" bash "$ENTRY" >"$LOCAL_TEST_ROOT/tampered-output" 2>&1; then
  echo "a changed managed Root Manager must not run." >&2
  exit 1
fi
grep -Fq 'Root Manager 與安裝清單不一致' "$LOCAL_TEST_ROOT/tampered-output"
DEVELOPMENT_OUTPUT="$(printf '13\n' | PLANLOOP_ROOT_MANAGER_MODE=development MCP_ROOTS_FILE="$LOCAL_TEST_ROOT/dev-roots.conf" bash "$ENTRY")"
grep -Fq 'Root Manager development mode' <<<"$DEVELOPMENT_OUTPUT"

LOCAL_REPO="$LOCAL_TEST_ROOT/repo"
LOCAL_CONFIG="$LOCAL_TEST_ROOT/mcp-roots.conf"
LOCAL_OUTPUT="$LOCAL_TEST_ROOT/menu-output.txt"
mkdir -p "$LOCAL_REPO/src"
printf '%s\n' '{"name":"legacy-fixture"}' >"$LOCAL_REPO/package.json"
printf '5\n%s\nlegacy\nd\ny\n\n10\n1\nrenamed\n\n4\n\n7\nrenamed\n1\n\n13\n' "$LOCAL_REPO" |
  MCP_ROOTS_FILE="$LOCAL_CONFIG" bash "$MENU" >"$LOCAL_OUTPUT" 2>&1
grep -Fq "已加入：legacy -> $LOCAL_REPO" "$LOCAL_OUTPUT"
grep -Fq '已修改 alias：legacy -> renamed' "$LOCAL_OUTPUT"
grep -Fq "1. renamed -> $LOCAL_REPO" "$LOCAL_OUTPUT"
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
printf '5\n%s\n點了沒主程式平板測試報告\nd\ny\n\n13\n' "$UNICODE_ROOT" |
  MCP_ROOTS_FILE="$UNICODE_CONFIG" bash "$MENU" >"$UNICODE_OUTPUT" 2>&1
grep -Eq '輸入 alias 含有不支援字元，已自動產生 ASCII alias：repo_[0-9a-f]{10}' "$UNICODE_OUTPUT"
grep -Eq '^repo_[0-9a-f]{10}=' "$UNICODE_CONFIG"

UNICODE_BASENAME_CONFIG="$LOCAL_TEST_ROOT/unicode-basename-roots.conf"
UNICODE_BASENAME_OUTPUT="$LOCAL_TEST_ROOT/unicode-basename-output.txt"
UNICODE_BASENAME_ROOT="$LOCAL_TEST_ROOT/另一個測試報告"
mkdir -p "$UNICODE_BASENAME_ROOT/src"
printf '%s\n' '{"name":"unicode-basename-fixture"}' >"$UNICODE_BASENAME_ROOT/package.json"
printf '5\n%s\n\nd\ny\n\n13\n' "$UNICODE_BASENAME_ROOT" |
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
