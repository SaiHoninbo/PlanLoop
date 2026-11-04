#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"
CONFIG_PATH="${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}"
DESKTOP_RUNTIME_DIR="${PLANLOOP_DESKTOP_RUNTIME_DIR:-$HOME/Library/Application Support/PlanLoop Desktop/runtime}"
DESKTOP_RUNTIME_DESCRIPTOR="${PLANLOOP_DESKTOP_RUNTIME_DESCRIPTOR:-$DESKTOP_RUNTIME_DIR/managed-mcp-runtime.json}"
MAPPINGS_PATH="${MCP_DEVICE_REPO_MAPPINGS_FILE:-$DESKTOP_RUNTIME_DIR/device-repo-mappings.json}"
APPROVALS_PATH="${MCP_LOCAL_ROOT_APPROVALS_FILE:-$DESKTOP_RUNTIME_DIR/local-root-approvals.json}"
START_FIXED_URL_SCRIPT="${PLANLOOP_START_FIXED_URL_SCRIPT:-$ROOT_DIR/scripts/start-fixed-url.sh}"
DEFAULT_TUNNEL_URL="https://mcp.foodiebro.tech/mcp"
HEALTH_URL="http://127.0.0.1:$MANAGED_RUNTIME_PORT/health"
STATUS_URL="http://127.0.0.1:$MANAGED_RUNTIME_PORT/status"
EXPECTED_SERVER_BINARY="$ROOT_DIR/dist/index.js"
ROOT_MUTATION_SCRIPT="$ROOT_DIR/scripts/mutate-mcp-roots.mjs"
ROOT_STATUS_SCRIPT="$ROOT_DIR/scripts/list-mcp-roots.mjs"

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

fallback_alias_for_value() {
  local seed="$1"
  local digest

  if command -v shasum >/dev/null 2>&1; then
    digest="$(printf '%s' "$seed" | shasum -a 256 | awk '{print substr($1, 1, 10)}')"
  else
    digest="$(printf '%s' "$seed" | cksum | awk '{print $1}')"
  fi

  printf 'repo_%s\n' "$digest"
}

ensure_runtime_dir() {
  mkdir -p "$RUNTIME_DIR"
}

print_header() {
  clear || true
  echo "========================================"
  echo "MCP Repo Declaration / Authority Manager"
  echo "========================================"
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
  ensure_config
  local node_bin
  node_bin="$(find_node_bin)"
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local listing
  if ! listing="$("$node_bin" "$ROOT_STATUS_SCRIPT" "$CONFIG_PATH" "$metadata_path" 2>&1)"; then
    echo "Root 清單驗證失敗；設定或 Metadata 不可用。"
    printf '%s\n' "$listing"
    return 1
  fi
  echo "目前 mcp-local Root 清單（每列重新驗證 filesystem identity）："
  local index=0
  printf '%s\n' "$listing" | while IFS=$'\t' read -r alias_name root_type root_path status read_capability git_capability validation; do
    case "$alias_name" in
      ROOT_LIST=*|ROOT_AUDIT=*) printf '%s\n' "$alias_name" ;;
      "(empty)") echo "(空)" ;;
      "") ;;
      *) index=$((index + 1)); printf '%d. %s -> %s [type=%s status=%s read=%s git=%s last_validation=%s]\n' \
        "$index" "$alias_name" "$root_path" "$root_type" "$status" "$read_capability" "$git_capability" "$validation" ;;
    esac
  done
  echo
}

