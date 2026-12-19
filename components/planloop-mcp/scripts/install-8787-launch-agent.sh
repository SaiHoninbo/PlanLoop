#!/usr/bin/env bash

set -euo pipefail

SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_ROOT/../.." && pwd -P)"
source "$SCRIPT_ROOT/scripts/runtime-common.sh"
source "$SCRIPT_ROOT/scripts/autostart-8787/launch-agent-transaction.sh"
LAUNCH_AGENT_LABEL="tech.foodiebro.planloop.mcp-8787.autostart"
TUNNEL_LAUNCH_AGENT_LABEL="tech.foodiebro.planloopmcp.tunnel"
LAUNCH_DOMAIN="gui/$(id -u)"
LAUNCH_AGENT_PATH="$HOME/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist"
AUTOSTART_LOG_DIR="$HOME/Library/Logs/PlanLoopMCP-8787"
TUNNEL_LAUNCH_AGENT_PATH="$HOME/Library/LaunchAgents/${TUNNEL_LAUNCH_AGENT_LABEL}.plist"
NODE_BIN="${NODE_BIN:-}"
RIPGREP_BIN=""
declare -a ROOT_MAPPINGS=()
APPLICATION_SUPPORT_ROOT="${PLANLOOP_MCP_SUPPORT_ROOT:-$HOME/Library/Application Support/PlanLoopMCP}"
CANONICAL_REPO_ROOT="${PLANLOOP_CANONICAL_ROOT:-$APPLICATION_SUPPORT_ROOT/PlanLoop}"
RUNTIME_DATA_ROOT="${PLANLOOP_8787_DATA_ROOT:-$APPLICATION_SUPPORT_ROOT/PlanLoop/components/planloop-mcp}"
RUNTIME_ROOT="${PLANLOOP_8787_RUNTIME_ROOT:-$RUNTIME_DATA_ROOT}"
AUTOSTART_SOURCE_DIR="$SCRIPT_ROOT/scripts/autostart-8787"
AUTOSTART_INSTALL_DIR="${PLANLOOP_8787_AUTOSTART_DIR:-$RUNTIME_ROOT/scripts/autostart-8787}"
STATE_DIR="${PLANLOOP_8787_STATE_DIR:-$RUNTIME_ROOT/.mcp-runtime/autostart-8787}"
STAGING_PARENT="${PLANLOOP_8787_STAGING_PARENT:-$APPLICATION_SUPPORT_ROOT/PlanLoopMCP/.staging/8787}"
DEPENDENCY_ROOT="${PLANLOOP_8787_NODE_MODULES_ROOT:-$RUNTIME_DATA_ROOT/node_modules}"
ROOTS_CONFIG_PATH="${PLANLOOP_8787_ROOTS_CONFIG:-$RUNTIME_DATA_ROOT/mcp-roots.conf}"
PROJECT_TARGETS_PATH="${PLANLOOP_8787_PROJECT_TARGETS_FILE:-$RUNTIME_DATA_ROOT/mcp-project-targets.json}"
TOKEN_FILE="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$APPLICATION_SUPPORT_ROOT/cloudflare-secrets/planloop-mcp-tunnel.token}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-$APPLICATION_SUPPORT_ROOT/toolchain/bin/cloudflared}"
SERVER_LOG_PATH="$AUTOSTART_LOG_DIR/server.log"
TRACE_LOG_PATH="$RUNTIME_ROOT/.mcp-runtime/mcp-trace.jsonl"
SUPERVISOR_LOG_PATH="$AUTOSTART_LOG_DIR/supervisor.log"
TUNNEL_LOG_PATH="$AUTOSTART_LOG_DIR/cloudflared.log"
RUNTIME_HASH="$(printf '%s' "$RUNTIME_ROOT" | shasum -a 256 | awk '{print substr($1, 1, 12)}')"
LEGACY_SERVER_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${RUNTIME_HASH}.server"
SERVER_LAUNCHD_LABEL="$LEGACY_SERVER_LAUNCHD_LABEL"
ACCESS_IDENTITY_BINDING_DEFAULT_PATH="$RUNTIME_DATA_ROOT/config/access-identity-binding.json"
RUNTIME_DIR="$RUNTIME_ROOT/.mcp-runtime"
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"
CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"
APPROVED_CANDIDATE_ROOT="/Volumes/Home/Worktrees/8787-compute-optimization/PlanLoop"
APPROVED_CANDIDATE_BRANCH="codex/8787-compute-optimization"
APPROVED_CANDIDATE_BASE_SHA="41b0419f41b4f61f11e827fa43364d187e281960"
APPROVED_CANDIDATE_COMMON_GIT_DIR="/Volumes/Home/CodexRepo/PlanLoop/.git"

usage() {
  cat <<EOF
Usage:
  $(basename "$0") render [server|tunnel]
  $(basename "$0") validate
  $(basename "$0") stage
  $(basename "$0") install
  $(basename "$0") validate-server-only-candidate
  $(basename "$0") install-server-only-candidate
  $(basename "$0") uninstall
  $(basename "$0") status

The Repo is the source for the staged 8787 Supervisor, all-Root Checker,
Tunnel gate, projection helpers, and built server artifact. The Supervisor
validates Repository and Evidence Roots, then starts the service with only the
Repository mapping projection.
EOF
}

fail() {
  echo "8787 reboot autostart: $*" >&2
  exit 1
}

