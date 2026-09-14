#!/usr/bin/env bash

set -euo pipefail

SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_ROOT/../.." && pwd -P)"
LAUNCH_AGENT_LABEL="tech.foodiebro.planloop.mcp-8787.autostart"
LAUNCH_DOMAIN="gui/$(id -u)"
LAUNCH_AGENT_PATH="$HOME/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist"
AUTOSTART_LOG_DIR="$SCRIPT_ROOT/.mcp-runtime"
AUTOSTART_STDOUT_LOG="$AUTOSTART_LOG_DIR/reboot-autostart.stdout.log"
AUTOSTART_STDERR_LOG="$AUTOSTART_LOG_DIR/reboot-autostart.stderr.log"

usage() {
  cat <<EOF
Usage:
  $(basename "$0") render
  $(basename "$0") validate
  $(basename "$0") install
  $(basename "$0") uninstall
  $(basename "$0") status

The default action is install. It creates a user-level LaunchAgent for the
canonical PlanLoop 8787 local runtime. The agent runs once at login and does
not keep a crash loop alive; inspect the logs and launchctl status on failure.
EOF
}

fail() {
  echo "8787 reboot autostart: $*" >&2
  exit 1
}

xml_escape() {
  printf '%s' "$1" | sed \
    -e 's/\\&/\\&amp;/g' \
    -e 's/</\\&lt;/g' \
    -e 's/>/\\&gt;/g' \
    -e 's/"/\\&quot;/g' \
    -e "s/'/\\&apos;/g"
}

require_canonical_primary_worktree() {
  [[ -d "$REPO_ROOT/.git" || -f "$REPO_ROOT/.git" ]] || fail "not a Git worktree: $REPO_ROOT"

  local branch
  branch="$(git -C "$REPO_ROOT" symbolic-ref --short HEAD 2>/dev/null || true)"
  [[ "$branch" == "main" ]] || fail "LaunchAgent must be installed from canonical main, observed branch: ${branch:-DETACHED}"

  local primary_worktree
  primary_worktree="$(git -C "$REPO_ROOT" worktree list --porcelain | awk '
    $1 == "worktree" && !seen { print substr($0, 10); seen = 1; exit }
  ')"
  [[ -n "$primary_worktree" ]] || fail "unable to resolve the primary Git worktree"
  primary_worktree="$(cd "$primary_worktree" && pwd -P)"
  [[ "$REPO_ROOT" == "$primary_worktree" ]] || fail "refusing to install from an isolated worktree; primary worktree is $primary_worktree"
}

preflight_install() {
  require_canonical_primary_worktree
  [[ -x "$SCRIPT_ROOT/scripts/start-mcp-local.sh" ]] || fail "existing mcp-local launcher is missing or not executable"
  [[ -f "$SCRIPT_ROOT/mcp-roots.conf" ]] || fail "mcp-roots.conf is missing; configure local mappings before enabling login autostart"
  [[ -f "$SCRIPT_ROOT/mcp-project-targets.json" ]] || fail "mcp-project-targets.json is missing; refusing an unbound login runtime"
  command -v plutil >/dev/null 2>&1 || fail "plutil is required to validate the LaunchAgent plist"
  command -v launchctl >/dev/null 2>&1 || fail "launchctl is required to load the LaunchAgent"
}

render_plist() {
  local component_root launcher_path roots_path targets_path stdout_path stderr_path
  component_root="$(xml_escape "$SCRIPT_ROOT")"
  launcher_path="$(xml_escape "$SCRIPT_ROOT/scripts/start-mcp-local.sh")"
  roots_path="$(xml_escape "$SCRIPT_ROOT/mcp-roots.conf")"
  targets_path="$(xml_escape "$SCRIPT_ROOT/mcp-project-targets.json")"
  stdout_path="$(xml_escape "$AUTOSTART_STDOUT_LOG")"
  stderr_path="$(xml_escape "$AUTOSTART_STDERR_LOG")"

  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LAUNCH_AGENT_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$launcher_path</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$component_root</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>MCP_ROOTS_FILE</key>
    <string>$roots_path</string>
    <key>MCP_PROJECT_TARGETS_FILE</key>
    <string>$targets_path</string>
    <key>MCP_LOCAL_AUTH_MODE</key>
    <string>cloudflare_access</string>
    <key>MCP_OAUTH_SCOPES</key>
    <string>openid profile</string>
    <key>PLANLOOP_MCP_LOCAL_START_TUNNEL</key>
    <string>true</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>$stdout_path</string>
  <key>StandardErrorPath</key>
  <string>$stderr_path</string>
</dict>
</plist>
EOF
}

render_to_path() {
  local output_path="$1"
  mkdir -p "$(dirname "$output_path")"
  local temporary_path
  temporary_path="$(mktemp "${output_path}.tmp.XXXXXX")"
  trap 'rm -f "$temporary_path"' RETURN
  render_plist > "$temporary_path"
  plutil -lint "$temporary_path" >/dev/null
  chmod 600 "$temporary_path"
  mv "$temporary_path" "$output_path"
  trap - RETURN
}

install_agent() {
  preflight_install
  mkdir -p "$AUTOSTART_LOG_DIR"
  render_to_path "$LAUNCH_AGENT_PATH"

  launchctl bootout "$LAUNCH_DOMAIN/$LAUNCH_AGENT_LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_PATH"
  echo "Installed $LAUNCH_AGENT_LABEL"
  echo "LaunchAgent plist: $LAUNCH_AGENT_PATH"
  echo "Autostart logs: $AUTOSTART_STDOUT_LOG / $AUTOSTART_STDERR_LOG"
}

validate_agent() {
  command -v plutil >/dev/null 2>&1 || fail "plutil is required to validate the LaunchAgent plist"
  local temporary_path
  temporary_path="$(mktemp)"
  trap 'rm -f "$temporary_path"' RETURN
  render_plist > "$temporary_path"
  plutil -lint "$temporary_path"
  rm -f "$temporary_path"
  trap - RETURN
  echo "LaunchAgent plist syntax: PASS"
  echo "ProgramArguments: /bin/bash $SCRIPT_ROOT/scripts/start-mcp-local.sh"
  echo "RunAtLoad: true"
  echo "KeepAlive: false"
  echo "ThrottleInterval: 30"
}

uninstall_agent() {
  launchctl bootout "$LAUNCH_DOMAIN/$LAUNCH_AGENT_LABEL" >/dev/null 2>&1 || true
  if [[ -e "$LAUNCH_AGENT_PATH" ]]; then
    rm -f "$LAUNCH_AGENT_PATH"
  fi
  echo "Removed $LAUNCH_AGENT_LABEL (if it was loaded)."
}

status_agent() {
  if launchctl print "$LAUNCH_DOMAIN/$LAUNCH_AGENT_LABEL" 2>/dev/null; then
    return 0
  fi
  echo "$LAUNCH_AGENT_LABEL is not loaded."
  return 1
}

action="${1:-install}"
case "$action" in
  render)
    render_plist
    ;;
  validate)
    validate_agent
    ;;
  install)
    install_agent
    ;;
  uninstall)
    uninstall_agent
    ;;
  status)
    status_agent
    ;;
  --help|-h|help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
