#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-common.sh"

CONFIG_PATH="${MCP_ROOTS_FILE:-$ROOT_DIR/mcp-roots.conf}"
PROJECT_TARGETS_PATH="${MCP_PROJECT_TARGETS_FILE:-$(dirname "$CONFIG_PATH")/mcp-project-targets.json}"
ROOTS_REGISTRY_PATH="${PLANLOOP_8787_ROOTS_CONFIG:-$CONFIG_PATH}"
ROOT_GATE_SCRIPT="$ROOT_DIR/scripts/autostart-8787/check-roots.mjs"
REPOSITORY_ROOTS_PATH="$RUNTIME_DIR/launch-repository-roots.conf"
# HOST is the socket bind address. ALLOWED_HOSTS only validates the HTTP Host
# header; it does not widen the listener or publish DNS. Keep this distinction
# explicit so a named tunnel may address the loopback-only runtime safely.
LOCAL_HOST="127.0.0.1"
LOCAL_ALLOWED_HOSTS="127.0.0.1,localhost,[::1],mcp.foodiebro.tech"
LOCAL_PORT="${LEGACY_LOCAL_PORT:-8787}"
LOCAL_AUTH_REQUIRED="${MCP_LOCAL_AUTH_REQUIRED:-false}"
LOCAL_AUTH_MODE="${MCP_LOCAL_AUTH_MODE:-}"
LOCAL_PM_CLOUD_ORIGIN="${MCP_LOCAL_PM_CLOUD_ORIGIN:-https://planloop-cloud.up.railway.app}"