validate_canonical_repo_root() {
  [[ -n "$CANONICAL_REPO_ROOT" && -d "$CANONICAL_REPO_ROOT" && ! -L "$CANONICAL_REPO_ROOT" ]] || \
    fail "durable canonical PlanLoop source is unavailable: $CANONICAL_REPO_ROOT"

  local canonical_realpath shared_contracts_root
  canonical_realpath="$(cd "$CANONICAL_REPO_ROOT" 2>/dev/null && pwd -P || true)"
  [[ -n "$canonical_realpath" && "$canonical_realpath" == "$CANONICAL_REPO_ROOT" ]] || \
    fail "canonical PlanLoop source must resolve to its persistent physical path: $CANONICAL_REPO_ROOT"
  case "$canonical_realpath" in
    /private/tmp|/private/tmp/*|/private/var/folders/*|/tmp|/tmp/*|/var/folders/*|/Volumes/*)
      fail "canonical PlanLoop source must not depend on a temporary or removable path: $canonical_realpath"
      ;;
  esac

  shared_contracts_root="$canonical_realpath/packages/shared-contracts"
  [[ -d "$shared_contracts_root" && ! -L "$shared_contracts_root" && \
    -f "$shared_contracts_root/package.json" && ! -L "$shared_contracts_root/package.json" && \
    -f "$shared_contracts_root/dist/index.js" && ! -L "$shared_contracts_root/dist/index.js" && \
    -f "$shared_contracts_root/dist/index.d.ts" && ! -L "$shared_contracts_root/dist/index.d.ts" ]] || \
    fail "durable Shared Contracts source is incomplete or linked through a temporary path: $shared_contracts_root"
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

require_approved_candidate_worktree() {
  [[ "$REPO_ROOT" == "$APPROVED_CANDIDATE_ROOT" ]] || \
    fail "candidate install is restricted to the explicitly approved isolated Worktree"
  [[ -f "$REPO_ROOT/.git" && ! -L "$REPO_ROOT/.git" ]] || \
    fail "approved candidate must be a registered linked Git worktree"

  local physical_root branch head common_git_dir diff_sha
  physical_root="$(cd "$REPO_ROOT" 2>/dev/null && pwd -P || true)"
  [[ "$physical_root" == "$APPROVED_CANDIDATE_ROOT" ]] || fail "candidate Worktree must resolve to its exact approved physical path"
  branch="$(git -C "$REPO_ROOT" symbolic-ref --short HEAD 2>/dev/null || true)"
  [[ "$branch" == "$APPROVED_CANDIDATE_BRANCH" ]] || fail "approved candidate branch changed: ${branch:-DETACHED}"
  head="$(git -C "$REPO_ROOT" rev-parse --verify HEAD 2>/dev/null || true)"
  [[ "$head" == "$APPROVED_CANDIDATE_BASE_SHA" ]] || fail "approved candidate base HEAD changed: ${head:-UNAVAILABLE}"
  common_git_dir="$(git -C "$REPO_ROOT" rev-parse --git-common-dir 2>/dev/null || true)"
  if [[ "$common_git_dir" != /* ]]; then common_git_dir="$REPO_ROOT/$common_git_dir"; fi
  common_git_dir="$(realpath "$common_git_dir" 2>/dev/null || true)"
  [[ "$common_git_dir" == "$APPROVED_CANDIDATE_COMMON_GIT_DIR" ]] || fail "candidate is not attached to the approved PlanLoop repository"

  diff_sha="$(git -C "$REPO_ROOT" diff --no-ext-diff --no-textconv --binary "$APPROVED_CANDIDATE_BASE_SHA" -- | shasum -a 256 | awk '{print $1}')"
  [[ "$diff_sha" =~ ^[0-9a-f]{64}$ ]] || fail "candidate tracked source diff fingerprint is unavailable"
  echo "CANDIDATE_SOURCE_BASE=$APPROVED_CANDIDATE_BASE_SHA CANDIDATE_BRANCH=$branch CANDIDATE_TRACKED_DIFF_SHA256=$diff_sha"
}

preflight_install_common() {
  validate_canonical_repo_root
  [[ -d "$DEPENDENCY_ROOT" && ! -L "$DEPENDENCY_ROOT" ]] || fail "owner-managed Node dependency directory is unavailable"
  local dependency_realpath
  dependency_realpath="$(realpath "$DEPENDENCY_ROOT" 2>/dev/null || true)"
  [[ -n "$dependency_realpath" ]] || fail "Node dependency directory cannot be resolved"
  case "$dependency_realpath" in
    /Volumes/*) fail "8787 runtime dependencies must be staged from a local filesystem, not an SMB mount" ;;
  esac
  [[ -x "$SCRIPT_ROOT/scripts/start-mcp-local.sh" ]] || fail "existing mcp-local launcher is missing or not executable"
  [[ -f "$AUTOSTART_SOURCE_DIR/supervise-8787.mjs" ]] || fail "Supervisor source is missing"
  [[ -f "$AUTOSTART_SOURCE_DIR/check-roots.mjs" ]] || fail "Root Checker source is missing"
  [[ -f "$AUTOSTART_SOURCE_DIR/start-cloudflared-gated.sh" ]] || fail "Tunnel gated launcher source is missing"
  [[ -f "$ROOTS_CONFIG_PATH" ]] || fail "mcp-roots.conf is missing; configure local mappings before enabling login autostart"
  [[ -f "$PROJECT_TARGETS_PATH" ]] || fail "PlanLoop 8787 project-targets sidecar is missing; refusing an unbound login runtime"
  command -v plutil >/dev/null 2>&1 || fail "plutil is required to validate the LaunchAgent plist"
  command -v launchctl >/dev/null 2>&1 || fail "launchctl is required to load the LaunchAgent"
}

preflight_install() {
  require_canonical_primary_worktree
  preflight_install_common
}

preflight_candidate_server_only() {
  require_approved_candidate_worktree
  preflight_install_common
}

prepare_launch_configuration() {
  local projection_output mapping
  NODE_BIN="$(find_node_bin)"
  RIPGREP_BIN="$(find_ripgrep_bin)"
  projection_output="$("$NODE_BIN" "$SCRIPT_ROOT/scripts/runtime-root-projection.mjs" \
    --config "$ROOTS_CONFIG_PATH" \
    --sidecar "$PROJECT_TARGETS_PATH" \
    --kind repository \
    --format lines)" || fail "unable to derive safe 8787 roots from the configured roots and authorized project targets"

  ROOT_MAPPINGS=()
  while IFS= read -r mapping; do
    [[ -z "$mapping" ]] || ROOT_MAPPINGS+=("$mapping")
  done <<< "$projection_output"

  ((${#ROOT_MAPPINGS[@]} > 0)) || fail "the approved Root Registry has no active Repository Root mappings"
  load_access_identity_binding || fail "Cloudflare Access identity binding is invalid"
}

wait_for_8787_health() {
  local attempts="${1:-180}"
  local attempt response
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    response="$(/usr/bin/curl -fsS --max-time 3 "http://127.0.0.1:${LEGACY_LOCAL_PORT}/health" 2>/dev/null || true)"
    if [[ -n "$response" ]] && printf '%s' "$response" | "$NODE_BIN" -e '
let input="";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  try {
    const value = JSON.parse(input);
    process.exit(value.status === "ok" && value.mode === "readonly" && value.root_label === "MULTI_ROOT" ? 0 : 1);
  } catch { process.exit(1); }
});
'; then
      echo "8787 post-install health: PASS"
      return 0
    fi
    sleep 2
  done
  return 1
}

wait_for_tunnel_agent_process() {
  local attempts="${1:-30}"
  local attempt status
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    status="$(launchctl print "$LAUNCH_DOMAIN/$TUNNEL_LAUNCH_AGENT_LABEL" 2>/dev/null || true)"
    if grep -Eq '^[[:space:]]*pid = [1-9][0-9]*[[:space:]]*$' <<< "$status"; then
      echo "Root-gated Tunnel LaunchAgent process: PASS"
      return 0
    fi
    sleep 2
  done
  return 1
}

stage_file() {
  local relative_path="$1"
  local source_path="$SCRIPT_ROOT/$relative_path"
  local destination_path="$STAGED_ROOT/$relative_path"
  [[ -f "$source_path" && ! -L "$source_path" ]] || fail "required Repo source is missing or not a regular file: $relative_path"
  mkdir -p "$(dirname "$destination_path")"
  local temporary_path="${destination_path}.stage.$$"
  local source_mode
  source_mode="$(stat -f '%Lp' "$source_path")"
  cat "$source_path" > "$temporary_path"
  chmod "$source_mode" "$temporary_path"
  mv -f "$temporary_path" "$destination_path"
}

stage_directory() {
  local source_path="$1"
  local destination_path="$2"
  [[ -d "$source_path" && ! -L "$source_path" ]] || fail "required Repo build output is missing: $source_path"
  mkdir -p "$(dirname "$destination_path")"
  local temporary_path
  temporary_path="$(mktemp -d "${destination_path}.stage.XXXXXX")"
  local -a apple_double_excludes=(
    "--exclude=._*" "--exclude=*/._*" "--exclude=*/*/._*"
    "--exclude=.DS_Store" "--exclude=*/.DS_Store" "--exclude=*/*/.DS_Store"
    "--exclude=__MACOSX" "--exclude=*/__MACOSX" "--exclude=__MACOSX/*" "--exclude=*/__MACOSX/*"
  )
  if ! COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --no-acls --no-fflags "${apple_double_excludes[@]}" -cf - -C "$source_path" . | \
    COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --no-acls --no-fflags -xf - -C "$temporary_path"; then
    rm -rf "$temporary_path"
    fail "unable to archive and stage Repo build output"
  fi
  if ! mv "$temporary_path" "$destination_path"; then
    rm -rf "$temporary_path"
    fail "unable to publish staged Repo build output"
  fi
}

stage_file_dependencies() {
  local package_name dependency_spec package_relative source_path destination_path temporary_root backup_path runtime_directory
  while IFS=$'\t' read -r package_name dependency_spec; do
    [[ -n "$package_name" ]] || continue
    [[ "$package_name" == @planloop/* ]] || fail "unsupported 8787 file dependency package: $package_name"
    [[ "$dependency_spec" == file:../../packages/* ]] || fail "unsupported 8787 file dependency path for $package_name"
    package_relative="${dependency_spec#file:../../packages/}"
    case "$package_relative" in
      ""|/*|../*|*/../*|*/..) fail "unsafe 8787 file dependency path for $package_name" ;;
    esac
    source_path="$REPO_ROOT/packages/$package_relative"
    [[ -d "$source_path" && ! -L "$source_path" && -f "$source_path/package.json" && ! -L "$source_path/package.json" && -d "$source_path/dist" && ! -L "$source_path/dist" ]] || fail "Repo file dependency runtime source is unavailable: $package_name"
    destination_path="$STAGED_ROOT/node_modules/$package_name"
    [[ -e "$destination_path" || -L "$destination_path" ]] || fail "installed local file dependency is missing: $package_name"

    temporary_root="$(mktemp -d "$STAGED_ROOT/.file-dependency.XXXXXX")"
    mkdir -p "$temporary_root/package"
    cat "$source_path/package.json" > "$temporary_root/package/package.json"
    chmod "$(stat -f '%Lp' "$source_path/package.json")" "$temporary_root/package/package.json"
    stage_directory "$source_path/dist" "$temporary_root/package/dist"
    if [[ "$package_name" == "@planloop/review-skills" ]]; then
      for runtime_directory in compatibility skills profiles schemas; do
        [[ -d "$source_path/$runtime_directory" && ! -L "$source_path/$runtime_directory" ]] || fail "Repo Review Skills runtime asset directory is unavailable: $runtime_directory"
        stage_directory "$source_path/$runtime_directory" "$temporary_root/package/$runtime_directory"
      done
    fi
    backup_path="$temporary_root/previous"
    mv "$destination_path" "$backup_path"
    if mv "$temporary_root/package" "$destination_path"; then
      rm -rf "$backup_path"
      rmdir "$temporary_root"
    else
      mv "$backup_path" "$destination_path" || true
      fail "unable to stage Repo file dependency package: $package_name"
    fi
  done < <("$NODE_BIN" -e '
const manifest = require(process.argv[1]);
for (const [name, value] of Object.entries(manifest.dependencies || {})) {
  if (typeof value === "string" && value.startsWith("file:")) process.stdout.write(`${name}\t${value}\n`);
}
' "$SCRIPT_ROOT/package.json")
}

