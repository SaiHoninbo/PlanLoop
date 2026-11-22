#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.mcp-runtime"
MCP_BUILD_PROVENANCE_FILE="$ROOT_DIR/dist/.planloop-build-provenance.json"
MCP_BUILD_REBUILT=0
# These lanes are part of the cross-component contract. Do not make them
# environment-overridable: the TypeScript admission gate and Desktop
# descriptor must agree with the shell launchers.
LEGACY_LOCAL_PORT=8787
MANAGED_RUNTIME_PORT=8888
SERVER_LOG="$RUNTIME_DIR/server.log"
SERVER_PID_FILE="$RUNTIME_DIR/server.pid"
CURRENT_ROOT_FILE="$RUNTIME_DIR/current-root.txt"
CURRENT_ROOTS_FILE="$RUNTIME_DIR/current-roots.txt"
TUNNEL_LOG="$RUNTIME_DIR/cloudflared.log"
TUNNEL_PID_FILE="$RUNTIME_DIR/cloudflared.pid"
URL_FILE="$RUNTIME_DIR/connector-url.txt"
TUNNEL_TOKEN_RUNTIME_FILE="$RUNTIME_DIR/cloudflared-token.txt"
ACCESS_IDENTITY_BINDING_DEFAULT_PATH="$ROOT_DIR/config/access-identity-binding.json"

