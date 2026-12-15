#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH:-/usr/bin:/bin}"
source "$ROOT_DIR/scripts/runtime-common.sh"

LOCAL_LAUNCHER="$ROOT_DIR/scripts/start-mcp-local.sh"
FORMAL_MANAGER="$ROOT_DIR/scripts/manage-mcp-roots.sh"
LOCAL_HOST="127.0.0.1"
LOCAL_PORT="$LEGACY_LOCAL_PORT"
LOCAL_HEALTH_URL="http://${LOCAL_HOST}:${LOCAL_PORT}/health"

# mcp-local is published only as mcp.foodiebro.tech.  Keep the menu's
# ordinary option 1 on the same Cloudflare Access lane after a restart; an
# omitted environment must never silently downgrade 8787 to bearer or
# unauthenticated mode.  The launcher derives non-secret routing/verification
# values from the access identity binding; the signed Access assertion is
# supplied by Cloudflare per request.
LOCAL_AUTH_MODE="cloudflare_access"
LOCAL_OAUTH_SCOPES="openid profile"

# Load the formal manager's functions without entering its second-level menu.
# The .command-compatible 1-10 choices start/manage the temporary local 8787 lane,
# while D1-D13 expose the complete formal Desktop 8888 manager.
MCP_ROOT_MANAGER_SOURCE_ONLY=1
source "$FORMAL_MANAGER"
unset MCP_ROOT_MANAGER_SOURCE_ONLY

print_entry_header() {
  cat <<'EOF'
============================================
MCP Root Manager
============================================
本機 temporary 與 Desktop formal runtime 分開管理：
- mcp-local：127.0.0.1:8787（legacy local readonly）
- Desktop managed：127.0.0.1:8888（Cloud authority / descriptor）
EOF
}

show_entry_menu() {
  cat <<'EOF'

[Temporary mcp-local / 8787]
1. 啟動 mcp-local temporary local readonly (8787)
   （啟動前會檢查已刪除 repo，逐筆詢問是否移除 local mapping）
2. mcp-local localhost 健康檢查 (8787)
3. 顯示 mcp-local connector URL
4. 顯示 mcp-local repo 清單
5. 新增 mcp-local Root（手動輸入；Repository／Evidence／Directory）
6. 新增 mcp-local Root（剪貼簿路徑；Repository／Evidence／Directory）
7. 移除 mcp-local repo
8. 編輯 mcp-roots.conf
9. 清空 mcp-local repo 清單
10. 修改 mcp-local repo alias

[Server / Health — Desktop managed / 8888]
D1. 啟動 Desktop managed MCP server（server-only / local 8888）
D2. localhost 健康與 runtime identity
D3. 顯示 connector URL
D4. public connector readonly health
D5. 停止 local MCP server（不停止 tunnel）

[Declaration / Authority]
D6. 顯示 Desktop 已宣告 Repo（不顯示本機 path）
D7. 透過 Desktop 新增／更新 declaration
D8. 驗證 filesystem identity 與 revision materialization
D9. 驗證 managed mapping + local approval ledger
D10. 停用 declaration 狀態
D11. 顯示 Web GPT list／resolve／read E2E 指引
D12. 一次清空 legacy local repo 清單（不刪資料夾／不動 Cloud）
D13. 離開（`13` 也可作為相容快捷鍵）
D14. 選擇父資料夾，一次掃描匯入 local repo／confirmed evidence（unknown 僅預覽）
D15. 管理單檔 Codex config.toml 遮蔽診斷授權
EOF
}

pause_entry_screen() {
  echo
  read -r -p "按 Enter 返回主選單..." || true
}

collect_missing_local_roots() {
  ensure_config
  load_roots

  MISSING_ROOT_ALIASES=()
  MISSING_ROOT_PATHS=()

  local index
  local repo_path
  for index in "${!ROOT_ALIASES[@]}"; do
    repo_path="$(strip_wrapping_quotes "${ROOT_PATHS[$index]}")"
    repo_path="$(expand_home_path "$repo_path")"
    if [[ ! -d "$repo_path" ]]; then
      MISSING_ROOT_ALIASES+=("${ROOT_ALIASES[$index]}")
      MISSING_ROOT_PATHS+=("$repo_path")
    fi
  done
}