stage_runtime_support() {
  local -a source_files=(
    "MCP Root Manager.command"
    "package.json"
    "package-lock.json"
    "scripts/install-8787-launch-agent.sh"
    "scripts/runtime-common.sh"
    "scripts/start-mcp-local.sh"
    "scripts/start-multi-root-from-file.sh"
    "scripts/start-multi-root.sh"
    "scripts/mcp-root-materialization.mjs"
    "scripts/runtime-root-projection.mjs"
    "scripts/manage-mcp-roots.sh"
    "scripts/mutate-mcp-roots.mjs"
    "scripts/discover-mcp-projects.mjs"
    "scripts/revalidate-mcp-root-identity.mjs"
    "scripts/smb-root-identity.mjs"
    "scripts/mcp-root-manager-menu.sh"
    "scripts/autostart-8787/check-roots.mjs"
    "scripts/autostart-8787/supervise-8787.mjs"
    "scripts/autostart-8787/start-cloudflared-gated.sh"
    "scripts/autostart-8787/launch-agent-transaction.sh"
  )
  mkdir -p "$STAGING_PARENT"
  chmod 700 "$STAGING_PARENT"
  STAGED_ROOT="$(mktemp -d "$STAGING_PARENT/planloop-8787.XXXXXX")"
  chmod 700 "$STAGED_ROOT"
  local relative_path dependency_tree_normalization
  for relative_path in "${source_files[@]}"; do stage_file "$relative_path"; done
  stage_directory "$SCRIPT_ROOT/dist" "$STAGED_ROOT/dist"
  stage_directory "$DEPENDENCY_ROOT" "$STAGED_ROOT/node_modules"
  dependency_tree_normalization="$(mcp_normalize_dependency_root_self_link "$DEPENDENCY_ROOT" "$STAGED_ROOT/node_modules")" || \
    fail "dependency tree contains a node_modules link that cannot be safely staged"
  stage_file_dependencies

  local manifest_path="$STAGED_ROOT/source-install-manifest.json"
  local manifest_temp
  manifest_temp="${manifest_path}.tmp"
  "$NODE_BIN" --input-type=module - "$REPO_ROOT" "$SCRIPT_ROOT" "$STAGED_ROOT" "$DEPENDENCY_ROOT" "$manifest_temp" "$dependency_tree_normalization" "${source_files[@]}" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const [repoRoot, sourceRoot, stagedRoot, dependencyRoot, outputPath, dependencyTreeNormalization, ...files] = process.argv.slice(2);
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fileSha = file => sha(fs.readFileSync(file));
const isAppleDouble = name => name.startsWith("._") || name === ".DS_Store" || name === "__MACOSX";
const treeEntries = root => {
  const records = [];
  const appleDouble = [];
  const visitAppleDouble = target => {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) throw new Error("STAGED_DIST_APPLEDOUBLE_SYMLINK_REJECTED");
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target).sort()) visitAppleDouble(path.join(target, name));
    } else if (stat.isFile()) {
      appleDouble.push([path.relative(root, target), fileSha(target), stat.mode & 0o777]);
    } else throw new Error("STAGED_DIST_APPLEDOUBLE_SPECIAL_FILE_REJECTED");
  };
  const visit = directory => {
    for (const name of fs.readdirSync(directory).sort()) {
      const target = path.join(directory, name);
      if (isAppleDouble(name)) { visitAppleDouble(target); continue; }
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error("STAGED_DIST_SYMLINK_REJECTED");
      if (stat.isDirectory()) visit(target);
      else if (stat.isFile()) records.push([path.relative(root, target), fileSha(target), stat.mode & 0o777]);
      else throw new Error("STAGED_DIST_SPECIAL_FILE_REJECTED");
    }
  };
  visit(root);
  return { records, appleDouble };
};
const treeSha = root => sha(JSON.stringify(treeEntries(root).records));
const dependencyTreeEntries = root => {
  const records = [];
  const rootReal = fs.realpathSync.native(root);
  const visit = directory => {
    for (const name of fs.readdirSync(directory).sort()) {
      const target = path.join(directory, name);
      const relative = path.relative(root, target);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(target);
        const resolved = fs.realpathSync.native(target);
        const withinRoot = path.relative(rootReal, resolved);
        if (withinRoot === ".." || withinRoot.startsWith(`..${path.sep}`) || path.isAbsolute(withinRoot)) {
          throw new Error(`DEPENDENCY_SYMLINK_ESCAPES_BUNDLE:${relative}`);
        }
        records.push([relative, "symlink", linkTarget, stat.mode & 0o777]);
      } else if (stat.isDirectory()) {
        records.push([relative, "directory", stat.mode & 0o777]);
        visit(target);
      } else if (stat.isFile()) records.push([relative, "file", fileSha(target), stat.mode & 0o777]);
      else throw new Error(`DEPENDENCY_SPECIAL_FILE_REJECTED:${relative}`);
    }
  };
  visit(root);
  return records;
};
const stagedFiles = files.map(relativePath => {
  const source = path.join(sourceRoot, relativePath);
  const destination = path.join(stagedRoot, relativePath);
  const sourceHash = fileSha(source);
  const installedHash = fileSha(destination);
  if (sourceHash !== installedHash) throw new Error(`STAGED_SOURCE_MISMATCH:${relativePath}`);
  const sourceMode = fs.statSync(source).mode & 0o777;
  const stagedMode = fs.statSync(destination).mode & 0o777;
  if (sourceMode !== stagedMode) throw new Error(`STAGED_MODE_MISMATCH:${relativePath}`);
  return { path: relativePath, source_sha256: sourceHash, staged_sha256: installedHash, source_mode: sourceMode, staged_mode: stagedMode };
});
const sourceHead = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const sourceDist = treeEntries(path.join(sourceRoot, "dist"));
const stagedDist = treeEntries(path.join(stagedRoot, "dist"));
if (JSON.stringify(sourceDist.records) !== JSON.stringify(stagedDist.records)) {
  const sourceMap = new Map(sourceDist.records.map(([file, content, mode]) => [file, `${content}:${mode}`]));
  const stagedMap = new Map(stagedDist.records.map(([file, content, mode]) => [file, `${content}:${mode}`]));
  const paths = [...new Set([...sourceMap.keys(), ...stagedMap.keys()])].sort();
  const differences = paths.filter(file => sourceMap.get(file) !== stagedMap.get(file)).slice(0, 8);
  throw new Error(`STAGED_DIST_MISMATCH:${differences.map(file => `${file}[source=${sourceMap.get(file) || "MISSING"},staged=${stagedMap.get(file) || "MISSING"}]`).join(";")}`);
}
const dependencyLockPath = path.join(dependencyRoot, ".package-lock.json");
const stagedDependencyLockPath = path.join(stagedRoot, "node_modules", ".package-lock.json");
const dependencyLockSha256 = fs.existsSync(dependencyLockPath) ? fileSha(dependencyLockPath) : null;
const stagedDependencyLockSha256 = fs.existsSync(stagedDependencyLockPath) ? fileSha(stagedDependencyLockPath) : null;
if (dependencyLockSha256 !== stagedDependencyLockSha256) throw new Error("STAGED_DEPENDENCY_LOCK_MISMATCH");
if (!["NONE", "SELF_REFERENCE_NODE_MODULES_LINK_OMITTED"].includes(dependencyTreeNormalization)) throw new Error("STAGED_DEPENDENCY_NORMALIZATION_INVALID");
const payload = {
  schema_version: 1,
  source_head: sourceHead,
  package_manifest_sha256: fileSha(path.join(sourceRoot, "package.json")),
  package_lock_sha256: fileSha(path.join(sourceRoot, "package-lock.json")),
  source_dist_sha256: treeSha(path.join(sourceRoot, "dist")),
  staged_dist_sha256: treeSha(path.join(stagedRoot, "dist")),
  source_appledouble_sidecar_count: sourceDist.appleDouble.length,
  source_appledouble_sidecar_manifest_sha256: sha(JSON.stringify(sourceDist.appleDouble)),
  staged_appledouble_sidecar_count: stagedDist.appleDouble.length,
  staged_appledouble_sidecar_manifest_sha256: sha(JSON.stringify(stagedDist.appleDouble)),
  dependency_root: dependencyRoot,
  dependency_lock_sha256: stagedDependencyLockSha256,
  dependency_tree_normalization: dependencyTreeNormalization,
  dependency_tree_sha256: sha(JSON.stringify(dependencyTreeEntries(path.join(stagedRoot, "node_modules")))),
  files: stagedFiles,
};
if (payload.source_dist_sha256 !== payload.staged_dist_sha256) throw new Error("STAGED_DIST_MISMATCH");
const manifest = { ...payload, bundle_id: sha(JSON.stringify(payload)) };
fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
NODE
  chmod 600 "$manifest_temp"
  mv "$manifest_temp" "$manifest_path"
  BUNDLE_ID="$("$NODE_BIN" -e 'const m=require(process.argv[1]);process.stdout.write(m.bundle_id)' "$manifest_path")"
  echo "SOURCE_INSTALL_PARITY=PASS files=${#source_files[@]} bundle_id=$BUNDLE_ID staged_root=$STAGED_ROOT"
}