prepare_local_auth() {
  case "$LOCAL_AUTH_REQUIRED" in
    true|false) ;;
    *)
      echo "MCP_LOCAL_AUTH_REQUIRED must be true or false." >&2
      return 1
      ;;
  esac

  case "$LOCAL_AUTH_MODE" in
    ""|bearer)
      ;;
    cloudflare_access)
      if ! apply_access_identity_binding; then
        return 1
      fi
      if [[ "$LOCAL_AUTH_REQUIRED" == "true" || -n "${MCP_LOCAL_AUTH_TOKEN:-}" || -n "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" ]]; then
        echo "Cloudflare Access mode cannot be combined with MCP_LOCAL_AUTH_REQUIRED or a local bearer token." >&2
        return 1
      fi
      if [[ -z "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN:-}" || -z "${MCP_CLOUDFLARE_ACCESS_AUDIENCE:-}" || -z "${MCP_PUBLIC_ORIGIN:-}" ]]; then
        echo "Cloudflare Access mode requires MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN, MCP_CLOUDFLARE_ACCESS_AUDIENCE, and MCP_PUBLIC_ORIGIN." >&2
        return 1
      fi
      local pm_node_bin
      pm_node_bin="$(find_node_bin)"
      if ! "$pm_node_bin" -e 'const u = new URL(process.argv[1]); if (u.protocol !== "https:" || !u.hostname || u.username || u.password || u.pathname !== "/" || u.search || u.hash || process.argv[1] !== u.origin) process.exit(1)' "$LOCAL_PM_CLOUD_ORIGIN"; then
        echo "MCP_LOCAL_PM_CLOUD_ORIGIN must be a credential-free HTTPS origin." >&2
        return 1
      fi
      MCP_LOCAL_PM_CLOUD_ORIGIN="$LOCAL_PM_CLOUD_ORIGIN"
      export MCP_LOCAL_AUTH_MODE MCP_LOCAL_PM_CLOUD_ORIGIN
      echo "mcp-local Cloudflare Access Managed OAuth mode enabled; origin assertions will be verified on 8787"
      return 0
      ;;
    *)
      echo "MCP_LOCAL_AUTH_MODE must be bearer or cloudflare_access." >&2
      return 1
      ;;
  esac

  if [[ -n "${MCP_LOCAL_AUTH_TOKEN:-}" ]]; then
    echo "mcp-local does not accept MCP_LOCAL_AUTH_TOKEN through the launch script; use an owner-only MCP_LOCAL_AUTH_TOKEN_FILE instead." >&2
    return 1
  fi

  local token_file="${MCP_LOCAL_AUTH_TOKEN_FILE:-}"
  # Once the launcher has generated the default token, treat its presence as
  # the persisted local-security choice. This prevents an ordinary menu
  # restart from silently downgrading 8787 just because the caller omitted
  # MCP_LOCAL_AUTH_REQUIRED on the next invocation.
  if [[ -z "$token_file" && -f "$RUNTIME_DIR/mcp-local-auth-token" ]]; then
    token_file="$RUNTIME_DIR/mcp-local-auth-token"
  fi
  if [[ "$LOCAL_AUTH_REQUIRED" != "true" && -z "$token_file" ]]; then
    return 0
  fi

  if [[ -z "$token_file" ]]; then
    token_file="$RUNTIME_DIR/mcp-local-auth-token"
  fi
  if [[ "$token_file" != /* ]]; then
    echo "MCP_LOCAL_AUTH_TOKEN_FILE must be an absolute path." >&2
    return 1
  fi

  mkdir -p "$(dirname "$token_file")"
  if [[ ! -e "$token_file" ]]; then
    local temporary_file="${token_file}.tmp.$$"
    local node_bin
    node_bin="$(find_node_bin)"
    umask 077
    if ! "$node_bin" -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url") + "\n")' > "$temporary_file"; then
      rm -f "$temporary_file"
      echo "Unable to generate the mcp-local bearer token." >&2
      return 1
    fi
    chmod 600 "$temporary_file"
    if [[ -e "$token_file" ]]; then
      rm -f "$temporary_file"
    else
      mv "$temporary_file" "$token_file"
    fi
  fi

  if [[ ! -f "$token_file" || -L "$token_file" ]]; then
    echo "MCP_LOCAL_AUTH_TOKEN_FILE must point to a regular, non-symlink file." >&2
    return 1
  fi

  MCP_LOCAL_AUTH_TOKEN_FILE="$token_file"
  export MCP_LOCAL_AUTH_TOKEN_FILE
  echo "mcp-local bearer guard enabled; token file is owner-only at $token_file"
}

config_has_mappings() {
  [[ -f "$CONFIG_PATH" ]] && grep -Eq '^[[:space:]]*[^#[:space:]][^=]*=[^=].*$' "$CONFIG_PATH"
}

prepare_repository_roots() {
  if [[ ! -f "$ROOT_GATE_SCRIPT" ]]; then
    echo "Missing all-Root Checker; refusing to start 8787 without the approved Root Gate." >&2
    return 1
  fi
  if [[ -L "$RUNTIME_DIR" ]]; then
    echo "mcp-local runtime state path is a symlink; refusing to write the validated Runtime Root projection." >&2
    return 1
  fi
  local node_bin projection temporary_path
  if ! node_bin="$(find_node_bin)"; then return 1; fi
  if ! projection="$(MCP_ROOTS_FILE="$ROOTS_REGISTRY_PATH" MCP_PROJECT_TARGETS_FILE="$PROJECT_TARGETS_PATH" \
    "$node_bin" "$ROOT_GATE_SCRIPT" --format runtime-roots)"; then
    echo "All-Root Identity Gate failed; the Root Registry was not changed and 8787 was not started." >&2
    return 1
  fi
  if [[ -z "$projection" ]]; then
    echo "All-Root Identity Gate returned no readable Roots; 8787 was not started." >&2
    return 1
  fi
  mkdir -p "$RUNTIME_DIR"
  chmod 700 "$RUNTIME_DIR"
  temporary_path="${REPOSITORY_ROOTS_PATH}.tmp.$$"
  printf '%s\n' "$projection" > "$temporary_path"
  chmod 600 "$temporary_path"
  mv -f "$temporary_path" "$REPOSITORY_ROOTS_PATH"
  CONFIG_PATH="$REPOSITORY_ROOTS_PATH"
}

if ! config_has_mappings; then
  if [[ ! -t 0 ]]; then
    echo "mcp-local 尚未設定 repo mapping：$CONFIG_PATH" >&2
    echo "請先建立 alias=/absolute/path 設定；互動式 .command 會在首次啟動時提示輸入。" >&2
    exit 1
  fi

  echo "mcp-local 尚未設定 repo；先建立 temporary legacy mapping。"
  if ! MCP_ROOTS_FILE="$CONFIG_PATH" MCP_ROOT_MANAGER_SOURCE_ONLY=1 \
    bash -c 'source "$1"; add_repo_manually' bash "$ROOT_DIR/scripts/manage-mcp-roots.sh"; then
    echo "mcp-local repo mapping 建立失敗。" >&2
    exit 1
  fi
fi

if ! config_has_mappings; then
  echo "mcp-local 的 repo mapping 仍為空：$CONFIG_PATH" >&2
  exit 1
fi

if ! prepare_repository_roots; then
  exit 78
fi

prepare_local_auth

echo "啟動 mcp-local temporary local readonly runtime：http://$LOCAL_HOST:$LOCAL_PORT/mcp"
echo "此入口不使用 Desktop descriptor／Cloud authority，且固定只綁定 loopback。"

declare -a LOCAL_ENV=(
  "PORT=$LOCAL_PORT"
  "HOST=$LOCAL_HOST"
  "ALLOWED_HOSTS=$LOCAL_ALLOWED_HOSTS"
  "MCP_ROOTS_FILE=$CONFIG_PATH"
  "MCP_PROJECT_TARGETS_FILE=$PROJECT_TARGETS_PATH"
)
# The public mcp.foodiebro.tech connector negotiates the modern MCP wire
# protocol.  Enable that lane only for this explicit 8787 launcher; the
# generic runtime keeps the modern gate closed unless a caller opts in.
LOCAL_ENV+=("PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true")
if [[ -n "${PLANLOOP_MCP_TRACE_PATH:-}" ]]; then
  expected_trace_path="$RUNTIME_DIR/mcp-trace.jsonl"
  [[ "$LOCAL_PORT" == "$LEGACY_LOCAL_PORT" && "$PLANLOOP_MCP_TRACE_PATH" == "$expected_trace_path" ]] || {
    echo "PLANLOOP_MCP_TRACE_PATH must match the managed 8787 runtime trace file." >&2
    exit 1
  }
  LOCAL_ENV+=("PLANLOOP_MCP_TRACE_PATH=$expected_trace_path")
fi
if [[ -n "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" ]]; then
  LOCAL_ENV+=("MCP_LOCAL_AUTH_TOKEN_FILE=$MCP_LOCAL_AUTH_TOKEN_FILE")
fi
if [[ -n "${MCP_LOCAL_AUTH_MODE:-}" ]]; then
  LOCAL_ENV+=("MCP_LOCAL_AUTH_MODE=$MCP_LOCAL_AUTH_MODE")
fi
if [[ -n "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN:-}" ]]; then
  LOCAL_ENV+=("MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN=$MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN")
fi
if [[ -n "${MCP_CLOUDFLARE_ACCESS_AUDIENCE:-}" ]]; then
  LOCAL_ENV+=("MCP_CLOUDFLARE_ACCESS_AUDIENCE=$MCP_CLOUDFLARE_ACCESS_AUDIENCE")
fi
if [[ -n "${MCP_PUBLIC_ORIGIN:-}" ]]; then
  LOCAL_ENV+=("MCP_PUBLIC_ORIGIN=$MCP_PUBLIC_ORIGIN")
fi
if [[ -n "${MCP_OAUTH_SCOPES:-}" ]]; then
  LOCAL_ENV+=("MCP_OAUTH_SCOPES=$MCP_OAUTH_SCOPES")
fi
if [[ "${MCP_LOCAL_AUTH_MODE:-}" == "cloudflare_access" ]]; then
  LOCAL_ENV+=("MCP_LOCAL_PM_CLOUD_ORIGIN=$MCP_LOCAL_PM_CLOUD_ORIGIN")
fi

env \
  -u MCP_ACCESS_EXCHANGE_MODE \
  -u MCP_CONTROLLED_MODE \
  -u MCP_CONTROL_PLANE_URL \
  -u MCP_DEVICE_REPO_MAPPINGS_FILE \
  -u MCP_ENDPOINT_IDENTITY \
  -u MCP_LOCAL_ROOT_APPROVALS_FILE \
  -u MCP_REQUIRE_REPO_PROVENANCE \
  -u MCP_ROOTS \
  "${LOCAL_ENV[@]}" \
  bash "$ROOT_DIR/scripts/start-multi-root-from-file.sh" "$CONFIG_PATH"

if [[ "${PLANLOOP_MCP_LOCAL_START_TUNNEL:-false}" == "true" ]]; then
  echo "8787 Tunnel 只能由獨立 Root-Gated cloudflared LaunchAgent 啟動；mcp-local launcher 不會直接啟動 Connector。" >&2
  exit 78
fi

echo "8787 Tunnel lifecycle is independently managed by the Root-Gated cloudflared LaunchAgent."

echo "mcp-local local endpoint: http://$LOCAL_HOST:$LOCAL_PORT/mcp"
echo "mcp-local health: http://$LOCAL_HOST:$LOCAL_PORT/health"