append_repo_mapping() {
  local alias_name="$1"
  local repo_path="$2"
  local root_type="$3"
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

  local node_bin
  node_bin="$(find_node_bin)"
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local mutation_output
  local mutation_status
  set +e
  mutation_output="$(MCP_ROOT_ALIAS="$alias_name" "$node_bin" "$ROOT_MUTATION_SCRIPT" add "$repo_path" "$CONFIG_PATH" "$metadata_path" "--root-type=$root_type" --confirm-root 2>&1)"
  mutation_status=$?
  set -e
  if [[ -n "$mutation_output" ]]; then
    printf '%s\n' "$mutation_output"
  fi
  if [[ "$mutation_status" -eq 0 ]]; then
    run_local_root_smoke "$alias_name" "$repo_path" "$metadata_path" || true
    return 0
  fi
  if grep -Eq 'SAME_REPO_WORKTREE|SAME_LOGICAL_REPO' <<<"$mutation_output"; then
    local confirmation
    read -r -p "要建立第二個 ACTIVE checkout 嗎？[y/N] " confirmation || confirmation=""
    confirmation="$(printf '%s' "$confirmation" | tr '[:upper:]' '[:lower:]')"
    confirmation="$(trim_line "$confirmation")"
    if [[ "$confirmation" == "y" ]]; then
      MCP_ROOT_ALIAS="$alias_name" "$node_bin" "$ROOT_MUTATION_SCRIPT" add "$repo_path" "$CONFIG_PATH" "$metadata_path" "--root-type=$root_type" --confirm-root --confirm-identity-duplicate
      run_local_root_smoke "$alias_name" "$repo_path" "$metadata_path" || true
      return $?
    fi
    echo "已取消建立第二個 ACTIVE checkout。"
  fi
  return "$mutation_status"
}

run_local_root_smoke() {
  local alias_name="$1"
  local root_path="$2"
  local metadata_path="$3"
  local smoke_script="$ROOT_DIR/dist/rootManagerSmoke.js"
  if [[ ! -f "$smoke_script" ]]; then
    echo "LOCAL_TOOL_SMOKE=NOT_BUILT（目前只確認設定重新讀回；需由新 Build 提供 smoke runner）"
    return 0
  fi
  set +e
  MCP_ROOTS_FILE="$CONFIG_PATH" MCP_PROJECT_TARGETS_FILE="$metadata_path" \
    node "$smoke_script" "$alias_name" "$root_path" "$metadata_path"
  local smoke_status=$?
  set -e
  if [[ "$smoke_status" -ne 0 ]]; then
    echo "Root mapping 保留；請依 smoke 結果檢查此來源。"
  fi
  return 0
}