confirm_and_remove_missing_local_roots() {
  collect_missing_local_roots

  if (( ${#MISSING_ROOT_ALIASES[@]} == 0 )); then
    return 0
  fi

  echo "偵測到以下 local repo 路徑已不存在："
  local index
  for index in "${!MISSING_ROOT_ALIASES[@]}"; do
    printf '  - %s -> %s\n' "${MISSING_ROOT_ALIASES[$index]}" "${MISSING_ROOT_PATHS[$index]}"
  done
  echo "以下確認只會移除 local mapping／project target；不會刪除硬碟資料夾，也不會修改 Desktop／Cloud declaration。"

  local confirmation
  local normalized_confirmation
  local removed_count=0
  for index in "${!MISSING_ROOT_ALIASES[@]}"; do
    read -r -p "要移除 ${MISSING_ROOT_ALIASES[$index]} 的 local mapping 嗎？[y/N] " confirmation || confirmation=""
    normalized_confirmation="$(printf '%s' "$confirmation" | tr '[:upper:]' '[:lower:]')"
    normalized_confirmation="$(trim_line "$normalized_confirmation")"
    case "$normalized_confirmation" in
      y|yes|是|確認|確認刪除)
        if remove_repo_alias "${MISSING_ROOT_ALIASES[$index]}"; then
          removed_count=$((removed_count + 1))
        else
          echo "移除 ${MISSING_ROOT_ALIASES[$index]} 失敗；mapping 已保留。" >&2
        fi
        ;;
      *)
        echo "已保留 ${MISSING_ROOT_ALIASES[$index]}。"
        ;;
    esac
  done

  collect_missing_local_roots
  if (( ${#MISSING_ROOT_ALIASES[@]} > 0 )); then
    echo "仍有 ${#MISSING_ROOT_ALIASES[@]} 筆不存在的 local mapping；為避免啟動後進入 PROJECT_TARGETS_INVALID，這次不啟動 8787。"
    return 1
  fi

  echo "已移除 ${removed_count} 筆不存在的 local mapping；準備啟動 8787。"
  return 0
}

start_local_runtime() {
  MCP_LOCAL_AUTH_MODE="$LOCAL_AUTH_MODE" \
  MCP_OAUTH_SCOPES="$LOCAL_OAUTH_SCOPES" \
    bash "$LOCAL_LAUNCHER"
}

start_local() {
  if ! confirm_and_remove_missing_local_roots; then
    return 1
  fi
  start_local_runtime
}

show_local_health() {
  echo "mcp-local endpoint: http://${LOCAL_HOST}:${LOCAL_PORT}/mcp"
  echo "mcp-local health: $LOCAL_HEALTH_URL"
  if command -v curl >/dev/null 2>&1 && curl -fsS "$LOCAL_HEALTH_URL"; then
    echo
    echo "mcp-local health: OK"
  else
    echo "mcp-local health: 無法連線（請先選 1 啟動）"
    return 1
  fi
}

main() {
  while true; do
    print_entry_header
    show_entry_menu
    if ! read -r -p "請選擇 [1-10 / D1-D15]（另有 D14 掃描匯入）: " choice; then
      exit 0
    fi
    case "$choice" in
      1)
        start_local || true
        pause_entry_screen
        ;;
      2)
        show_local_health || true
        pause_entry_screen
        ;;
      3)
        echo "mcp-local endpoint: http://${LOCAL_HOST}:${LOCAL_PORT}/mcp"
        echo "mcp-local health: $LOCAL_HEALTH_URL"
        pause_entry_screen
        ;;
      4)
        list_roots || true
        pause_entry_screen
        ;;
      5)
        run_repo_add_flow add_repo_manually || true
        pause_entry_screen
        ;;
      6)
        run_repo_add_flow add_repo_from_clipboard || true
        pause_entry_screen
        ;;
      7)
        remove_repo || true
        pause_entry_screen
        ;;
      8)
        open_config_in_editor || true
        pause_entry_screen
        ;;
      9)
        remove_all_repos || true
        pause_entry_screen
        ;;
      10)
        rename_repo_alias || true
        pause_entry_screen
        ;;
      D1|d1)
        if start_server_only; then
          :
        else
          echo
          echo "D1 啟動失敗；可回主選單後手動選 D2：健康檢查"
        fi
        pause_entry_screen
        ;;
      D2|d2)
        show_health_status || true
        pause_entry_screen
        ;;
      D3|d3)
        show_connector_url || true
        pause_entry_screen
        ;;
      D4|d4)
        show_public_health || true
        pause_entry_screen
        ;;
      D5|d5)
        stop_server_only || true
        pause_entry_screen
        ;;
      D6|d6)
        list_managed_declarations || true
        pause_entry_screen
        ;;
      D7|d7)
        show_declaration_guidance || true
        pause_entry_screen
        ;;
      D8|d8)
        verify_filesystem_identities || true
        pause_entry_screen
        ;;
      D9|d9)
        verify_managed_authority_files || true
        pause_entry_screen
        ;;
      D10|d10)
        show_deactivation_pending || true
        pause_entry_screen
        ;;
      D11|d11)
        show_web_gpt_e2e_guidance || true
        show_d11_runtime_readback || true
        pause_entry_screen
        ;;
      D12|d12)
        remove_all_repos || true
        pause_entry_screen
        ;;
      D13|d13|13)
        exit 0
        ;;
      D14|d14|14)
        discover_and_import_repos || true
        pause_entry_screen
        ;;
      D15|d15|15)
        manage_codex_config_diagnostics || true
        pause_entry_screen
        ;;
      *)
        echo "無效選項。"
        pause_entry_screen
        ;;
    esac
  done
}

if [[ "${MCP_ROOT_ENTRY_MENU_SOURCE_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