publish_runtime_bundle() {
  [[ -n "$STAGED_ROOT" && -d "$STAGED_ROOT" && -n "$BUNDLE_ID" ]] || fail "staged Repo bundle is unavailable"
  [[ -d "$DEPENDENCY_ROOT" && ! -L "$DEPENDENCY_ROOT" ]] || fail "existing owner-managed Node dependency directory is unavailable"
  local install_parent="$APPLICATION_SUPPORT_ROOT/installations/8787"
  local release_root="$install_parent/$BUNDLE_ID"
  mkdir -p "$install_parent"
  chmod 700 "$install_parent"

  if [[ -e "$release_root" ]]; then
    [[ -f "$release_root/source-install-manifest.json" ]] || fail "existing bundle ID has no verifiable source manifest"
    local existing_bundle_id
    existing_bundle_id="$("$NODE_BIN" -e 'const m=require(process.argv[1]);process.stdout.write(m.bundle_id||"")' "$release_root/source-install-manifest.json")"
    [[ "$existing_bundle_id" == "$BUNDLE_ID" ]] || fail "existing bundle ID conflicts with the staged manifest"
    rm -rf "$STAGED_ROOT"
  else
    mv "$STAGED_ROOT" "$release_root"
  fi

  [[ -d "$release_root/node_modules" && ! -L "$release_root/node_modules" ]] || fail "versioned bundle must contain a local Node dependency snapshot"

  RUNTIME_ROOT="$release_root"
  AUTOSTART_INSTALL_DIR="$RUNTIME_ROOT/scripts/autostart-8787"
  STATE_DIR="$RUNTIME_ROOT/.mcp-runtime/autostart-8787"
  RUNTIME_DIR="$RUNTIME_ROOT/.mcp-runtime"
  SERVER_LOG="$RUNTIME_DIR/server.log"
  SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
  CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"
  CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"
  TRACE_LOG_PATH="$RUNTIME_DIR/mcp-trace.jsonl"
  RUNTIME_HASH="$(printf '%s' "$RUNTIME_ROOT" | shasum -a 256 | awk '{print substr($1, 1, 12)}')"
  SERVER_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${RUNTIME_HASH}.server"
  STAGED_ROOT=""
  echo "PUBLISHED_BUNDLE_ID=$BUNDLE_ID"
}