collect_alias_for_path() {
  local repo_path="$1"
  local root_type="$2"
  local alias_input
  local alias_name

  read -r -p "請輸入 alias（留空自動產生）: " alias_input
  alias_input="$(trim_line "$alias_input")"

  if [[ -z "$alias_input" ]]; then
    alias_name="$(normalize_alias "$(basename "$repo_path")")"
    if [[ -z "$alias_name" ]]; then
      alias_name="$(fallback_alias_for_value "$repo_path")"
      echo "資料夾名稱含有不支援字元，已自動產生 ASCII alias：$alias_name"
    fi
    alias_name="$(next_available_alias "$alias_name")"
  else
    alias_name="$(normalize_alias "$alias_input")"
    if [[ -z "$alias_name" ]]; then
      alias_name="$(fallback_alias_for_value "${repo_path}|${alias_input}")"
      echo "輸入 alias 含有不支援字元，已自動產生 ASCII alias：$alias_name"
      alias_name="$(next_available_alias "$alias_name")"
    fi
  fi

  append_repo_mapping "$alias_name" "$repo_path" "$root_type"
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

  local node_bin
  node_bin="$(find_node_bin)"
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local inspection
  if ! inspection="$("$node_bin" "$ROOT_MUTATION_SCRIPT" inspect "$repo_path" "$CONFIG_PATH" "$metadata_path" 2>&1)"; then
    printf '%s\n' "$inspection"
    return 1
  fi
  local canonical_path git_capability root_type confirmation
  canonical_path="$(printf '%s' "$inspection" | "$node_bin" -e 'let s=""; process.stdin.on("data",x=>s+=x).on("end",()=>process.stdout.write(JSON.parse(s).canonical_path))')"
  git_capability="$(printf '%s' "$inspection" | "$node_bin" -e 'let s=""; process.stdin.on("data",x=>s+=x).on("end",()=>process.stdout.write(JSON.parse(s).git_capability))')"
  printf '%s\n' "$inspection" | "$node_bin" -e '
    let s=""; process.stdin.on("data",x=>s+=x).on("end",()=>{
      const p=JSON.parse(s);
      console.log(`Canonical path: ${p.canonical_path}`);
      console.log(`Git capability: ${p.git_capability}`);
      console.log(`HEAD: ${p.head ?? "NOT_APPLICABLE"}`);
      console.log(`Branch: ${p.branch ?? "NOT_APPLICABLE"}`);
      console.log(`Git remote identity: ${p.git_capability === "AVAILABLE" ? (p.git_remote_status === "AVAILABLE" ? (p.remote_identity_proven ? "PROVEN" : "NOT_CONFIGURED") : "UNKNOWN") : "NOT_APPLICABLE"}`);
      console.log(`Git status: ${p.git_status}`);
      console.log(`Worktree relation: ${p.worktree_relation}`);
    });
  '
  if [[ "$git_capability" == "AVAILABLE" ]]; then
    root_type="repository"
  else
    local type_choice
    read -r -p "此路徑不是 Git Repo。請選擇授權類型 [E]VIDENCE / [D]IRECTORY（其他輸入取消）: " type_choice || type_choice=""
    type_choice="$(printf '%s' "$type_choice" | tr '[:upper:]' '[:lower:]')"
    case "$type_choice" in
      e) root_type="evidence" ;;
      d) root_type="directory" ;;
      *) echo "已取消；沒有變更設定。"; return 1 ;;
    esac
  fi
  local root_type_display
  root_type_display="$(printf '%s' "$root_type" | tr '[:lower:]' '[:upper:]')"
  printf '將只授權這個精確路徑：%s\nRoot Type: %s\n' "$canonical_path" "$root_type_display"
  read -r -p "確認新增此 Root？[y/N] " confirmation || confirmation=""
  confirmation="$(printf '%s' "$confirmation" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  if [[ "$confirmation" != "y" && "$confirmation" != "yes" ]]; then
    echo "已取消；沒有變更設定。"
    return 1
  fi
  collect_alias_for_path "$canonical_path" "$root_type"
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

# Discover direct children (and one bounded nested level) below a single
# selected project folder. The parent is only a discovery boundary: it is
# never written to mcp-roots.conf and therefore never becomes a read root.
discover_and_import_repos() {
  local parent_path
  read -r -p "請輸入專案父資料夾（只設定一次）: " parent_path
  parent_path="$(trim_line "$(strip_wrapping_quotes "$parent_path")")"
  parent_path="$(expand_home_path "$parent_path")"
  if [[ -z "$parent_path" || ! -d "$parent_path" ]]; then
    echo "父資料夾不存在：$parent_path"
    return 1
  fi
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local node_bin
  node_bin="$(find_node_bin)"
  "$node_bin" "$ROOT_DIR/scripts/discover-mcp-projects.mjs" "$parent_path" "$CONFIG_PATH" "$metadata_path"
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

  local node_bin
  node_bin="$(find_node_bin)"
  remove_repo_alias "$alias_name" "$node_bin"
}

remove_repo_alias() {
  local alias_name="$1"
  local node_bin="${2:-}"

  if [[ -z "$alias_name" ]]; then
    echo "沒有提供要刪除的 alias。" >&2
    return 1
  fi

  if [[ -z "$node_bin" ]]; then
    node_bin="$(find_node_bin)"
  fi

  "$node_bin" "$ROOT_MUTATION_SCRIPT" remove "$alias_name" "$CONFIG_PATH" "${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
}

