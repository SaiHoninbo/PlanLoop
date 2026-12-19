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

mcp_normalize_dependency_root_self_link() {
  local dependency_root="$1"
  local staged_modules_root="$2"
  [[ -d "$dependency_root" && ! -L "$dependency_root" ]] || {
    echo "Dependency root must be a regular directory." >&2
    return 1
  }
  [[ -d "$staged_modules_root" && ! -L "$staged_modules_root" ]] || {
    echo "Staged dependency root must be a regular directory." >&2
    return 1
  }

  local source_link="$dependency_root/node_modules"
  [[ -L "$source_link" ]] || { printf 'NONE\n'; return 0; }

  local dependency_realpath source_link_realpath staged_link staged_link_realpath
  dependency_realpath="$(realpath "$dependency_root" 2>/dev/null || true)"
  source_link_realpath="$(realpath "$source_link" 2>/dev/null || true)"
  [[ -n "$dependency_realpath" && "$source_link_realpath" == "$dependency_realpath" ]] || {
    echo "Dependency node_modules link is not an exact self-reference; refusing to normalize it." >&2
    return 1
  }

  staged_link="$staged_modules_root/node_modules"
  if [[ -L "$staged_link" ]]; then
    staged_link_realpath="$(realpath "$staged_link" 2>/dev/null || true)"
    [[ "$staged_link_realpath" == "$dependency_realpath" ]] || {
      echo "Staged dependency node_modules link does not match the verified source self-reference." >&2
      return 1
    }
    rm -f "$staged_link" || return 1
  elif [[ -e "$staged_link" ]]; then
    echo "Unexpected materialized path at the staged dependency self-link." >&2
    return 1
  fi

  printf 'SELF_REFERENCE_NODE_MODULES_LINK_OMITTED\n'
}