verify_root_gate() {
  local checker_path="${1:-$AUTOSTART_INSTALL_DIR/check-roots.mjs}"
  local output status
  set +e
  output="$(MCP_ROOTS_FILE="$ROOTS_CONFIG_PATH" MCP_PROJECT_TARGETS_FILE="$PROJECT_TARGETS_PATH" \
    PLANLOOP_8787_RUNTIME_ROOT="$RUNTIME_ROOT" PLANLOOP_8787_AUTOSTART_DIR="$(dirname "$checker_path")" \
    "$NODE_BIN" "$checker_path" --format summary 2>&1)"
  status=$?
  set -e
  printf '%s\n' "$output"
  [[ "$status" -eq 0 ]] || fail "the all-Root identity Gate must pass before the 8787/Tunnel agents may load"
}

runtime_root_from_plist() {
  local plist_path="$1"
  if [[ ! -f "$plist_path" ]]; then
    printf '%s\n' "$RUNTIME_DATA_ROOT"
    return 0
  fi
  python3 - "$plist_path" "$RUNTIME_DATA_ROOT" <<'PY'
import plistlib, sys
try:
    with open(sys.argv[1], "rb") as stream:
        plist = plistlib.load(stream)
    value = plist.get("EnvironmentVariables", {}).get("PLANLOOP_8787_RUNTIME_ROOT")
    print(value if isinstance(value, str) and value.startswith("/") else sys.argv[2])
except Exception:
    print(sys.argv[2])
PY
}

server_label_for_runtime_root() {
  local runtime_root="$1"
  local suffix
  suffix="$(printf '%s' "$runtime_root" | shasum -a 256 | awk '{print substr($1, 1, 12)}')"
  printf 'tech.foodiebro.readonly-filesystem-mcp.%s.server\n' "$suffix"
}

ensure_log_targets() {
  mkdir -p "$AUTOSTART_LOG_DIR"
  mkdir -p "$RUNTIME_DIR"
  chmod 700 "$RUNTIME_DIR"
  mkdir -p "$(dirname "$TRACE_LOG_PATH")"
  chmod 700 "$AUTOSTART_LOG_DIR"
  touch "$SERVER_LOG_PATH"
  chmod 600 "$SERVER_LOG_PATH"
  touch "$TRACE_LOG_PATH"
  chmod 600 "$TRACE_LOG_PATH"

  if [[ -L "$SERVER_LOG" ]]; then
    local existing_target
    existing_target="$(readlink "$SERVER_LOG")"
    [[ "$existing_target" == "$SERVER_LOG_PATH" ]] || fail "unexpected server.log symlink target: $existing_target"
  elif [[ -e "$SERVER_LOG" ]]; then
    local backup_path="${SERVER_LOG}.before-local-launchd-log.$(date '+%Y%m%d%H%M%S')"
    mv "$SERVER_LOG" "$backup_path"
    ln -s "$SERVER_LOG_PATH" "$SERVER_LOG"
  else
    ln -s "$SERVER_LOG_PATH" "$SERVER_LOG"
  fi
}

rotate_server_log() {
  if [[ -s "$SERVER_LOG_PATH" ]]; then
    local backup_path="${SERVER_LOG_PATH}.before-8787-start.$(date '+%Y%m%d%H%M%S')"
    mv "$SERVER_LOG_PATH" "$backup_path"
  fi
  : > "$SERVER_LOG_PATH"
  chmod 600 "$SERVER_LOG_PATH"
}

render_plist() {
  local kind="${1:-server}"
  local label program working_directory runtime_root autostart_dir state_dir roots_path targets_path canonical_repo_root
  local node_path rg_path log_path trace_path access_binding_path access_team access_audience public_origin token_path cloudflared_path
  local -a arguments
  runtime_root="$(xml_escape "$RUNTIME_ROOT")"
  autostart_dir="$(xml_escape "$AUTOSTART_INSTALL_DIR")"
  state_dir="$(xml_escape "$STATE_DIR")"
  roots_path="$(xml_escape "$ROOTS_CONFIG_PATH")"
  targets_path="$(xml_escape "$PROJECT_TARGETS_PATH")"
  canonical_repo_root="$(xml_escape "$CANONICAL_REPO_ROOT")"
  node_path="$(xml_escape "$NODE_BIN")"
  working_directory="$(xml_escape "$RUNTIME_ROOT")"
  case "$kind" in
    server)
      label="$LAUNCH_AGENT_LABEL"
      program="$NODE_BIN"
      arguments=("$NODE_BIN" "$AUTOSTART_INSTALL_DIR/supervise-8787.mjs")
      rg_path="$(xml_escape "$RIPGREP_BIN")"
      log_path="$(xml_escape "$SUPERVISOR_LOG_PATH")"
      trace_path="$(xml_escape "$TRACE_LOG_PATH")"
      access_binding_path="$(xml_escape "$ACCESS_IDENTITY_BINDING_PATH")"
      access_team="$(xml_escape "$ACCESS_IDENTITY_BINDING_TEAM_DOMAIN")"
      access_audience="$(xml_escape "$ACCESS_IDENTITY_BINDING_AUDIENCE")"
      public_origin="$(xml_escape "$ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN")"
      ;;
    tunnel)
      label="$TUNNEL_LAUNCH_AGENT_LABEL"
      program="/bin/bash"
      arguments=("/bin/bash" "$AUTOSTART_INSTALL_DIR/start-cloudflared-gated.sh")
      token_path="$(xml_escape "$TOKEN_FILE")"
      cloudflared_path="$(xml_escape "$CLOUDFLARED_BIN")"
      log_path="$(xml_escape "$TUNNEL_LOG_PATH")"
      ;;
    *) fail "unknown LaunchAgent kind: $kind" ;;
  esac
  label="$(xml_escape "$label")"
  program="$(xml_escape "$program")"
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>Program</key>
  <string>$program</string>
  <key>ProgramArguments</key>
  <array>