rename_repo_alias() {
  ensure_config
  load_roots

  if [[ "${#ROOT_ALIASES[@]}" -eq 0 ]]; then
    echo "目前沒有任何 repo 可修改 alias。"
    return 0
  fi

  list_roots

  local target
  local alias_name
  read -r -p "請輸入要修改 alias 的項目或編號: " target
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
    local alias_found=1
    local existing_index
    for existing_index in "${!ROOT_ALIASES[@]}"; do
      if [[ "${ROOT_ALIASES[$existing_index]}" == "$target" ]]; then
        alias_name="${ROOT_ALIASES[$existing_index]}"
        alias_found=0
        break
      fi
    done
    if (( alias_found != 0 )); then
      echo "Alias 不存在：$alias_name"
      return 1
    fi
  fi

  local new_alias
  read -r -p "請輸入新的 alias: " new_alias
  new_alias="$(trim_line "$new_alias")"
  if [[ -z "$new_alias" ]]; then
    echo "沒有輸入新的 alias。"
    return 1
  fi

  local node_bin
  node_bin="$(find_node_bin)"
  "$node_bin" "$ROOT_MUTATION_SCRIPT" rename "$alias_name" "$new_alias" "$CONFIG_PATH" "${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
}

remove_all_repos() {
  if [[ ! -f "$CONFIG_PATH" ]]; then
    echo "Legacy local compatibility repo 清單不存在，沒有任何項目可清空。"
    return 0
  fi

  load_roots
  if [[ "${#ROOT_ALIASES[@]}" -eq 0 ]]; then
    echo "Legacy local compatibility repo 清單目前是空的。"
    return 0
  fi

  list_roots
  echo "注意：這只會清空 legacy local compatibility mapping。"
  echo "不會刪除硬碟上的 Git repo／資料夾，也不會停用或修改 Desktop／Cloud authority。"

  local confirmation
  read -r -p "請輸入「全部刪除」確認: " confirmation
  confirmation="$(trim_line "$confirmation")"
  if [[ "$confirmation" != "全部刪除" ]]; then
    echo "已取消，legacy repo 清單沒有變更。"
    return 0
  fi

  local node_bin
  node_bin="$(find_node_bin)"
  "$node_bin" "$ROOT_MUTATION_SCRIPT" remove-all "$CONFIG_PATH" "${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
}

load_desktop_runtime_bridge() {
  local node_bin
  local bridge_output
  local control_plane_url
  local endpoint_identity
  local mappings_file
  local approvals_file
  node_bin="$(find_node_bin)"
  if [[ ! -f "$DESKTOP_RUNTIME_DESCRIPTOR" || -L "$DESKTOP_RUNTIME_DESCRIPTOR" ]]; then
    echo "Desktop managed runtime descriptor 尚未 materialize：$DESKTOP_RUNTIME_DESCRIPTOR" >&2
    return 1
  fi
  if ! bridge_output="$($node_bin - "$DESKTOP_RUNTIME_DESCRIPTOR" "$DESKTOP_RUNTIME_DIR" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [descriptorPath, runtimeDir] = process.argv.slice(2);
const expected = {
  endpointIdentityFile: path.join(runtimeDir, "endpoint-identity"),
  mappingsFile: path.join(runtimeDir, "device-repo-mappings.json"),
  approvalsFile: path.join(runtimeDir, "local-root-approvals.json"),
};
function privateRegular(file) {
  const stat = fs.lstatSync(file);
  return stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0;
}
if (!privateRegular(descriptorPath)) process.exit(2);
const descriptor = JSON.parse(fs.readFileSync(descriptorPath, "utf8"));
const keys = Object.keys(descriptor).sort().join(",");
const expectedKeys = ["accessExchangeMode", "approvalsFile", "controlPlaneURL", "endpointIdentityFile", "mappingsFile", "port", "requireRepoProvenance", "schemaVersion"].sort().join(",");
let controlPlane;
try { controlPlane = new URL(descriptor.controlPlaneURL); } catch { process.exit(3); }
if (keys !== expectedKeys || descriptor.schemaVersion !== 1 || descriptor.accessExchangeMode !== true ||
    descriptor.requireRepoProvenance !== true || descriptor.port !== 8888 ||
    controlPlane.protocol !== "https:" || !controlPlane.hostname || controlPlane.username || controlPlane.password ||
    controlPlane.search || controlPlane.hash || (controlPlane.pathname !== "" && controlPlane.pathname !== "/") ||
    descriptor.controlPlaneURL !== controlPlane.origin) process.exit(3);
for (const [key, file] of Object.entries(expected)) {
  if (descriptor[key] !== file || !privateRegular(file)) process.exit(4);
}
const endpoint = fs.readFileSync(expected.endpointIdentityFile, "utf8").trim();
if (!/^[A-Za-z0-9_-]{16,256}$/.test(endpoint)) process.exit(5);
for (const [file, arrayKey] of [[expected.mappingsFile, "mappings"], [expected.approvalsFile, "approvals"]]) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed[arrayKey])) process.exit(6);
}
process.stdout.write([descriptor.controlPlaneURL, endpoint, expected.mappingsFile, expected.approvalsFile].join("\t"));
NODE
)"; then
    echo "Desktop managed runtime descriptor 驗證失敗；拒絕啟動 managed ${MANAGED_RUNTIME_PORT}。" >&2
    return 1
  fi
  IFS=$'\t' read -r control_plane_url endpoint_identity mappings_file approvals_file <<< "$bridge_output"
  export MCP_ACCESS_EXCHANGE_MODE=true
  export MCP_REQUIRE_REPO_PROVENANCE=true
  export MCP_CONTROL_PLANE_URL="$control_plane_url"
  export MCP_ENDPOINT_IDENTITY="$endpoint_identity"
  export MCP_DEVICE_REPO_MAPPINGS_FILE="$mappings_file"
  export MCP_LOCAL_ROOT_APPROVALS_FILE="$approvals_file"
  MAPPINGS_PATH="$mappings_file"
  APPROVALS_PATH="$approvals_file"
}

