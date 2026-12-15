#!/bin/bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SUPPORT_ROOT="${PLANLOOP_MCP_SUPPORT_ROOT:-$HOME/Library/Application Support/PlanLoopMCP}"
APP_SUPPORT_CHECKOUT="$APP_SUPPORT_ROOT/PlanLoop/components/planloop-mcp"
LAUNCH_AGENT_LABEL="tech.foodiebro.planloop.mcp-8787.autostart"
LAUNCH_AGENT_PLIST="${PLANLOOP_8787_LAUNCH_AGENT_PLIST:-$HOME/Library/LaunchAgents/$LAUNCH_AGENT_LABEL.plist}"

# Finder launches .command files with a minimal PATH. The CodexRepo entrypoint
# is the single user-facing Root Manager and routes to the exact managed 8787
# bundle. Development registry access is opt-in through an explicit mode.
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH:-/usr/bin:/bin}"

if [[ "${PLANLOOP_ROOT_MANAGER_MODE:-managed}" != "development" && "$ROOT_DIR" != "$APP_SUPPORT_ROOT/installations/8787/"* ]]; then
  if [[ ! -f "$LAUNCH_AGENT_PLIST" || -L "$LAUNCH_AGENT_PLIST" ]]; then
    echo "無法確認目前正式 8787 安裝；Root Manager 未啟動。" >&2
    exit 1
  fi

  if ! SUPERVISOR_PATH="$(/usr/bin/python3 - "$LAUNCH_AGENT_PLIST" <<'PY'
import plistlib
import sys

try:
    with open(sys.argv[1], "rb") as handle:
        item = plistlib.load(handle)
    if item.get("Label") != "tech.foodiebro.planloop.mcp-8787.autostart":
        raise SystemExit(1)
    arguments = item.get("ProgramArguments", [])
    if len(arguments) < 2:
        raise SystemExit(1)
    print(arguments[1])
except Exception:
    raise SystemExit(1)
PY
  )"; then
    echo "無法讀取目前 8787 LaunchAgent；Root Manager 未啟動。" >&2
    exit 1
  fi

  case "$SUPERVISOR_PATH" in
    "$APP_SUPPORT_ROOT"/installations/8787/*/scripts/autostart-8787/supervise-8787.mjs) ;;
    *)
      echo "目前 8787 LaunchAgent 不指向受管理安裝；Root Manager 未啟動。" >&2
      exit 1
      ;;
  esac

  ACTIVE_INSTALL_ROOT="${SUPERVISOR_PATH%/scripts/autostart-8787/supervise-8787.mjs}"
  ACTIVE_INSTALL_HASH="${ACTIVE_INSTALL_ROOT##*/}"
  ACTIVE_MANAGER="$ACTIVE_INSTALL_ROOT/MCP Root Manager.command"
  ACTIVE_MANIFEST="$ACTIVE_INSTALL_ROOT/source-install-manifest.json"
  if [[ ! "$ACTIVE_INSTALL_HASH" =~ ^[a-f0-9]{64}$ || -L "$ACTIVE_INSTALL_ROOT" ||
        -L "$ACTIVE_MANAGER" || ! -x "$ACTIVE_MANAGER" || -L "$ACTIVE_MANIFEST" || ! -f "$ACTIVE_MANIFEST" ]]; then
    echo "目前 8787 Root Manager 安裝路徑無效；Root Manager 未啟動。" >&2
    exit 1
  fi

  if ! /usr/bin/python3 - "$ACTIVE_MANIFEST" "$ACTIVE_INSTALL_HASH" <<'PY'
import hashlib
import json
import os
import stat
import sys

manifest_path, expected_bundle = sys.argv[1:]
try:
    with open(manifest_path, "r", encoding="utf-8") as handle:
        manifest = json.load(handle)
    manager = next(item for item in manifest["files"] if item["path"] == "MCP Root Manager.command")
    manager_path = os.path.join(os.path.dirname(manifest_path), manager["path"])
    digest = hashlib.sha256(open(manager_path, "rb").read()).hexdigest()
    mode = stat.S_IMODE(os.stat(manager_path, follow_symlinks=False).st_mode)
    if manifest.get("bundle_id") != expected_bundle or manager.get("staged_sha256") != digest or manager.get("staged_mode") != mode:
        raise SystemExit(1)
except Exception:
    raise SystemExit(1)
PY
  then
    echo "目前 8787 Root Manager 與安裝清單不一致；Root Manager 未啟動。" >&2
    exit 1
  fi

  ROOT_DATA_DIR="$APP_SUPPORT_CHECKOUT"
  export PLANLOOP_MCP_SUPPORT_ROOT="$APP_SUPPORT_ROOT"
  export PLANLOOP_8787_ROOTS_CONFIG="${PLANLOOP_8787_ROOTS_CONFIG:-$ROOT_DATA_DIR/mcp-roots.conf}"
  export PLANLOOP_8787_PROJECT_TARGETS_FILE="${PLANLOOP_8787_PROJECT_TARGETS_FILE:-$ROOT_DATA_DIR/mcp-project-targets.json}"
  export MCP_ROOTS_FILE="$PLANLOOP_8787_ROOTS_CONFIG"
  export MCP_PROJECT_TARGETS_FILE="$PLANLOOP_8787_PROJECT_TARGETS_FILE"
  exec "$ACTIVE_MANAGER" "$@"
fi

if [[ "${PLANLOOP_ROOT_MANAGER_MODE:-managed}" == "development" ]]; then
  echo "Root Manager development mode: using the CodexRepo-local Registry."
fi

cd "$ROOT_DIR"

exec bash "$ROOT_DIR/scripts/mcp-root-manager-menu.sh" "$@"