EOF
  local argument
  for argument in "${arguments[@]}"; do printf '    <string>%s</string>\n' "$(xml_escape "$argument")"; done
  cat <<EOF
  </array>
  <key>WorkingDirectory</key>
  <string>$working_directory</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NODE_BIN</key>
    <string>$node_path</string>
    <key>PLANLOOP_8787_RUNTIME_ROOT</key>
    <string>$runtime_root</string>
    <key>PLANLOOP_8787_AUTOSTART_DIR</key>
    <string>$autostart_dir</string>
    <key>PLANLOOP_8787_STATE_DIR</key>
    <string>$state_dir</string>
    <key>MCP_ROOTS_FILE</key>
    <string>$roots_path</string>
    <key>MCP_PROJECT_TARGETS_FILE</key>
    <string>$targets_path</string>
EOF
  if [[ "$kind" == "server" ]]; then
    cat <<EOF
    <key>NODE_OPTIONS</key>
    <string>--preserve-symlinks</string>
    <key>MCP_RG_BIN</key>
    <string>$rg_path</string>
    <key>PLANLOOP_MCP_TRACE_PATH</key>
    <string>$trace_path</string>
    <key>PLANLOOP_CANONICAL_ROOT</key>
    <string>$canonical_repo_root</string>
    <key>MCP_LOCAL_AUTH_MODE</key>
    <string>cloudflare_access</string>
    <key>PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE</key>
    <string>$access_binding_path</string>
    <key>MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN</key>
    <string>$access_team</string>
    <key>MCP_CLOUDFLARE_ACCESS_AUDIENCE</key>
    <string>$access_audience</string>
    <key>MCP_PUBLIC_ORIGIN</key>
    <string>$public_origin</string>
    <key>MCP_OAUTH_SCOPES</key>
    <string>openid profile</string>
    <key>PLANLOOP_MCP_MODERN_RUNTIME_ENABLED</key>
    <string>true</string>
EOF
  else
    cat <<EOF
    <key>CLOUDFLARED_BIN</key>
    <string>$cloudflared_path</string>
    <key>CLOUDFLARE_TUNNEL_TOKEN_FILE</key>
    <string>$token_path</string>
EOF
  fi
  cat <<EOF
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>$log_path</string>
  <key>StandardErrorPath</key>
  <string>$log_path</string>
</dict>
</plist>
EOF
}

render_to_path() {
  local kind="$1"
  local output_path="$2"
  mkdir -p "$(dirname "$output_path")"
  local temporary_path
  temporary_path="$(mktemp "${output_path}.tmp.XXXXXX")"
  trap 'rm -f "$temporary_path"' RETURN
  render_plist "$kind" > "$temporary_path"
  plutil -lint "$temporary_path" >/dev/null
  chmod 600 "$temporary_path"
  mv "$temporary_path" "$output_path"
  trap - RETURN
}

install_agent() {
  NODE_BIN="$(find_node_bin)"
  preflight_install
  # The currently approved runtime Gate must pass before a build or package
  # publication can make any source/runtime state change.
  verify_root_gate "$AUTOSTART_SOURCE_DIR/check-roots.mjs"
  if ! mcp_build_provenance_readback verify >/dev/null 2>&1; then
    ensure_shared_contracts_build
    ensure_fresh_build
  fi
  prepare_launch_configuration
  stage_runtime_support
  if ! (
    ROOT_DIR="$STAGED_ROOT"
    PLANLOOP_CANONICAL_ROOT="$CANONICAL_REPO_ROOT"
    ensure_persistent_shared_contracts_dependency
  ); then
    fail "staged Shared Contracts dependency does not match the durable PlanLoop source"
  fi
  verify_root_gate "$STAGED_ROOT/scripts/autostart-8787/check-roots.mjs"
  MCP_ROOTS_FILE="$ROOTS_CONFIG_PATH" MCP_PROJECT_TARGETS_FILE="$PROJECT_TARGETS_PATH" \
    PLANLOOP_8787_RUNTIME_ROOT="$STAGED_ROOT" PLANLOOP_8787_AUTOSTART_DIR="$STAGED_ROOT/scripts/autostart-8787" \
    PLANLOOP_MCP_SUPPORT_ROOT="$APPLICATION_SUPPORT_ROOT" NODE_BIN="$NODE_BIN" \
    CLOUDFLARED_BIN="$CLOUDFLARED_BIN" CLOUDFLARE_TUNNEL_TOKEN_FILE="$TOKEN_FILE" \
    /bin/bash "$STAGED_ROOT/scripts/autostart-8787/start-cloudflared-gated.sh" --preflight-install-only >/dev/null || \
      fail "Tunnel gate preflight must pass before replacing either 8787 LaunchAgent"
  publish_runtime_bundle
  verify_root_gate "$AUTOSTART_INSTALL_DIR/check-roots.mjs"
  MCP_ROOTS_FILE="$ROOTS_CONFIG_PATH" MCP_PROJECT_TARGETS_FILE="$PROJECT_TARGETS_PATH" \
    PLANLOOP_8787_RUNTIME_ROOT="$RUNTIME_ROOT" PLANLOOP_8787_AUTOSTART_DIR="$AUTOSTART_INSTALL_DIR" \
    PLANLOOP_MCP_SUPPORT_ROOT="$APPLICATION_SUPPORT_ROOT" NODE_BIN="$NODE_BIN" \
    CLOUDFLARED_BIN="$CLOUDFLARED_BIN" CLOUDFLARE_TUNNEL_TOKEN_FILE="$TOKEN_FILE" \
    /bin/bash "$AUTOSTART_INSTALL_DIR/start-cloudflared-gated.sh" --preflight-install-only >/dev/null || \
      fail "published Tunnel gate preflight did not pass"
  ensure_log_targets
  local previous_runtime_root previous_server_label server_candidate tunnel_candidate transaction_dir
  previous_runtime_root="$(runtime_root_from_plist "$LAUNCH_AGENT_PATH")"
  previous_server_label="$(server_label_for_runtime_root "$previous_runtime_root")"
  server_candidate="${LAUNCH_AGENT_PATH}.candidate.$$"
  tunnel_candidate="${TUNNEL_LAUNCH_AGENT_PATH}.candidate.$$"
  render_to_path server "$server_candidate" || fail "unable to render the candidate Supervisor LaunchAgent"
  if ! render_to_path tunnel "$tunnel_candidate"; then
    rm -f "$server_candidate"
    fail "unable to render the candidate Tunnel LaunchAgent"
  fi
  transaction_dir="$(mktemp -d "$(dirname "$LAUNCH_AGENT_PATH")/.PlanLoopMCP-8787-transaction.XXXXXX")" || fail "unable to prepare LaunchAgent rollback state"
  rotate_server_log
  if ! launch_agent_pair_install_transaction \
    "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_LABEL" "$TUNNEL_LAUNCH_AGENT_LABEL" \
    "$previous_server_label" "$SERVER_LAUNCHD_LABEL" \
    "$LAUNCH_AGENT_PATH" "$TUNNEL_LAUNCH_AGENT_PATH" \
    "$server_candidate" "$tunnel_candidate" "$transaction_dir"; then
    rm -f "$server_candidate" "$tunnel_candidate"
    if [[ "${LAUNCH_AGENT_ROLLBACK_RESULT:-NOT_NEEDED}" != "FAIL" ]]; then rm -rf "$transaction_dir"; fi
    fail "LaunchAgent transaction failed; see LAUNCH_AGENT_ROLLBACK result above"
  fi
  rm -f "$server_candidate" "$tunnel_candidate"
  if ! wait_for_8787_health 180 || ! verify_root_gate "$AUTOSTART_INSTALL_DIR/check-roots.mjs" || ! wait_for_tunnel_agent_process 30; then
    echo "Post-install health, Root Gate, or Tunnel launch verification failed; restoring prior LaunchAgents." >&2
    if launch_agent_pair_rollback_transaction \
      "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_LABEL" "$TUNNEL_LAUNCH_AGENT_LABEL" \
      "$LAUNCH_AGENT_PATH" "$TUNNEL_LAUNCH_AGENT_PATH" "$transaction_dir"; then
      rm -rf "$transaction_dir"
      fail "post-install verification failed; prior LaunchAgents were restored"
    fi
    fail "post-install verification failed and rollback is incomplete; preserve $transaction_dir"
  fi
  rm -rf "$transaction_dir"
  echo "Installed $LAUNCH_AGENT_LABEL and $TUNNEL_LAUNCH_AGENT_LABEL from Repo source."
  echo "Supervisor: $AUTOSTART_INSTALL_DIR/supervise-8787.mjs"
  echo "Root Checker: $AUTOSTART_INSTALL_DIR/check-roots.mjs"
  echo "Tunnel Gate: $AUTOSTART_INSTALL_DIR/start-cloudflared-gated.sh"
  echo "Source manifest: $STATE_DIR/source-install-manifest.json"
}