start_server_only() {
  echo "正在啟動 Desktop managed MCP server（local ${MANAGED_RUNTIME_PORT}；不讀取或變更 tunnel/token）..."
  load_desktop_runtime_bridge || return 1
  (cd "$ROOT_DIR" && bash "$START_FIXED_URL_SCRIPT")
}

run_start_and_health_check() {
  local start_status=0

  start_server_only || start_status=$?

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
    echo "Repo 已加入 legacy local compatibility 設定；這不是 public managed authority。"
    echo "請改用 Desktop 的『加入本地 repo』完成 identity、branch 與 DeviceRepositoryLocation 宣告。"
    echo "不會自動啟動 fixed-url 或 tunnel，避免讓未宣告 Repo 看起來已可供 Web GPT 使用。"
  fi
}

stop_server_only() {
  echo "正在停止 local MCP server；既有 tunnel 保持不變..."
  stop_launchctl_job "$SERVER_LAUNCHD_LABEL" "$SERVER_PID_FILE" "MCP server"
}

view_root_config() {
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local node_bin
  node_bin="$(find_node_bin)"
  local sidecar_state
  sidecar_state="$($node_bin --input-type=module -e 'const mod=await import(process.argv[1]); const result=mod.loadSidecar(process.argv[2]); process.stdout.write(result.state)' "$ROOT_DIR/scripts/mcp-root-materialization.mjs" "$metadata_path" 2>/dev/null || printf INVALID)"
  if [[ "$sidecar_state" == "VALID" ]]; then
    echo "mcp-project-targets.json 為 VALID；mcp-roots.conf 僅供唯讀檢視，新增或移除請使用 Root Manager 的明確確認流程。"
  fi
  if [[ "$sidecar_state" == "INVALID" ]]; then
    echo "project target metadata sidecar invalid；唯讀檢視已停止，請先修復 sidecar。" >&2
    return 1
  fi
  if [[ ! -f "$CONFIG_PATH" ]]; then
    echo "mcp-roots.conf 尚不存在；沒有建立或修改設定。新增來源請使用選項 5／6。"
    return 0
  fi
  echo "mcp-roots.conf 唯讀預覽："
  cat "$CONFIG_PATH"
  echo "新增／移除操作必須使用選項 5／6／7，以記錄明確 Root Type 與稽核事件。"
  list_roots
  manage_codex_config_diagnostics
}