load_access_identity_binding() {
  local binding_path="${PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE:-$ACCESS_IDENTITY_BINDING_DEFAULT_PATH}"
  if [[ "$binding_path" != /* ]]; then
    echo "PLANLOOP_MCP_ACCESS_IDENTITY_BINDING_FILE must be an absolute path." >&2
    return 1
  fi
  if [[ ! -f "$binding_path" || -L "$binding_path" ]]; then
    echo "Access identity binding must be a regular, non-symlink file: $binding_path" >&2
    return 1
  fi

  local node_bin
  node_bin="$(find_node_bin)"
  local binding_record
  if ! binding_record="$("$node_bin" --input-type=module - "$binding_path" <<'NODE'
import fs from "node:fs";
import crypto from "node:crypto";

const filePath = process.argv[2];
const fail = message => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

let binding;
try {
  binding = JSON.parse(fs.readFileSync(filePath, "utf8"));
} catch {
  fail("binding JSON could not be read or parsed");
}

if (!binding || Array.isArray(binding) || typeof binding !== "object") {
  fail("binding must be a JSON object");
}

const expectedKeys = [
  "schemaVersion",
  "bindingRevision",
  "teamDomain",
  "publicOrigin",
  "canonicalAudience",
  "canonicalAudienceLength",
  "canonicalAudienceDigest",
].sort();
const actualKeys = Object.keys(binding).sort();
if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
  fail("binding contains an unexpected or missing field");
}

if (binding.schemaVersion !== 1) fail("binding schemaVersion must be 1");
if (!Number.isSafeInteger(binding.bindingRevision) || binding.bindingRevision < 1) {
  fail("binding bindingRevision must be a positive integer");
}

const validateOrigin = (name, value) => {
  if (typeof value !== "string" || !value.trim()) fail(`binding ${name} must be an HTTPS origin`);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(`binding ${name} must be an HTTPS origin`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "" && parsed.pathname !== "/") || parsed.origin !== value) {
    fail(`binding ${name} must be a canonical credential-free HTTPS origin`);
  }
};
validateOrigin("teamDomain", binding.teamDomain);
validateOrigin("publicOrigin", binding.publicOrigin);

const audience = binding.canonicalAudience;
if (typeof audience !== "string" || !audience || audience.length > 64 || !/^[A-Za-z0-9._:-]+$/u.test(audience)) {
  fail("binding canonicalAudience must be a bounded audience tag");
}
if (!Number.isSafeInteger(binding.canonicalAudienceLength) || binding.canonicalAudienceLength !== audience.length) {
  fail("binding canonicalAudienceLength does not match canonicalAudience");
}

const digest = crypto.createHash("sha256").update(audience, "utf8").digest("hex");
if (typeof binding.canonicalAudienceDigest !== "string" || !/^[a-f0-9]{64}$/u.test(binding.canonicalAudienceDigest) || binding.canonicalAudienceDigest !== digest) {
  fail("binding canonicalAudienceDigest does not match canonicalAudience");
}

process.stdout.write([
  binding.teamDomain,
  binding.publicOrigin,
  audience,
  String(binding.bindingRevision),
  String(binding.canonicalAudienceLength),
  binding.canonicalAudienceDigest,
].join("\t"));
NODE
)"; then
    echo "Invalid access identity binding: $binding_path" >&2
    return 1
  fi

  local team_domain public_origin audience revision audience_length audience_digest
  IFS=$'\t' read -r team_domain public_origin audience revision audience_length audience_digest <<< "$binding_record"
  if [[ -z "$team_domain" || -z "$public_origin" || -z "$audience" || -z "$revision" || -z "$audience_length" || -z "$audience_digest" ]]; then
    echo "Invalid access identity binding readback: $binding_path" >&2
    return 1
  fi

  ACCESS_IDENTITY_BINDING_PATH="$binding_path"
  ACCESS_IDENTITY_BINDING_TEAM_DOMAIN="$team_domain"
  ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN="$public_origin"
  ACCESS_IDENTITY_BINDING_AUDIENCE="$audience"
  ACCESS_IDENTITY_BINDING_REVISION="$revision"
  ACCESS_IDENTITY_BINDING_AUDIENCE_LENGTH="$audience_length"
  ACCESS_IDENTITY_BINDING_AUDIENCE_DIGEST="$audience_digest"
  export ACCESS_IDENTITY_BINDING_PATH
  export ACCESS_IDENTITY_BINDING_TEAM_DOMAIN
  export ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN
  export ACCESS_IDENTITY_BINDING_AUDIENCE
  export ACCESS_IDENTITY_BINDING_REVISION
  export ACCESS_IDENTITY_BINDING_AUDIENCE_LENGTH
  export ACCESS_IDENTITY_BINDING_AUDIENCE_DIGEST
}

apply_access_identity_binding() {
  if ! load_access_identity_binding; then
    return 1
  fi

  if [[ "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN+x}" == x && "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN}" != "$ACCESS_IDENTITY_BINDING_TEAM_DOMAIN" ]]; then
    echo "MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN conflicts with the access identity binding." >&2
    return 1
  fi
  if [[ "${MCP_CLOUDFLARE_ACCESS_AUDIENCE+x}" == x && "${MCP_CLOUDFLARE_ACCESS_AUDIENCE}" != "$ACCESS_IDENTITY_BINDING_AUDIENCE" ]]; then
    echo "MCP_CLOUDFLARE_ACCESS_AUDIENCE conflicts with the access identity binding." >&2
    return 1
  fi
  if [[ "${MCP_PUBLIC_ORIGIN+x}" == x && "${MCP_PUBLIC_ORIGIN}" != "$ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN" ]]; then
    echo "MCP_PUBLIC_ORIGIN conflicts with the access identity binding." >&2
    return 1
  fi

  MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN="$ACCESS_IDENTITY_BINDING_TEAM_DOMAIN"
  MCP_CLOUDFLARE_ACCESS_AUDIENCE="$ACCESS_IDENTITY_BINDING_AUDIENCE"
  MCP_PUBLIC_ORIGIN="$ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN"
  export MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN
  export MCP_CLOUDFLARE_ACCESS_AUDIENCE
  export MCP_PUBLIC_ORIGIN
}

access_identity_binding_readback() {
  if ! load_access_identity_binding; then
    return 1
  fi

  printf 'bindingPath=%s\n' "$ACCESS_IDENTITY_BINDING_PATH"
  printf 'schemaVersion=1\n'
  printf 'bindingRevision=%s\n' "$ACCESS_IDENTITY_BINDING_REVISION"
  printf 'teamDomain=%s\n' "$ACCESS_IDENTITY_BINDING_TEAM_DOMAIN"
  printf 'publicOrigin=%s\n' "$ACCESS_IDENTITY_BINDING_PUBLIC_ORIGIN"
  printf 'canonicalAudienceLength=%s\n' "$ACCESS_IDENTITY_BINDING_AUDIENCE_LENGTH"
  printf 'canonicalAudienceDigest=%s\n' "$ACCESS_IDENTITY_BINDING_AUDIENCE_DIGEST"
}

reject_managed_configuration_on_legacy_port() {
  local port="$1"
  [[ "$port" == "$LEGACY_LOCAL_PORT" ]] || return 0

  if [[ "${MCP_ACCESS_EXCHANGE_MODE:-false}" == "true" ||
        "${MCP_CONTROLLED_MODE:-false}" == "true" ||
        -n "${MCP_CONTROL_PLANE_URL:-}" ||
        -n "${MCP_ENDPOINT_IDENTITY:-}" ||
        -n "${MCP_DEVICE_REPO_MAPPINGS_FILE:-}" ||
        -n "${MCP_LOCAL_ROOT_APPROVALS_FILE:-}" ||
        "${MCP_REQUIRE_REPO_PROVENANCE:-false}" == "true" ]]; then
    echo "Legacy port ${LEGACY_LOCAL_PORT} cannot carry managed Cloud authority; use managed port ${MANAGED_RUNTIME_PORT}." >&2
    return 1
  fi
}

launchctl_scope_suffix() {
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$ROOT_DIR" | shasum -a 256 | awk '{print substr($1, 1, 12)}'
    return 0
  fi

  if command -v md5 >/dev/null 2>&1; then
    printf '%s' "$ROOT_DIR" | md5 | awk '{print $NF}'
    return 0
  fi

  printf '%s' "$ROOT_DIR" | cksum | awk '{print $1}'
}

LAUNCHCTL_SCOPE_SUFFIX="$(launchctl_scope_suffix)"
SERVER_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${LAUNCHCTL_SCOPE_SUFFIX}.server"
TUNNEL_LAUNCHD_LABEL="tech.foodiebro.readonly-filesystem-mcp.${LAUNCHCTL_SCOPE_SUFFIX}.tunnel"

find_node_bin() {
  local candidate
  for candidate in "${NODE_BIN:-}" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: node" >&2
  exit 1
}

# A present dist/index.js is not sufficient evidence that the launcher is
# running the current source. Keep a deterministic provenance record next to
# the ignored build output and fail closed when it is absent, stale, malformed,
# or inconsistent with the artifact bytes. This is freshness evidence only;
# it never grants authority or changes the source.
mcp_build_provenance_readback() {
  local mode="$1"
  local node_bin
  node_bin="$(find_node_bin)"
  "$node_bin" --input-type=module - "$ROOT_DIR" "$MCP_BUILD_PROVENANCE_FILE" "$mode" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const [root, provenancePath, mode] = process.argv.slice(2);
const sourceRoot = path.join(root, "src");
const artifactPath = path.join(root, "dist", "index.js");
const algorithm = "PLANLOOP_MCP_BUILD_FRESHNESS_V1";
const fail = message => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const files = [];
const walk = (directory, relative = "") => {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  } catch {
    fail(`Unable to read MCP source directory: ${directory}`);
  }
  for (const entry of entries) {
    const entryRelative = relative ? path.join(relative, entry.name) : entry.name;
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`MCP source freshness does not accept symlinked inputs: ${entryRelative}`);
    if (entry.isDirectory()) walk(entryPath, entryRelative);
    else if (entry.isFile()) files.push(entryRelative);
    else fail(`MCP source freshness does not accept special input: ${entryRelative}`);
  }
};

if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) fail("MCP source directory is missing.");
walk(sourceRoot, "src");
for (const relative of ["package.json", "package-lock.json", "tsconfig.json"]) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) fail(`MCP build freshness input is missing: ${relative}`);
  files.push(relative);
}
files.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);

const sourceHash = crypto.createHash("sha256");
for (const relative of files) {
  sourceHash.update(relative, "utf8");
  sourceHash.update("\0", "utf8");
  sourceHash.update(fs.readFileSync(path.join(root, relative)));
  sourceHash.update("\0", "utf8");
}
const sourceSnapshotDigest = sourceHash.digest("hex");
if (!fs.existsSync(artifactPath) || !fs.statSync(artifactPath).isFile()) fail("MCP build artifact is missing: dist/index.js");
const artifactSha256 = crypto.createHash("sha256").update(fs.readFileSync(artifactPath)).digest("hex");
const expected = { schemaVersion: 1, algorithm, sourceSnapshotDigest, artifactSha256 };

if (mode === "write") {
  const temporaryPath = `${provenancePath}.tmp.${process.pid}`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(expected)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporaryPath, provenancePath);
  process.exit(0);
}
if (mode !== "verify") fail(`Unknown MCP build freshness mode: ${mode}`);
let recorded;
try {
  recorded = JSON.parse(fs.readFileSync(provenancePath, "utf8"));
} catch {
  fail("MCP build provenance is missing or invalid JSON.");
}
const keys = Object.keys(recorded ?? {}).sort();
const expectedKeys = Object.keys(expected).sort();
if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) fail("MCP build provenance has unexpected or missing fields.");
for (const key of expectedKeys) if (recorded[key] !== expected[key]) fail(`MCP build freshness mismatch: ${key}`);
NODE
}

write_mcp_build_provenance() {
  mkdir -p "$(dirname "$MCP_BUILD_PROVENANCE_FILE")"
  mcp_build_provenance_readback write
}

ensure_fresh_build() {
  local artifact="$ROOT_DIR/dist/index.js"
  local needs_build=0
  MCP_BUILD_REBUILT=0
  if [[ ! -f "$artifact" ]]; then
    echo "Build output missing. Running npm run build..."
    needs_build=1
  elif [[ ! -f "$MCP_BUILD_PROVENANCE_FILE" ]] || ! mcp_build_provenance_readback verify >/dev/null 2>&1; then
    echo "Build output freshness is not proven. Running npm run build..."
    needs_build=1
  fi
  if [[ "$needs_build" -eq 1 ]]; then
    (cd "$ROOT_DIR" && npm run build)
    write_mcp_build_provenance
    MCP_BUILD_REBUILT=1
  fi
  if ! mcp_build_provenance_readback verify; then
    echo "MCP build freshness verification failed; refusing to launch." >&2
    return 1
  fi
}

# The persistent 8787 lane consumes the repo-local Shared Contracts package via
# its built `dist` entrypoint.  Keep that artifact synchronized with source
# before compiling the MCP runtime; otherwise TypeScript can resolve an older
# package surface and fail with misleading "has no exported member" errors.
ensure_shared_contracts_build() {
  local shared_contracts_root="${PLANLOOP_SHARED_CONTRACTS_ROOT:-$ROOT_DIR/../../packages/shared-contracts}"
  local shared_tsc_bin="$shared_contracts_root/node_modules/.bin/tsc"

  if [[ ! -x "$shared_tsc_bin" ]]; then
    echo "Missing local Shared Contracts TypeScript compiler: $shared_tsc_bin" >&2
    echo "Install the existing workspace dependencies before starting; startup never installs or changes dependencies." >&2
    return 1
  fi

  echo "Building PlanLoop Shared Contracts runtime..."
  npm --prefix "$shared_contracts_root" run build
}

find_ripgrep_bin() {
  local candidate
  for candidate in "${MCP_RG_BIN:-}" "$(command -v rg 2>/dev/null || true)" /opt/homebrew/bin/rg /usr/local/bin/rg; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: rg" >&2
  echo "Set MCP_RG_BIN or install ripgrep before starting the MCP server." >&2
  exit 1
}

find_cloudflared_bin() {
  local candidate
  for candidate in \
    "${CLOUDFLARED_BIN:-}" \
    "$(command -v cloudflared 2>/dev/null || true)" \
    "$ROOT_DIR/.bin/cloudflared" \
    "$HOME/.local/bin/cloudflared" \
    "$HOME/bin/cloudflared" \
    "$HOME/.homebrew/bin/cloudflared" \
    /opt/homebrew/bin/cloudflared \
    /usr/local/bin/cloudflared \
    /usr/bin/cloudflared; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: cloudflared" >&2
  echo "Searched CLOUDFLARED_BIN, PATH, the MCP .bin directory, user-local bin directories, and common Homebrew paths." >&2
  echo "Install Cloudflare's tunnel client, or set CLOUDFLARED_BIN to an executable absolute path." >&2
  echo "Example: CLOUDFLARED_BIN=/absolute/path/cloudflared \"$ROOT_DIR/MCP Root Manager.command\"" >&2
  exit 1
}

# The 8787 lane is a persistent, repo-local runtime. npm's file: dependency
# is normally represented by a symlink, so a symlink created while building a
# disposable worktree can outlive that worktree and leave launchd restarting a
# server that can never resolve @planloop/shared-contracts. Keep this guard at
# the startup owner and bind it to the durable source package, not to a path
# prefix such as /private/tmp.
ensure_persistent_shared_contracts_dependency() {
  local dependency_link="$ROOT_DIR/node_modules/@planloop/shared-contracts"
  local repo_root durable_source durable_target resolved_target

  repo_root="$(cd "$ROOT_DIR/../.." && pwd -P)"
  durable_source="$repo_root/packages/shared-contracts"

  if [[ ! -d "$durable_source" || -L "$durable_source" ]]; then
    echo "Persistent 8787 runtime requires the durable Shared Contracts source: $durable_source" >&2
    echo "The stable repo-local dependency is missing or is itself a symlink; refusing to guess another worktree." >&2
    return 1
  fi
  durable_target="$(realpath "$durable_source" 2>/dev/null || true)"
  if [[ -z "$durable_target" || "$durable_target" != "$durable_source" ||
        ! -f "$durable_target/package.json" || ! -f "$durable_target/dist/index.js" ]]; then
    echo "Persistent 8787 runtime Shared Contracts source is incomplete or not durably rooted: $durable_source" >&2
    return 1
  fi

  if [[ -L "$dependency_link" ]]; then
    resolved_target="$(realpath "$dependency_link" 2>/dev/null || true)"
    if [[ "$resolved_target" == "$durable_target" ]]; then
      return 0
    fi

    echo "Repairing stale 8787 Shared Contracts link: $dependency_link" >&2
    echo "  observed target: ${resolved_target:-MISSING}" >&2
    rm -f "$dependency_link"
  elif [[ -e "$dependency_link" ]]; then
    echo "Persistent 8787 Shared Contracts dependency must be a symlink to the durable repo-local source: $dependency_link" >&2
    echo "A regular file or directory is not replaced automatically; refusing to overwrite it." >&2
    return 1
  else
    echo "Materializing missing 8787 Shared Contracts link: $dependency_link" >&2
  fi

  mkdir -p "$(dirname "$dependency_link")"
  ln -s "$durable_target" "$dependency_link"
  resolved_target="$(realpath "$dependency_link" 2>/dev/null || true)"
  if [[ "$resolved_target" != "$durable_target" ]]; then
    echo "Persistent 8787 Shared Contracts link verification failed." >&2
    return 1
  fi
}

launchctl_remove_quiet() {
  launchctl remove "$1" >/dev/null 2>&1 || true
}

launchctl_job_pid() {
  local label="$1"
  launchctl list | awk -v target="$label" '$3 == target { print $1 }'
}

write_pid_file_for_label() {
  local label="$1"
  local pid_file="$2"
  local pid=""

  for _ in {1..20}; do
    pid="$(launchctl_job_pid "$label" || true)"
    if [[ -n "$pid" && "$pid" != "-" ]]; then
      printf '%s\n' "$pid" > "$pid_file"
      return 0
    fi
    sleep 0.25
  done

  rm -f "$pid_file"
  return 1
}

submit_launchctl_job() {
  local label="$1"
  local stdout_path="$2"
  local stderr_path="$3"
  shift 3

  mkdir -p "$RUNTIME_DIR"
  : > "$stdout_path"
  if [[ "$stderr_path" != "$stdout_path" ]]; then
    : > "$stderr_path"
  fi

  launchctl_remove_quiet "$label"
  launchctl submit -l "$label" -o "$stdout_path" -e "$stderr_path" -- "$@"
}

submit_mcp_server_job() {
  local label="$1"
  local stdout_path="$2"
  local stderr_path="$3"
  local node_bin="$4"
  shift 4

  local ripgrep_bin
  local ripgrep_dir
  local -a launch_env
  ripgrep_bin="$(find_ripgrep_bin)"
  ripgrep_dir="$(dirname "$ripgrep_bin")"
  launch_env=(
    "MCP_RG_BIN=$ripgrep_bin"
    "PATH=$ripgrep_dir:$RUNTIME_DIR:/usr/bin:/bin"
    "NODE_OPTIONS=--preserve-symlinks"
  )
  # Only the public 8787 mcp-local lane opts into the modern MCP protocol.
  # Keep this out of the managed 8888 launch even if an inherited shell
  # environment happens to contain the opt-in flag.
  if [[ "${PORT:-}" == "$LEGACY_LOCAL_PORT" && "${PLANLOOP_MCP_MODERN_RUNTIME_ENABLED:-}" == "true" ]]; then
    launch_env+=("PLANLOOP_MCP_MODERN_RUNTIME_ENABLED=true")
  fi
  # The sidecar is advisory metadata only, but the local lane must retain its
  # explicit path across launchd's scrubbed environment so LOCAL_ONLY can
  # filter classified active targets. Managed 8888 never relies on it.
  if [[ -n "${MCP_PROJECT_TARGETS_FILE:-}" ]]; then
    launch_env+=("MCP_PROJECT_TARGETS_FILE=$MCP_PROJECT_TARGETS_FILE")
  fi
  # Optional 8787 mcp-local bearer guard.  Pass only the owner-readable token
  # file path; the secret itself is read by the Node process and is never put
  # in launch arguments, logs, or status payloads.
  if [[ -n "${MCP_LOCAL_AUTH_TOKEN_FILE:-}" ]]; then
    launch_env+=("MCP_LOCAL_AUTH_TOKEN_FILE=$MCP_LOCAL_AUTH_TOKEN_FILE")
  fi
  # Cloudflare Access Managed OAuth configuration is non-secret routing and
  # verification metadata. Pass it through launchd so the 8787 origin sees the
  # same explicit mode after a restart; the signed assertion itself is sent by
  # Cloudflare at request time and is never persisted here.
  if [[ -n "${MCP_LOCAL_AUTH_MODE:-}" ]]; then
    launch_env+=("MCP_LOCAL_AUTH_MODE=$MCP_LOCAL_AUTH_MODE")
  fi
  if [[ -n "${MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN:-}" ]]; then
    launch_env+=("MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN=$MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN")
  fi
  if [[ -n "${MCP_CLOUDFLARE_ACCESS_AUDIENCE:-}" ]]; then
    launch_env+=("MCP_CLOUDFLARE_ACCESS_AUDIENCE=$MCP_CLOUDFLARE_ACCESS_AUDIENCE")
  fi
  if [[ -n "${MCP_PUBLIC_ORIGIN:-}" ]]; then
    launch_env+=("MCP_PUBLIC_ORIGIN=$MCP_PUBLIC_ORIGIN")
  fi
  if [[ -n "${MCP_OAUTH_SCOPES:-}" ]]; then
    launch_env+=("MCP_OAUTH_SCOPES=$MCP_OAUTH_SCOPES")
  fi
  # The original Cloudflare authenticated 8787 resource uses this public
  # Cloud origin for the end-user's PM tools. The signed assertion itself is
  # never persisted or written into the launch arguments.
  if [[ "${PORT:-}" == "$LEGACY_LOCAL_PORT" && -n "${MCP_LOCAL_PM_CLOUD_ORIGIN:-}" ]]; then
    launch_env+=("MCP_LOCAL_PM_CLOUD_ORIGIN=$MCP_LOCAL_PM_CLOUD_ORIGIN")
  fi

  submit_launchctl_job \
    "$label" \
    "$stdout_path" \
    "$stderr_path" \
    /usr/bin/env \
    "${launch_env[@]}" \
    "$node_bin" \
    "$@"
}

stop_launchctl_job() {
  local label="$1"
  local pid_file="$2"
  local human_label="$3"

  local pid_before=""
  pid_before="$(launchctl_job_pid "$label" || true)"
  launchctl_remove_quiet "$label"

  if [[ -n "$pid_before" && "$pid_before" != "-" ]]; then
    echo "Stopped $human_label (pid $pid_before)."
    rm -f "$pid_file"
    return 0
  fi

  if [[ -f "$pid_file" ]]; then
    echo "Removed stale $human_label pid file."
  fi

  rm -f "$pid_file"
}

launchctl_job_running() {
  local pid
  pid="$(launchctl_job_pid "$1" || true)"
  if [[ -n "$pid" && "$pid" != "-" ]]; then
    return 0
  fi

  # `launchctl list` can omit submitted GUI jobs even while they are running.
  # Use the authoritative per-job printout as a bounded fallback so the
  # manager does not report a healthy named tunnel as stopped.
  launchctl print "gui/$(id -u)/$1" 2>/dev/null | grep -Fq -- "state = running"
}

tunnel_job_running() {
  launchctl_job_running "$TUNNEL_LAUNCHD_LABEL"
}

server_job_running() {
  launchctl_job_running "$SERVER_LAUNCHD_LABEL"
}

prepare_tunnel_token_file() {
  local configured_path="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT_DIR/cloudflared/tunnel-token.txt}"

  if [[ -f "$configured_path" ]]; then
    printf '%s\n' "$configured_path"
    return 0
  fi

  if [[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
    mkdir -p "$RUNTIME_DIR"
    local previous_umask
    previous_umask="$(umask)"
    umask 077
    printf '%s\n' "$CLOUDFLARE_TUNNEL_TOKEN" > "$TUNNEL_TOKEN_RUNTIME_FILE"
    chmod 600 "$TUNNEL_TOKEN_RUNTIME_FILE"
    umask "$previous_umask"
    printf '%s\n' "$TUNNEL_TOKEN_RUNTIME_FILE"
    return 0
  fi

  return 1
}

start_named_tunnel_job() {
  submit_launchctl_job \
    "$TUNNEL_LAUNCHD_LABEL" \
    "$TUNNEL_LOG" \
    "$TUNNEL_LOG" \
    "$ROOT_DIR/scripts/run-named-tunnel.sh"
  write_pid_file_for_label "$TUNNEL_LAUNCHD_LABEL" "$TUNNEL_PID_FILE" || true
}