install_candidate_server_only() {
  NODE_BIN="$(find_node_bin)"
  preflight_candidate_server_only
  verify_root_gate "$AUTOSTART_SOURCE_DIR/check-roots.mjs"
  mcp_build_provenance_readback verify >/dev/null 2>&1 || \
    fail "approved candidate build provenance is missing or stale; refusing to rebuild during installation"
  prepare_launch_configuration
  stage_runtime_support

  # Keep the candidate's built Shared Contracts/Review Skills file dependencies
  # inside its versioned bundle. Do not replace them with mutable AppSupport
  # links, which could change the 9b rollback bundle's behavior.
  [[ -d "$STAGED_ROOT/node_modules/@planloop/shared-contracts" && ! -L "$STAGED_ROOT/node_modules/@planloop/shared-contracts" && \
    -f "$STAGED_ROOT/node_modules/@planloop/shared-contracts/dist/index.js" && \
    -f "$STAGED_ROOT/node_modules/@planloop/shared-contracts/dist/index.d.ts" ]] || \
    fail "candidate Shared Contracts dependency is not a versioned staged copy"
  if [[ -e "$STAGED_ROOT/node_modules/@planloop/review-skills" || -L "$STAGED_ROOT/node_modules/@planloop/review-skills" ]]; then
    [[ -d "$STAGED_ROOT/node_modules/@planloop/review-skills" && ! -L "$STAGED_ROOT/node_modules/@planloop/review-skills" ]] || \
      fail "candidate Review Skills dependency is not a versioned staged copy"
  fi

  verify_root_gate "$STAGED_ROOT/scripts/autostart-8787/check-roots.mjs"
  publish_runtime_bundle
  verify_root_gate "$AUTOSTART_INSTALL_DIR/check-roots.mjs"
  ensure_log_targets

  local previous_runtime_root previous_server_label server_candidate transaction_dir rollback_root rollback_archive
  previous_runtime_root="$(runtime_root_from_plist "$LAUNCH_AGENT_PATH")"
  previous_server_label="$(server_label_for_runtime_root "$previous_runtime_root")"
  server_candidate="${LAUNCH_AGENT_PATH}.candidate.$$"
  render_to_path server "$server_candidate" || fail "unable to render the candidate Supervisor LaunchAgent"
  transaction_dir="$(mktemp -d "$(dirname "$LAUNCH_AGENT_PATH")/.PlanLoopMCP-8787-server-transaction.XXXXXX")" || fail "unable to prepare Supervisor rollback state"
  rotate_server_log
  if ! launch_agent_server_install_transaction \
    "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_LABEL" \
    "$previous_server_label" "$SERVER_LAUNCHD_LABEL" \
    "$LAUNCH_AGENT_PATH" "$server_candidate" "$transaction_dir"; then
    rm -f "$server_candidate"
    if [[ "${LAUNCH_AGENT_ROLLBACK_RESULT:-NOT_NEEDED}" != "FAIL" ]]; then rm -rf "$transaction_dir"; fi
    fail "Supervisor transaction failed; Tunnel was not modified"
  fi

  if ! wait_for_8787_health 180 || ! verify_root_gate "$AUTOSTART_INSTALL_DIR/check-roots.mjs"; then
    echo "Post-install 8787 Health or Root Gate failed; restoring only the prior Supervisor." >&2
    if launch_agent_server_rollback_transaction \
      "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_LABEL" "$LAUNCH_AGENT_PATH" "$transaction_dir"; then
      rm -rf "$transaction_dir"
      fail "post-install verification failed; prior Supervisor was restored; Tunnel was not modified"
    fi
    fail "post-install verification failed and Supervisor rollback is incomplete; preserve $transaction_dir"
  fi
  rollback_root="$APPLICATION_SUPPORT_ROOT/rollback/8787"
  rollback_archive="$rollback_root/$BUNDLE_ID"
  if [[ -e "$rollback_archive" ]]; then rollback_archive="${rollback_archive}-$(date -u '+%Y%m%dT%H%M%SZ')-$$"; fi
  if mkdir -p "$rollback_root" && chmod 700 "$rollback_root" && mv "$transaction_dir" "$rollback_archive"; then
    chmod 700 "$rollback_archive" || true
    [[ ! -f "$rollback_archive/server.plist" ]] || chmod 600 "$rollback_archive/server.plist" || true
    [[ ! -f "$rollback_archive/transaction-state" ]] || chmod 600 "$rollback_archive/transaction-state" || true
  else
    rollback_archive="$transaction_dir"
  fi
  echo "Installed candidate Supervisor only; Tunnel LaunchAgent and process were not touched."
  echo "Supervisor: $AUTOSTART_INSTALL_DIR/supervise-8787.mjs"
  echo "Root Checker: $AUTOSTART_INSTALL_DIR/check-roots.mjs"
  echo "Bundle ID: $BUNDLE_ID"
  echo "Supervisor rollback snapshot: $rollback_archive"
  echo "Source manifest: $RUNTIME_ROOT/source-install-manifest.json"
}