manage_codex_config_diagnostics() {
  local node_bin
  node_bin="$(find_node_bin)"
  local binding_path="${MCP_CODEX_CONFIG_DIAGNOSTICS_FILE:-$(dirname "$CONFIG_PATH")/mcp-codex-config-diagnostics.json}"
  local metadata_path="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
  local helper="$ROOT_DIR/scripts/manage-codex-config-diagnostics.mjs"
  local answer

  if [[ -e "$binding_path" ]]; then
    echo "目前有一筆單檔、遮蔽後 Codex config.toml 診斷授權；不會讀取或顯示原始設定值。"
    read -r -p "要撤銷這筆檔案授權嗎？[y/N] " answer || answer=""
    answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    if [[ "$answer" == "y" || "$answer" == "yes" ]]; then
      "$node_bin" "$helper" revoke "$binding_path" "$CONFIG_PATH" "$metadata_path"
    else
      echo "已保留現有單檔診斷授權。"
    fi
    return 0
  fi

  local inspection
  if ! inspection="$("$node_bin" "$helper" inspect 2>/dev/null)"; then
    echo "CODEX_CONFIG_DIAGNOSTICS=UNAVAILABLE（未找到正確路徑下的普通 config.toml；沒有任何讀取授權）"
    return 0
  fi
  local canonical_path byte_length
  canonical_path="$(printf '%s' "$inspection" | "$node_bin" -e 'let s="";process.stdin.on("data",x=>s+=x).on("end",()=>process.stdout.write(JSON.parse(s).canonicalPath))')"
  byte_length="$(printf '%s' "$inspection" | "$node_bin" -e 'let s="";process.stdin.on("data",x=>s+=x).on("end",()=>process.stdout.write(String(JSON.parse(s).byteLength)))')"
  printf '單檔授權範圍：%s\n大小：%s bytes\n只會回傳 allowlist 設定是否存在與數量；所有 TOML 值與原始內容均不輸出。\n' "$canonical_path" "$byte_length"
  read -r -p "要授權 MCP 8787 對這個精確檔案提供遮蔽診斷嗎？[y/N] " answer || answer=""
  answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  if [[ "$answer" != "y" && "$answer" != "yes" ]]; then
    echo "已取消；Codex 設定檔仍不可讀。"
    return 0
  fi
  "$node_bin" "$helper" grant "$binding_path" "$CONFIG_PATH" "$metadata_path" "$canonical_path"
}

show_connector_url() {
  echo "固定 connector URL："
  echo "$DEFAULT_TUNNEL_URL"
}

show_declaration_guidance() {
  echo "請在 PlanLoop Desktop 使用已驗證的加入／更新 Repo 流程。"
  echo "Root Manager 不接受 path 字串作為 authority，也不切換 global root。"
}

show_deactivation_pending() {
  echo "停用 declaration：UNAVAILABLE / PENDING SEPARATE AUTHENTICATED OPERATION"
  echo "目前沒有安全的 authenticated deactivation API；本工具不會刪除本機設定來假裝停用 Cloud authority。"
}

list_managed_declarations() {
  if [[ -z "$MAPPINGS_PATH" || ! -f "$MAPPINGS_PATH" ]]; then
    echo "Managed declaration projection 尚未 materialize。"
    return 1
  fi
  node - "$MAPPINGS_PATH" <<'NODE'
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (input?.schemaVersion !== 1 || !Array.isArray(input.mappings)) process.exit(2);
for (const item of input.mappings) {
  const alias = typeof item?.alias === "string" ? item.alias : "<invalid>";
  const status = typeof item?.status === "string" ? item.status : "INVALID";
  const locationRevision = Number.isInteger(item?.locationRevision) ? item.locationRevision : "?";
  const registryRevision = Number.isInteger(item?.registryRevision) ? item.registryRevision : "?";
  process.stdout.write(`${alias}: ${status} locationRevision=${locationRevision} registryRevision=${registryRevision}\n`);
}
NODE
}