find_node_bin() {
  local candidate
  for candidate in \
    "${NODE_BIN:-}" \
    "$(command -v node 2>/dev/null || true)" \
    "$HOME/Library/Application Support/PlanLoopMCP/toolchain/node/bin/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Missing required command: node" >&2
  return 1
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
  if [[ "$mode" == "verify" && -f "$ROOT_DIR/source-install-manifest.json" && ! -d "$ROOT_DIR/src" ]]; then
    "$node_bin" --input-type=module - "$ROOT_DIR" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const root = path.resolve(process.argv[2]);
const fail = message => { process.stderr.write(`${message}\n`); process.exit(1); };
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fileSha = file => sha(fs.readFileSync(file));
const safeFile = (relative, label) => {
  if (typeof relative !== "string" || !relative || path.isAbsolute(relative) || relative.split(/[\\/]/u).some(part => part === ".." || part === "")) fail(`${label}:unsafe-path`);
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(`${root}${path.sep}`)) fail(`${label}:path-escape`);
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label}:not-regular-file`);
  return { absolute, mode: stat.mode & 0o777 };
};
const treeEntries = directory => {
  const records = [];
  const visit = current => {
    for (const name of fs.readdirSync(current).sort()) {
      if (name.startsWith("._") || name === "__MACOSX") continue;
      const target = path.join(current, name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) fail(`PACKAGED_DIST_SYMLINK_REJECTED:${path.relative(root, target)}`);
      if (stat.isDirectory()) visit(target);
      else if (stat.isFile()) records.push([path.relative(directory, target), fileSha(target), stat.mode & 0o777]);
      else fail(`PACKAGED_DIST_SPECIAL_FILE_REJECTED:${path.relative(root, target)}`);
    }
  };
  visit(directory);
  return records;
};
const dependencyTreeEntries = directory => {
  const records = [];
  const rootReal = fs.realpathSync.native(directory);
  const visit = current => {
    for (const name of fs.readdirSync(current).sort()) {
      const target = path.join(current, name);
      const relative = path.relative(directory, target);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(target);
        const resolved = fs.realpathSync.native(target);
        const withinRoot = path.relative(rootReal, resolved);
        if (withinRoot === ".." || withinRoot.startsWith(`..${path.sep}`) || path.isAbsolute(withinRoot)) fail(`PACKAGED_DEPENDENCY_SYMLINK_ESCAPES_BUNDLE:${relative}`);
        records.push([relative, "symlink", linkTarget, stat.mode & 0o777]);
      } else if (stat.isDirectory()) {
        records.push([relative, "directory", stat.mode & 0o777]);
        visit(target);
      } else if (stat.isFile()) records.push([relative, "file", fileSha(target), stat.mode & 0o777]);
      else fail(`PACKAGED_DEPENDENCY_SPECIAL_FILE_REJECTED:${relative}`);
    }
  };
  visit(directory);
  return records;
};

let manifest;
try { manifest = JSON.parse(fs.readFileSync(path.join(root, "source-install-manifest.json"), "utf8")); }
catch { fail("PACKAGED_SOURCE_MANIFEST_INVALID"); }
const { bundle_id: bundleId, ...payload } = manifest ?? {};
if (manifest?.schema_version !== 1 || typeof bundleId !== "string" || !/^[a-f0-9]{64}$/u.test(bundleId) ||
    bundleId !== sha(JSON.stringify(payload)) || path.basename(root) !== bundleId) fail("PACKAGED_SOURCE_MANIFEST_IDENTITY_MISMATCH");
if (!Array.isArray(manifest.files) || manifest.files.length === 0 ||
    !/^[a-f0-9]{64}$/u.test(manifest.source_dist_sha256 || "") ||
    manifest.source_dist_sha256 !== manifest.staged_dist_sha256 ||
    !/^[a-f0-9]{40,64}$/u.test(manifest.source_head || "")) fail("PACKAGED_SOURCE_MANIFEST_INVALID");
for (const entry of manifest.files) {
  if (!entry || entry.source_sha256 !== entry.staged_sha256 || entry.source_mode !== entry.staged_mode || !/^[a-f0-9]{64}$/u.test(entry.source_sha256 || "")) fail("PACKAGED_SOURCE_FILE_MANIFEST_INVALID");
  const { absolute, mode } = safeFile(entry.path, "PACKAGED_SOURCE_FILE");
  if (fileSha(absolute) !== entry.staged_sha256 || mode !== entry.staged_mode) fail(`PACKAGED_SOURCE_FILE_MISMATCH:${entry.path}`);
}
for (const [name, expected] of [["package.json", manifest.package_manifest_sha256], ["package-lock.json", manifest.package_lock_sha256]]) {
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/u.test(expected) || fileSha(safeFile(name, "PACKAGED_MANIFEST").absolute) !== expected) fail(`PACKAGED_MANIFEST_MISMATCH:${name}`);
}
const distEntries = treeEntries(path.join(root, "dist"));
if (sha(JSON.stringify(distEntries)) !== manifest.staged_dist_sha256) fail("PACKAGED_DIST_DIGEST_MISMATCH");
const provenancePath = path.join(root, "dist", ".planloop-build-provenance.json");
let provenance;
try { provenance = JSON.parse(fs.readFileSync(provenancePath, "utf8")); } catch { fail("PACKAGED_BUILD_PROVENANCE_INVALID"); }
if (provenance?.schemaVersion !== 1 || provenance.algorithm !== "PLANLOOP_MCP_BUILD_FRESHNESS_V1" ||
    !/^[a-f0-9]{64}$/u.test(provenance.sourceSnapshotDigest || "") ||
    provenance.artifactSha256 !== fileSha(path.join(root, "dist", "index.js"))) fail("PACKAGED_BUILD_PROVENANCE_MISMATCH");

const dependencyRoot = manifest.dependency_root;
if (typeof dependencyRoot !== "string" || !path.isAbsolute(dependencyRoot) || dependencyRoot.startsWith("/Volumes/")) fail("PACKAGED_DEPENDENCY_ROOT_INVALID");
if (manifest.dependency_tree_normalization !== undefined &&
    !["NONE", "SELF_REFERENCE_NODE_MODULES_LINK_OMITTED"].includes(manifest.dependency_tree_normalization)) fail("PACKAGED_DEPENDENCY_NORMALIZATION_INVALID");
const modulesPath = path.join(root, "node_modules");
try {
  const modulesStat = fs.lstatSync(modulesPath);
  if (!modulesStat.isDirectory() || modulesStat.isSymbolicLink()) fail("PACKAGED_NODE_MODULES_NOT_LOCAL_DIRECTORY");
} catch { fail("PACKAGED_NODE_MODULES_BINDING_MISSING"); }
const dependencyLock = path.join(modulesPath, ".package-lock.json");
if (manifest.dependency_lock_sha256 === null) {
  if (fs.existsSync(dependencyLock)) fail("PACKAGED_DEPENDENCY_LOCK_UNEXPECTED");
} else if (typeof manifest.dependency_lock_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(manifest.dependency_lock_sha256) || fileSha(dependencyLock) !== manifest.dependency_lock_sha256) {
  fail("PACKAGED_DEPENDENCY_LOCK_MISMATCH");
}
if (typeof manifest.dependency_tree_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(manifest.dependency_tree_sha256) ||
    sha(JSON.stringify(dependencyTreeEntries(modulesPath))) !== manifest.dependency_tree_sha256) fail("PACKAGED_DEPENDENCY_TREE_MISMATCH");
process.stdout.write(`PACKAGED_BUILD_PROVENANCE=PASS bundle_id=${bundleId} source_head=${manifest.source_head}\n`);
NODE
    return $?
  fi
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
    // AppleDouble/resource-fork files are filesystem metadata, not compiler
    // inputs. Excluding them keeps the source digest aligned with the files
    // TypeScript actually consumes on SMB-backed worktrees.
    if (entry.name.startsWith("._") || entry.name === ".DS_Store" || entry.name === "__MACOSX") continue;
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

  repo_root="${PLANLOOP_CANONICAL_ROOT:-$(cd "$ROOT_DIR/../.." && pwd -P)}"
  repo_root="$(cd "$repo_root" && pwd -P)"
  durable_source="$repo_root/packages/shared-contracts"

  if [[ -f "$ROOT_DIR/source-install-manifest.json" && ! -d "$ROOT_DIR/src" ]]; then
    [[ -d "$durable_source" && ! -L "$durable_source" ]] || {
      echo "Packaged 8787 runtime cannot resolve the durable Shared Contracts source: $durable_source" >&2
      return 1
    }
    durable_target="$(realpath "$durable_source" 2>/dev/null || true)"
    [[ -n "$durable_target" ]] || { echo "Packaged 8787 runtime cannot canonicalize the Shared Contracts source." >&2; return 1; }
    if [[ -L "$dependency_link" ]]; then
      if [[ "$(realpath "$dependency_link" 2>/dev/null || true)" != "$durable_target" ]]; then
        echo "Packaged 8787 runtime Shared Contracts link differs from the durable Repo source." >&2
        return 1
      fi
      return 0
    fi
    if [[ ! -d "$dependency_link" || -L "$dependency_link" ]]; then
      echo "Packaged 8787 runtime Shared Contracts package is missing or has an unsupported filesystem type." >&2
      return 1
    fi
    local node_bin
    node_bin="$(find_node_bin)" || return 1
    if ! "$node_bin" --input-type=module - "$durable_target" "$dependency_link" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const [sourceRoot, installedRoot] = process.argv.slice(2);
const fail = code => { process.stderr.write(`${code}\n`); process.exit(1); };
const shaFile = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
let sourceManifest, installedManifest;
try {
  sourceManifest = JSON.parse(fs.readFileSync(path.join(sourceRoot, "package.json"), "utf8"));
  installedManifest = JSON.parse(fs.readFileSync(path.join(installedRoot, "package.json"), "utf8"));
} catch { fail("PACKAGED_SHARED_CONTRACTS_MANIFEST_UNREADABLE"); }
if (JSON.stringify(sourceManifest) !== JSON.stringify(installedManifest) ||
    sourceManifest?.name !== "@planloop/shared-contracts" ||
    Object.keys(sourceManifest?.exports ?? {}).some(key => key !== ".") ||
    sourceManifest?.exports?.["."]?.import !== "./dist/index.js" ||
    sourceManifest?.exports?.["."]?.types !== "./dist/index.d.ts") fail("PACKAGED_SHARED_CONTRACTS_MANIFEST_MISMATCH");
for (const relative of ["dist/index.js", "dist/index.d.ts"]) {
  const sourceFile = path.join(sourceRoot, relative);
  const installedFile = path.join(installedRoot, relative);
  for (const file of [sourceFile, installedFile]) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail(`PACKAGED_SHARED_CONTRACTS_FILE_INVALID:${relative}`);
  }
  if (shaFile(sourceFile) !== shaFile(installedFile)) fail(`PACKAGED_SHARED_CONTRACTS_FILE_MISMATCH:${relative}`);
}
NODE
    then
      echo "Packaged 8787 runtime Shared Contracts copy differs from the durable Repo source; dependencies were not changed." >&2
      return 1
    fi
    return 0
  fi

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

ensure_8787_runtime_ready() {
  if [[ -f "$ROOT_DIR/source-install-manifest.json" && ! -d "$ROOT_DIR/src" ]]; then
    ensure_persistent_shared_contracts_dependency || return 1
    mcp_build_provenance_readback verify || {
      echo "Packaged 8787 build provenance failed; refusing to build from an incomplete runtime bundle." >&2
      return 1
    }
    return 0
  fi

  if [[ "${PORT:-}" == "$LEGACY_LOCAL_PORT" ]]; then
    ensure_shared_contracts_build || return 1
    ensure_persistent_shared_contracts_dependency || return 1
  fi
  ensure_fresh_build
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

  local ripgrep_bin expected_trace_path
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
  if [[ "${PORT:-}" == "$LEGACY_LOCAL_PORT" && -n "${PLANLOOP_MCP_TRACE_PATH:-}" ]]; then
    expected_trace_path="$RUNTIME_DIR/mcp-trace.jsonl"
    [[ "$PLANLOOP_MCP_TRACE_PATH" == "$expected_trace_path" ]] || {
      echo "PLANLOOP_MCP_TRACE_PATH must match the managed 8787 runtime trace file." >&2
      return 1
    }
    launch_env+=("PLANLOOP_MCP_TRACE_PATH=$expected_trace_path")
  fi
  # The sidecar is advisory metadata only, but the local lane must retain its
  # explicit path across launchd's scrubbed environment so LOCAL_ONLY can
  # filter classified active targets. Managed 8888 never relies on it.
  if [[ -n "${MCP_PROJECT_TARGETS_FILE:-}" ]]; then
    launch_env+=("MCP_PROJECT_TARGETS_FILE=$MCP_PROJECT_TARGETS_FILE")
  fi
  if [[ -n "${PLANLOOP_CANONICAL_ROOT:-}" ]]; then
    launch_env+=("PLANLOOP_CANONICAL_ROOT=$PLANLOOP_CANONICAL_ROOT")
  fi
  if [[ -n "${PLANLOOP_CANONICAL_ROOT:-}" ]]; then
    launch_env+=("PLANLOOP_CANONICAL_ROOT=$PLANLOOP_CANONICAL_ROOT")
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