rollback_server_only() {
  NODE_BIN="$(find_node_bin)"
  local snapshot_path="${2:-}"
  [[ -n "$snapshot_path" && -d "$snapshot_path" && ! -L "$snapshot_path" ]] || fail "a regular Supervisor rollback snapshot directory is required"
  local rollback_root_real snapshot_real previous_runtime_root previous_bundle_id
  rollback_root_real="$(realpath "$APPLICATION_SUPPORT_ROOT/rollback/8787" 2>/dev/null || true)"
  snapshot_real="$(realpath "$snapshot_path" 2>/dev/null || true)"
  [[ -n "$rollback_root_real" && -n "$snapshot_real" && "$snapshot_real" == "$rollback_root_real/"* ]] || \
    fail "rollback snapshot must be inside the local 8787 rollback directory"
  [[ -f "$snapshot_real/transaction-state" && ! -L "$snapshot_real/transaction-state" ]] || fail "Supervisor rollback state is missing"
  [[ -f "$snapshot_real/server.plist" && ! -L "$snapshot_real/server.plist" ]] || fail "previous Supervisor plist is unavailable; this snapshot represents an initially unloaded service"
  previous_runtime_root="$(runtime_root_from_plist "$snapshot_real/server.plist")"
  [[ -d "$previous_runtime_root" && -f "$previous_runtime_root/source-install-manifest.json" ]] || fail "previous versioned 8787 bundle is unavailable"
  previous_bundle_id="$("$NODE_BIN" -e 'const m=require(process.argv[1]);process.stdout.write(m.bundle_id||"")' "$previous_runtime_root/source-install-manifest.json")"
  [[ "$previous_bundle_id" == "$(basename "$previous_runtime_root")" ]] || fail "previous rollback bundle manifest does not match its path"

  launch_agent_server_rollback_transaction "$LAUNCH_DOMAIN" "$LAUNCH_AGENT_LABEL" "$LAUNCH_AGENT_PATH" "$snapshot_real" || \
    fail "Supervisor rollback transaction failed; preserve $snapshot_real"
  RUNTIME_ROOT="$previous_runtime_root"
  AUTOSTART_INSTALL_DIR="$RUNTIME_ROOT/scripts/autostart-8787"
  STATE_DIR="$RUNTIME_ROOT/.mcp-runtime/autostart-8787"
  RUNTIME_DIR="$RUNTIME_ROOT/.mcp-runtime"
  if ! wait_for_8787_health 180 || ! verify_root_gate "$AUTOSTART_INSTALL_DIR/check-roots.mjs"; then
    fail "previous Supervisor was restored but its health or Root Gate verification failed; Tunnel was not modified"
  fi
  echo "Supervisor rollback: PASS bundle=$previous_bundle_id; Tunnel was not modified"
}

validate_candidate_server_only() {
  NODE_BIN="$(find_node_bin)"
  preflight_candidate_server_only
  mcp_build_provenance_readback verify >/dev/null 2>&1 || \
    fail "approved candidate build provenance is missing or stale"
  prepare_launch_configuration
  verify_root_gate "$AUTOSTART_SOURCE_DIR/check-roots.mjs"
  local server_temporary
  server_temporary="$(mktemp)"
  trap 'rm -f "$server_temporary"' RETURN
  render_plist server > "$server_temporary"
  plutil -lint "$server_temporary" >/dev/null
  rm -f "$server_temporary"
  trap - RETURN
  echo "CANDIDATE_SOURCE_PREFLIGHT=PASS mode=supervisor-only canonical_runtime=$CANONICAL_REPO_ROOT"
  echo "Tunnel plist and process: NOT_TOUCHED"
}

validate_agent() {
  command -v plutil >/dev/null 2>&1 || fail "plutil is required to validate LaunchAgent plists"
  prepare_launch_configuration
  validate_canonical_repo_root
  verify_root_gate "$AUTOSTART_SOURCE_DIR/check-roots.mjs"
  local server_temporary tunnel_temporary
  server_temporary="$(mktemp)"
  tunnel_temporary="$(mktemp)"
  trap 'rm -f "$server_temporary" "$tunnel_temporary"' RETURN
  render_plist server > "$server_temporary"
  render_plist tunnel > "$tunnel_temporary"
  plutil -lint "$server_temporary"
  plutil -lint "$tunnel_temporary"
  rm -f "$server_temporary" "$tunnel_temporary"
  trap - RETURN
  echo "LaunchAgent plist syntax: PASS (Supervisor + Tunnel Gate)"
  echo "Repository Root mappings: ${#ROOT_MAPPINGS[@]}"
  echo "Evidence Root(s): included in Root Gate and excluded from repository mapping projection"
  echo "RunAtLoad: true; KeepAlive: SuccessfulExit=false"
}

stage_agent() {
  require_canonical_primary_worktree
  NODE_BIN="$(find_node_bin)"
  stage_runtime_support
}

uninstall_agent() {
  local installed_runtime_root installed_server_label
  installed_runtime_root="$(runtime_root_from_plist "$LAUNCH_AGENT_PATH")"
  installed_server_label="$(server_label_for_runtime_root "$installed_runtime_root")"
  launchctl bootout "$LAUNCH_DOMAIN/$LAUNCH_AGENT_LABEL" >/dev/null 2>&1 || true
  launchctl bootout "$LAUNCH_DOMAIN/$TUNNEL_LAUNCH_AGENT_LABEL" >/dev/null 2>&1 || true
  launchctl_remove_quiet "$installed_server_label"
  for plist in "$LAUNCH_AGENT_PATH" "$TUNNEL_LAUNCH_AGENT_PATH"; do
    if [[ -e "$plist" ]]; then rm -f "$plist"; fi
  done
  echo "Removed the 8787 Supervisor and Tunnel LaunchAgents (if loaded)."
}

status_agent() {
  local status=0
  launchctl print "$LAUNCH_DOMAIN/$LAUNCH_AGENT_LABEL" 2>/dev/null || status=$?
  launchctl print "$LAUNCH_DOMAIN/$TUNNEL_LAUNCH_AGENT_LABEL" 2>/dev/null || status=$?
  return "$status"
}

action="${1:-install}"
case "$action" in
  render)
    prepare_launch_configuration
    render_plist "${2:-server}"
    ;;
  stage)
    stage_agent
    ;;
  validate)
    validate_agent
    ;;
  install)
    install_agent
    ;;
  install-server-only-candidate)
    install_candidate_server_only
    ;;
  rollback-server-only)
    rollback_server_only "${1:-}" "${2:-}"
    ;;
  validate-server-only-candidate)
    validate_candidate_server_only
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