verify_filesystem_identities() {
  if [[ -z "$MAPPINGS_PATH" || ! -f "$MAPPINGS_PATH" ]]; then
    echo "Managed declaration projection 尚未 materialize。"
    return 1
  fi
  node - "$MAPPINGS_PATH" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
let failed = false;
for (const item of input?.mappings ?? []) {
  let verdict = "FAIL";
  try {
    const real = fs.realpathSync(item.absolutePath);
    const stat = fs.statSync(real, { bigint: true });
    const digest = crypto.createHash("sha256").update(real).digest("hex");
    verdict = item.status === "ACTIVE" &&
      digest === String(item.canonicalRepoPathHash).toLowerCase() &&
      stat.dev.toString() === item.filesystemDeviceId &&
      stat.ino.toString() === item.filesystemInode
      ? "PASS"
      : "FAIL";
  } catch {}
  process.stdout.write(`${item.alias}: filesystem_identity=${verdict}\n`);
  if (verdict !== "PASS") failed = true;
}
if (failed) process.exit(3);
NODE
}

verify_managed_authority_files() {
  if [[ -z "$MAPPINGS_PATH" || ! -f "$MAPPINGS_PATH" ]]; then
    echo "Managed mapping: MISSING"
    return 1
  fi
  if [[ -z "$APPROVALS_PATH" || ! -f "$APPROVALS_PATH" ]]; then
    echo "Local approval ledger: MISSING"
    return 1
  fi
  echo "Managed mapping + local approval ledger: PRESENT"
  verify_filesystem_identities
}

show_public_health() {
  echo "Public connector readonly health："
  if curl -fsS "https://mcp.foodiebro.tech/health" >/dev/null 2>&1; then
    echo "- public /health: OK"
  else
    echo "- public /health: UNAVAILABLE"
    return 1
  fi
}

show_web_gpt_e2e_guidance() {
  echo "Web GPT E2E 必須在 connector 的 authenticated session 內執行："
  echo "list_repositories → resolve_repository(alias) → request-scoped read_file/search_text。"
  echo "本機 manager 不持有 Cloud credential，也不會偽造這項驗證。"
}

show_d11_runtime_readback() {
  echo "D11 local runtime readback（唯讀；不代表 Web GPT adoption）："
  local status_json
  status_json="$(curl -fsS "$STATUS_URL" 2>/dev/null)" || {
    echo "- MCP localhost /status: 無法連線（不將其分類為 host stale）"
    return 1
  }

  STATUS_JSON="$status_json" node <<'NODE'
const payload = JSON.parse(process.env.STATUS_JSON ?? "{}");
const surface = payload.tool_surface?.descriptor_fingerprint ?? {};
const diagnosis = payload.runtime_diagnosis ?? {};
const safe = (value, fallback = "NOT_OBSERVABLE") => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : fallback;
const digest = typeof surface.digest === "string" && /^[a-f0-9]{64}$/.test(surface.digest) ? surface.digest : "NOT_OBSERVABLE";
const rawCount = surface.tool_count ?? surface.toolCount;
const count = Number.isInteger(rawCount) ? rawCount : "NOT_OBSERVABLE";
const state = ["ABSENT", "VALID", "INVALID"].includes(diagnosis.project_targets_state) ? diagnosis.project_targets_state : "NOT_OBSERVABLE";
const host = diagnosis.host_observation === "NOT_OBSERVABLE" ? diagnosis.host_observation : "NOT_OBSERVABLE";
console.log(`- tool surface: algorithm=${safe(surface.algorithm)} digest=${digest} tool_count=${count}`);
console.log(`- D11: algorithm=${safe(diagnosis.d11_algorithm)} host_observation=${host} project_targets=${state}`);
console.log("- no local paths, schemas, credentials, or Web GPT adoption claim emitted");
NODE
}

