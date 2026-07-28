#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"
CONFIG_PATH="${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}"
DEFAULT_TUNNEL_URL="https://mcp.foodiebro.tech/mcp"
HEALTH_URL="http://127.0.0.1:8787/health"

ensure_config() {
  if [[ ! -f "$CONFIG_PATH" ]]; then
    cat > "$CONFIG_PATH" <<EOF
# One repo per line: alias=/absolute/path
# Lines starting with # are ignored.

EOF
  fi
}

normalize_alias() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]/_/g; s/__*/_/g; s/^_//; s/_$//'
}

trim_line() {
  printf '%s' "$1" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'
}

strip_wrapping_quotes() {
  local value="$1"

  if [[ "$value" == \'*\' || "$value" == \"*\" ]]; then
    value="${value:1:${#value}-2}"
  fi

  printf '%s' "$value"
}

expand_home_path() {
  local repo_path="$1"
  if [[ "$repo_path" == "~/"* ]]; then
    printf '%s\n' "$HOME/${repo_path#~/}"
  elif [[ "$repo_path" == "~" ]]; then
    printf '%s\n' "$HOME"
  else
    printf '%s\n' "$repo_path"
  fi
}

canonicalize_repo_path() {
  local repo_path="$1"

  if [[ -d "$repo_path" ]]; then
    (cd "$repo_path" && pwd -P)
  else
    printf '%s\n' "$repo_path"
  fi
}

find_existing_repo_alias_by_path() {
  local repo_path="$1"
  local canonical_repo_path
  canonical_repo_path="$(canonicalize_repo_path "$repo_path")"

  while IFS= read -r raw_line; do
    local line
    local alias_name
    local existing_path

    line="$(trim_line "$raw_line")"
    if [[ -z "$line" || "$line" == \#* ]]; then
      continue
    fi

    alias_name="${line%%=*}"
    existing_path="${line#*=}"
    existing_path="$(strip_wrapping_quotes "$existing_path")"
    existing_path="$(expand_home_path "$existing_path")"

    if [[ "$(canonicalize_repo_path "$existing_path")" == "$canonical_repo_path" ]]; then
      printf '%s\n' "$alias_name"
      return 0
    fi
  done < "$CONFIG_PATH"

  return 1
}

next_available_alias() {
  local base_alias="$1"
  local candidate="$base_alias"
  local suffix=2

  while grep -Eq "^${candidate}=" "$CONFIG_PATH"; do
    candidate="${base_alias}_${suffix}"
    suffix=$((suffix + 1))
  done

  printf '%s\n' "$candidate"
}

ensure_runtime_dir() {
  mkdir -p "$RUNTIME_DIR"
}

print_header() {
  clear || true
  echo "========================================"
  echo "MCP 本機管理器"
  echo "========================================"
  echo "設定檔: $CONFIG_PATH"
  echo "固定網址: $DEFAULT_TUNNEL_URL"
  echo
}

load_roots() {
  ensure_config
  ROOT_ALIASES=()
  ROOT_PATHS=()

  while IFS= read -r raw_line; do
    local line
    line="$(trim_line "$raw_line")"
    if [[ -z "$line" || "$line" == \#* ]]; then
      continue
    fi

    local alias_name="${line%%=*}"
    local repo_path="${line#*=}"
    ROOT_ALIASES+=("$alias_name")
    ROOT_PATHS+=("$repo_path")
  done < "$CONFIG_PATH"
}

list_roots() {
  load_roots
  echo "目前 repo 清單："
  if [[ "${#ROOT_ALIASES[@]}" -eq 0 ]]; then
    echo "(空)"
  else
    local index
    for index in "${!ROOT_ALIASES[@]}"; do
      printf '%d. %s -> %s\n' "$((index + 1))" "${ROOT_ALIASES[$index]}" "${ROOT_PATHS[$index]}"
    done
  fi
  echo
}

append_repo_mapping() {
  local alias_name="$1"
  local repo_path="$2"
  local existing_alias

  if existing_alias="$(find_existing_repo_alias_by_path "$repo_path")"; then
    echo "Repo 已存在：$existing_alias -> $repo_path"
    return 1
  fi

  if grep -Eq "^${alias_name}=" "$CONFIG_PATH"; then
    echo "Alias 已存在：$alias_name"
    echo "請換一個 alias。"
    return 1
  fi

  printf '%s=%s\n' "$alias_name" "$repo_path" >> "$CONFIG_PATH"
  echo "已加入：$alias_name -> $repo_path"
}

collect_alias_for_path() {
  local repo_path="$1"
  local alias_input
  local alias_name

  read -r -p "請輸入 alias（留空自動產生）: " alias_input
  alias_input="$(trim_line "$alias_input")"

  if [[ -z "$alias_input" ]]; then
    alias_name="$(normalize_alias "$(basename "$repo_path")")"
    alias_name="$(next_available_alias "$alias_name")"
  else
    alias_name="$(normalize_alias "$alias_input")"
  fi

  if [[ -z "$alias_name" ]]; then
    echo "Alias 正規化後為空，請重新命名。"
    return 1
  fi

  append_repo_mapping "$alias_name" "$repo_path"
}

add_repo_from_path() {
  ensure_config

  local repo_path="$1"
  repo_path="$(trim_line "$repo_path")"
  repo_path="$(strip_wrapping_quotes "$repo_path")"
  repo_path="$(trim_line "$repo_path")"
  repo_path="$(expand_home_path "$repo_path")"

  if [[ -z "$repo_path" ]]; then
    echo "沒有輸入路徑。"
    return 1
  fi

  if [[ ! -d "$repo_path" ]]; then
    echo "路徑不存在：$repo_path"
    return 1
  fi

  collect_alias_for_path "$repo_path"
}

add_repo_from_clipboard() {
  if ! command -v pbpaste >/dev/null 2>&1; then
    echo "這台 Mac 無法使用 pbpaste。"
    return 1
  fi

  local repo_path
  repo_path="$(pbpaste)"
  repo_path="$(trim_line "$repo_path")"

  if [[ -z "$repo_path" ]]; then
    echo "剪貼簿是空的。先複製 repo 路徑再試一次。"
    return 1
  fi

  echo "剪貼簿路徑：$repo_path"
  add_repo_from_path "$repo_path"
}

add_repo_manually() {
  local repo_path
  read -r -p "請輸入 repo 路徑: " repo_path
  add_repo_from_path "$repo_path"
}

remove_repo() {
  ensure_config
  load_roots

  if [[ "${#ROOT_ALIASES[@]}" -eq 0 ]]; then
    echo "目前沒有任何 repo 可刪除。"
    return 0
  fi

  list_roots

  local target
  local alias_name
  read -r -p "請輸入要刪除的 alias 或編號: " target
  target="$(trim_line "$target")"

  if [[ -z "$target" ]]; then
    echo "沒有輸入內容。"
    return 1
  fi

  if [[ "$target" =~ ^[0-9]+$ ]]; then
    local index=$((target - 1))
    if (( index < 0 || index >= ${#ROOT_ALIASES[@]} )); then
      echo "編號不存在：$target"
      return 1
    fi
    alias_name="${ROOT_ALIASES[$index]}"
  else
    alias_name="$target"
    if ! grep -Eq "^${alias_name}=" "$CONFIG_PATH"; then
      echo "Alias 不存在：$alias_name"
      return 1
    fi
  fi

  local temp_file
  temp_file="$(mktemp)"
  awk -v alias_name="$alias_name" 'index($0, alias_name "=") == 1 { next } { print }' "$CONFIG_PATH" > "$temp_file"
  mv "$temp_file" "$CONFIG_PATH"

  echo "已刪除：$alias_name"
}

start_server() {
  ensure_config
  echo "正在啟動全部常用 repo..."
  (cd "$ROOT_DIR" && npm run roots:start:file)
}

tunnel_running() {
  tunnel_job_running
}

start_named_tunnel() {
  ensure_runtime_dir

  if tunnel_running; then
    echo "Named tunnel 已經在執行。"
    return 0
  fi

  echo "正在用 launchctl 啟動 named tunnel..."
  start_named_tunnel_job
  sleep 2
  echo "已送出 named tunnel 啟動。"
}

restart_named_tunnel() {
  echo "正在重啟 tunnel..."
  (cd "$ROOT_DIR" && ./scripts/stop-tunnel.sh >/dev/null 2>&1 || true)
  start_named_tunnel
}

start_server_and_tunnel() {
  echo "正在啟動固定網址模式..."
  (cd "$ROOT_DIR" && ./scripts/start-fixed-url.sh)
}

run_start_and_health_check() {
  local start_status=0

  start_server_and_tunnel || start_status=$?

  echo
  echo "1 已結束，現在自動執行 2：健康檢查"
  show_health_status || true

  return "$start_status"
}

run_repo_add_flow() {
  local add_command="$1"
  shift

  if "$add_command" "$@"; then
    echo
    echo "Repo 新增成功，現在自動執行 1，再自動執行 2。"
    run_start_and_health_check || true
  fi
}

stop_server_and_tunnel() {
  echo "正在停止 MCP server 與 tunnel..."
  (cd "$ROOT_DIR" && ./scripts/stop-tunnel.sh)
}

open_config_in_editor() {
  ensure_config
  open -a TextEdit "$CONFIG_PATH"
  echo "已用 TextEdit 打開設定檔。"
}

show_connector_url() {
  echo "固定 connector URL："
  echo "$DEFAULT_TUNNEL_URL"
}

switch_to_copied_repo_and_tunnel() {
  echo "正在使用剪貼簿路徑切換 root 並確保 tunnel 啟動..."
  (cd "$ROOT_DIR" && ./scripts/mcp-command.sh use-copied-repo)
}

show_health_status() {
  echo "健康檢查："
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    echo "- MCP localhost /health: OK"
    curl -fsS "$HEALTH_URL"
    echo
  else
    echo "- MCP localhost /health: 無法連線"
  fi

  if tunnel_running; then
    echo "- Named tunnel: 執行中"
  else
    echo "- Named tunnel: 未執行"
  fi
}

show_menu() {
  cat <<EOF
[常用]
1. 啟動固定網址（repo + tunnel）
2. 健康檢查
3. 顯示 connector URL
4. 用剪貼簿路徑切換 root 並啟動
5. 停止 MCP + tunnel
6. 重啟 tunnel

[Repo 管理]
7. 顯示目前 repo 清單
8. 從剪貼簿加入 repo
9. 手動輸入路徑加入 repo
10. 刪除 repo
11. 用 TextEdit 編輯設定檔

[進階]
12. 啟動全部常用 repo
13. 離開
EOF
}

pause_screen() {
  echo
  read -r -p "按 Enter 繼續..."
}

main() {
  ensure_config

  while true; do
    print_header
    show_menu
    echo
    read -r -p "請選擇 [1-13]: " choice
    case "$choice" in
      1)
        if start_server_and_tunnel; then
          :
        else
          echo
          echo "1 啟動失敗，現在自動執行 2：健康檢查"
          show_health_status || true
        fi
        ;;
      2)
        show_health_status || true
        ;;
      3)
        show_connector_url || true
        ;;
      4)
        switch_to_copied_repo_and_tunnel || true
        ;;
      5)
        stop_server_and_tunnel || true
        ;;
      6)
        restart_named_tunnel || true
        ;;
      7)
        list_roots || true
        ;;
      8)
        run_repo_add_flow add_repo_from_clipboard || true
        ;;
      9)
        run_repo_add_flow add_repo_manually || true
        ;;
      10)
        remove_repo || true
        ;;
      11)
        open_config_in_editor || true
        ;;
      12)
        start_server || true
        ;;
      13)
        exit 0
        ;;
      *)
        echo "無效選項。"
        ;;
    esac

    pause_screen
  done
}

if [[ "${MCP_ROOT_MANAGER_SOURCE_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