verify_runtime_identity() {
  local status_json
  status_json="$(curl -fsS "$STATUS_URL")" || {
    echo "- MCP localhost /status: 無法連線"
    return 1
  }

  if ! STATUS_JSON="$status_json" node <<'NODE'
const payload = JSON.parse(process.env.STATUS_JSON ?? "{}");
const profile = payload.active_profile ?? {};
if (payload.mode !== "controlled_readonly") {
  throw new Error(`mode=${payload.mode ?? "<missing>"}`);
}
if (!Number.isInteger(Number(profile.root_count)) || Number(profile.root_count) !== 1) {
  throw new Error(`root_count=${profile.root_count ?? "<missing>"}`);
}
NODE
  then
    echo "- MCP runtime identity: status 不是 managed controlled_readonly 或不是單一 bootstrap root"
    return 1
  fi

  local launchd_info
  launchd_info="$(launchctl print "gui/$(id -u)/$SERVER_LAUNCHD_LABEL" 2>/dev/null)" || {
    echo "- MCP launchd identity: 無法連線"
    return 1
  }

  if ! grep -Fq -- "$EXPECTED_SERVER_BINARY" <<< "$launchd_info" ||
    ! grep -Fq -- $'--port\n\t\t'"$MANAGED_RUNTIME_PORT" <<< "$launchd_info"; then
    echo "- MCP runtime identity: 不符合 managed $MANAGED_RUNTIME_PORT runtime"
    return 1
  fi

  echo "- MCP runtime identity: controlled_readonly / device-declared roots"
  return 0
}

show_health_status() {
  local health_status=1
  echo "健康檢查："
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    health_status=0
    echo "- MCP localhost /health: OK"
    curl -fsS "$HEALTH_URL"
    echo
    if ! verify_runtime_identity; then
      echo "- MCP identity: FAIL（拒絕把其他 listener 的 HTTP 200 當作成功）"
      return 1
    fi
  else
    echo "- MCP localhost /health: 無法連線"
  fi

  echo "- Tunnel lifecycle: independently managed / not inspected or changed"

  return "$health_status"
}

show_menu() {
  cat <<EOF
[Server / Health]
1. 啟動 Desktop managed MCP server（server-only / local ${MANAGED_RUNTIME_PORT}）
2. localhost 健康與 runtime identity
3. 顯示 connector URL
4. public connector readonly health
5. 停止 local MCP server（不停止 tunnel）

[Declaration / Authority]
6. 顯示 Desktop 已宣告 Repo（不顯示本機 path）
7. 透過 Desktop 新增／更新 declaration
8. 驗證 filesystem identity 與 revision materialization
9. 驗證 managed mapping + local approval ledger
10. 停用 declaration 狀態
11. 顯示 Web GPT list／resolve／read E2E 指引
12. 一次清空 legacy local repo 清單（不刪資料夾／不動 Cloud）
13. 離開
EOF
}

pause_screen() {
  echo
  read -r -p "按 Enter 繼續..."
}

main() {
  while true; do
    print_header
    show_menu
    echo
    read -r -p "請選擇 [1-13]: " choice
    case "$choice" in
      1)
        if start_server_only; then
          :
        else
          echo
          echo "1 啟動失敗；可回主選單後手動選 2：健康檢查"
        fi
        ;;
      2)
        show_health_status || true
        ;;
      3)
        show_connector_url || true
        ;;
      4)
        show_public_health || true
        ;;
      5)
        stop_server_only || true
        ;;
      6)
        list_managed_declarations || true
        ;;
      7)
        show_declaration_guidance || true
        ;;
      8)
        verify_filesystem_identities || true
        ;;
      9)
        verify_managed_authority_files || true
        ;;
      10)
        show_deactivation_pending || true
        ;;
      11)
        show_web_gpt_e2e_guidance || true
        ;;
      12)
        remove_all_repos || true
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
