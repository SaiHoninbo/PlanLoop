#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MUTATE="$SOURCE_ROOT/scripts/mutate-mcp-roots.mjs"
NODE_BIN="$(command -v node)"
TMP_ROOT="$(mktemp -d)"
PRIVATE_TMP_ROOT="$(mktemp -d /private/tmp/planloop-mcp-root-test.XXXXXX)"
trap 'rm -rf "$TMP_ROOT" "$PRIVATE_TMP_ROOT"' EXIT

new_state() {
  local root="$1"
  printf '# roots\n' >"$root/mcp-roots.conf"
  printf '%s\n' '{"schemaVersion":1,"targets":[]}' >"$root/mcp-project-targets.json"
}

add() {
  local root="$1" alias="$2" path_value="$3" root_type="$4"
  shift 4
  MCP_ROOT_ALIAS="$alias" node "$MUTATE" add "$path_value" "$root/mcp-roots.conf" "$root/mcp-project-targets.json" "--root-type=$root_type" --confirm-root "$@"
}

expect_rejected() {
  local output_file="$1"
  shift
  set +e
  "$@" >"$output_file" 2>&1
  local status=$?
  set -e
  [[ "$status" -ne 0 ]]
}

# Protected filesystem roots stay denied while one explicitly selected child
# below /private/tmp can be authorized through a symlink and is persisted by
# its canonical path only.
new_state "$PRIVATE_TMP_ROOT"
for unsafe_root in / /private /private/tmp /etc /var /System /Library "$HOME"; do
  [[ -d "$unsafe_root" ]] || continue
  expect_rejected "$TMP_ROOT/unsafe-root.out" node "$MUTATE" inspect "$unsafe_root" "$PRIVATE_TMP_ROOT/mcp-roots.conf" "$PRIVATE_TMP_ROOT/mcp-project-targets.json"
  grep -Fq '拒絕使用危險 root path' "$TMP_ROOT/unsafe-root.out"
done
PRIVATE_CANDIDATE="$PRIVATE_TMP_ROOT/engineering-evidence"
PRIVATE_CANDIDATE_LINK="$PRIVATE_TMP_ROOT/engineering-evidence-link"
mkdir -p "$PRIVATE_CANDIDATE"
printf 'PRIVATE_TMP_EVIDENCE_MARKER\n' >"$PRIVATE_CANDIDATE/proof.txt"
ln -s "$PRIVATE_CANDIDATE" "$PRIVATE_CANDIDATE_LINK"
MCP_ROOT_ALIAS=private_tmp node "$MUTATE" add "$PRIVATE_CANDIDATE_LINK" "$PRIVATE_TMP_ROOT/mcp-roots.conf" "$PRIVATE_TMP_ROOT/mcp-project-targets.json" --root-type=directory --confirm-root >"$TMP_ROOT/private-tmp-add.out"
grep -Fq 'READBACK=PASS' "$TMP_ROOT/private-tmp-add.out"
grep -Fq "private_tmp=$PRIVATE_CANDIDATE" "$PRIVATE_TMP_ROOT/mcp-roots.conf"
node - "$PRIVATE_TMP_ROOT/mcp-project-targets.json" "$PRIVATE_CANDIDATE" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const canonical = fs.realpathSync.native(process.argv[3]);
const target = payload.targets.find(item => item.alias === "private_tmp");
if (!target || target.kind !== "directory" || target.status !== "ACTIVE" || target.canonical_path !== canonical) process.exit(1);
if (target.canonical_path === "/private" || target.canonical_path === "/private/tmp") process.exit(1);
NODE
PRIVATE_ROOT_AUDIT="$PRIVATE_TMP_ROOT/mcp-roots.conf.audit.jsonl"
node - "$PRIVATE_ROOT_AUDIT" "$PRIVATE_CANDIDATE" <<'NODE'
const fs = require("node:fs");
const crypto = require("node:crypto");
const records = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map(line => JSON.parse(line));
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
if (records.length !== 1 || records[0].action !== "ROOT_ADD" || records[0].result !== "COMMIT_ATTEMPTED") process.exit(1);
if (records[0].root_path_digest !== digest(fs.realpathSync.native(process.argv[3])) || records[0].root_type !== "directory") process.exit(1);
if (JSON.stringify(records).includes(fs.realpathSync.native(process.argv[3]))) process.exit(1);
NODE
node "$MUTATE" remove private_tmp "$PRIVATE_TMP_ROOT/mcp-roots.conf" "$PRIVATE_TMP_ROOT/mcp-project-targets.json" >/dev/null
node - "$PRIVATE_ROOT_AUDIT" <<'NODE'
const fs = require("node:fs");
const records = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map(line => JSON.parse(line));
if (records.length !== 2 || records[1].action !== "ROOT_REMOVE" || records.some(record => record.result !== "COMMIT_ATTEMPTED")) process.exit(1);
NODE

AUDIT_FAIL_ROOT="$TMP_ROOT/audit-fail"
mkdir -p "$AUDIT_FAIL_ROOT/engineering-directory"
new_state "$AUDIT_FAIL_ROOT"
printf 'not-json\n' >"$AUDIT_FAIL_ROOT/mcp-roots.conf.audit.jsonl"
chmod 600 "$AUDIT_FAIL_ROOT/mcp-roots.conf.audit.jsonl"
AUDIT_FAIL_CONFIG_BEFORE="$(shasum -a 256 "$AUDIT_FAIL_ROOT/mcp-roots.conf" | awk '{print $1}')"
AUDIT_FAIL_METADATA_BEFORE="$(shasum -a 256 "$AUDIT_FAIL_ROOT/mcp-project-targets.json" | awk '{print $1}')"
expect_rejected "$TMP_ROOT/invalid-audit.out" env MCP_ROOT_ALIAS=directory node "$MUTATE" add "$AUDIT_FAIL_ROOT/engineering-directory" "$AUDIT_FAIL_ROOT/mcp-roots.conf" "$AUDIT_FAIL_ROOT/mcp-project-targets.json" --root-type=directory --confirm-root
grep -Fq 'ROOT_AUDIT_INVALID' "$TMP_ROOT/invalid-audit.out"
[[ "$(shasum -a 256 "$AUDIT_FAIL_ROOT/mcp-roots.conf" | awk '{print $1}')" == "$AUDIT_FAIL_CONFIG_BEFORE" ]]
[[ "$(shasum -a 256 "$AUDIT_FAIL_ROOT/mcp-project-targets.json" | awk '{print $1}')" == "$AUDIT_FAIL_METADATA_BEFORE" ]]

GIT_UNAVAILABLE_STATE="$TMP_ROOT/git-unavailable-state"
GIT_UNAVAILABLE_ROOT="$GIT_UNAVAILABLE_STATE/engineering-directory"
GIT_UNAVAILABLE_BIN="$TMP_ROOT/git-unavailable-bin"
mkdir -p "$GIT_UNAVAILABLE_ROOT" "$GIT_UNAVAILABLE_BIN"
new_state "$GIT_UNAVAILABLE_STATE"
GIT_UNAVAILABLE_CONFIG_BEFORE="$(shasum -a 256 "$GIT_UNAVAILABLE_STATE/mcp-roots.conf" | awk '{print $1}')"
GIT_UNAVAILABLE_METADATA_BEFORE="$(shasum -a 256 "$GIT_UNAVAILABLE_STATE/mcp-project-targets.json" | awk '{print $1}')"
expect_rejected "$TMP_ROOT/git-unavailable.out" env PATH="$GIT_UNAVAILABLE_BIN" MCP_ROOT_ALIAS=unknown_git "$NODE_BIN" "$MUTATE" add "$GIT_UNAVAILABLE_ROOT" "$GIT_UNAVAILABLE_STATE/mcp-roots.conf" "$GIT_UNAVAILABLE_STATE/mcp-project-targets.json" --root-type=directory --confirm-root
grep -Fq '拒絕把未知狀態當成非 Git 資料夾' "$TMP_ROOT/git-unavailable.out"
[[ "$(shasum -a 256 "$GIT_UNAVAILABLE_STATE/mcp-roots.conf" | awk '{print $1}')" == "$GIT_UNAVAILABLE_CONFIG_BEFORE" ]]
[[ "$(shasum -a 256 "$GIT_UNAVAILABLE_STATE/mcp-project-targets.json" | awk '{print $1}')" == "$GIT_UNAVAILABLE_METADATA_BEFORE" ]]

# Every root addition requires an explicit type and confirmation. A non-Git
# source manifest remains DIRECTORY unless the user explicitly chooses EVIDENCE.
CLASSIFY_ROOT="$TMP_ROOT/classify"
mkdir -p "$CLASSIFY_ROOT/ordinary" "$CLASSIFY_ROOT/manifest/src" "$CLASSIFY_ROOT/evidence-test-report"
new_state "$CLASSIFY_ROOT"
CONFIG_BEFORE="$(shasum -a 256 "$CLASSIFY_ROOT/mcp-roots.conf" | awk '{print $1}')"
METADATA_BEFORE="$(shasum -a 256 "$CLASSIFY_ROOT/mcp-project-targets.json" | awk '{print $1}')"
expect_rejected "$TMP_ROOT/ordinary.out" env MCP_ROOT_ALIAS=ordinary node "$MUTATE" add "$CLASSIFY_ROOT/ordinary" "$CLASSIFY_ROOT/mcp-roots.conf" "$CLASSIFY_ROOT/mcp-project-targets.json"
grep -Fq '必須明確提供' "$TMP_ROOT/ordinary.out"
[[ "$(shasum -a 256 "$CLASSIFY_ROOT/mcp-roots.conf" | awk '{print $1}')" == "$CONFIG_BEFORE" ]]
[[ "$(shasum -a 256 "$CLASSIFY_ROOT/mcp-project-targets.json" | awk '{print $1}')" == "$METADATA_BEFORE" ]]
printf '%s\n' '{"name":"manifest"}' >"$CLASSIFY_ROOT/manifest/package.json"
add "$CLASSIFY_ROOT" ordinary "$CLASSIFY_ROOT/ordinary" directory
add "$CLASSIFY_ROOT" manifest "$CLASSIFY_ROOT/manifest" directory
add "$CLASSIFY_ROOT" evidence "$CLASSIFY_ROOT/evidence-test-report" evidence
node - "$CLASSIFY_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const byAlias = new Map(payload.targets.map(target => [target.alias, target]));
if (byAlias.get("ordinary")?.classification_basis !== "explicit_local_root" || byAlias.get("ordinary")?.kind !== "directory") process.exit(1);
if (byAlias.get("manifest")?.classification_basis !== "explicit_local_root" || byAlias.get("manifest")?.kind !== "directory") process.exit(1);
if (byAlias.get("evidence")?.classification_basis !== "explicit_local_root" || byAlias.get("evidence")?.kind !== "evidence") process.exit(1);
NODE

# D14 must not silently change a previously authorized DIRECTORY into a Git
# REPOSITORY, or keep a previously authorized REPOSITORY active after its Git
# marker disappears. Type drift leaves the configured root inert until it is
# explicitly re-added with a confirmed type.
TYPE_DRIFT_ROOT="$TMP_ROOT/type-drift"
mkdir -p "$TYPE_DRIFT_ROOT/parent/engineering-directory"
new_state "$TYPE_DRIFT_ROOT"
MCP_ROOT_ALIAS=engineering node "$MUTATE" add "$TYPE_DRIFT_ROOT/parent/engineering-directory" "$TYPE_DRIFT_ROOT/mcp-roots.conf" "$TYPE_DRIFT_ROOT/mcp-project-targets.json" --root-type=directory --confirm-root >/dev/null
printf '%s\n' '確認匯入' | node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$TYPE_DRIFT_ROOT/parent" "$TYPE_DRIFT_ROOT/mcp-roots.conf" "$TYPE_DRIFT_ROOT/mcp-project-targets.json" >"$TMP_ROOT/type-stable-directory-rescan.out" 2>&1
node - "$TYPE_DRIFT_ROOT/mcp-project-targets.json" "$TYPE_DRIFT_ROOT/parent/engineering-directory" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const target = payload.targets.find(item => item.canonical_path === fs.realpathSync.native(process.argv[3]));
if (!target || target.kind !== "directory" || target.status !== "ACTIVE" || !target.identity?.filesystem_device || !target.identity.filesystem_inode) process.exit(1);
NODE
git init -q "$TYPE_DRIFT_ROOT/parent/engineering-directory"
printf '%s\n' '確認匯入' | node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$TYPE_DRIFT_ROOT/parent" "$TYPE_DRIFT_ROOT/mcp-roots.conf" "$TYPE_DRIFT_ROOT/mcp-project-targets.json" >"$TMP_ROOT/type-drift-directory-to-repository.out" 2>&1
node - "$TYPE_DRIFT_ROOT/mcp-project-targets.json" "$TYPE_DRIFT_ROOT/parent/engineering-directory" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const target = payload.targets.find(item => item.canonical_path === fs.realpathSync.native(process.argv[3]));
if (!target || target.kind !== "repository" || target.status !== "PENDING" || target.reason !== "ROOT_TYPE_CHANGED") process.exit(1);
NODE
TYPE_DRIFT_REPO="$TMP_ROOT/type-drift/parent/git-repository"
mkdir -p "$TYPE_DRIFT_REPO"
git init -q "$TYPE_DRIFT_REPO"
MCP_ROOT_ALIAS=repo node "$MUTATE" add "$TYPE_DRIFT_REPO" "$TYPE_DRIFT_ROOT/mcp-roots.conf" "$TYPE_DRIFT_ROOT/mcp-project-targets.json" --root-type=repository --confirm-root >/dev/null
rm -rf "$TYPE_DRIFT_REPO/.git"
printf '%s\n' '確認匯入' | node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$TYPE_DRIFT_ROOT/parent" "$TYPE_DRIFT_ROOT/mcp-roots.conf" "$TYPE_DRIFT_ROOT/mcp-project-targets.json" >"$TMP_ROOT/type-drift-repository-to-directory.out" 2>&1
node - "$TYPE_DRIFT_ROOT/mcp-project-targets.json" "$TYPE_DRIFT_REPO" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const target = payload.targets.find(item => item.canonical_path === fs.realpathSync.native(process.argv[3]));
if (!target || target.kind !== "excluded" || target.status !== "REJECTED" || target.reason !== "ROOT_TYPE_CHANGED") process.exit(1);
NODE

# A linked worktree shares the transient Git common directory and must not be
# silently materialized as a second ACTIVE root. The common-dir signal is not
# persisted into the sidecar identity schema.
WORKTREE_ROOT="$TMP_ROOT/worktree"
mkdir -p "$WORKTREE_ROOT/base"
git init -q "$WORKTREE_ROOT/base"
git -C "$WORKTREE_ROOT/base" config user.name Test
git -C "$WORKTREE_ROOT/base" config user.email test@example.invalid
git -C "$WORKTREE_ROOT/base" commit --allow-empty -qm init
git -C "$WORKTREE_ROOT/base" remote add origin https://example.invalid/worktree.git
git -C "$WORKTREE_ROOT/base" worktree add -q "$WORKTREE_ROOT/linked"
new_state "$WORKTREE_ROOT"
add "$WORKTREE_ROOT" base "$WORKTREE_ROOT/base" repository
expect_rejected "$TMP_ROOT/worktree.out" add "$WORKTREE_ROOT" linked "$WORKTREE_ROOT/linked" repository
grep -Fq 'SAME_REPO_WORKTREE' "$TMP_ROOT/worktree.out"
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$WORKTREE_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 1 ]]
if grep -Fq 'git_common_dir' "$WORKTREE_ROOT/mcp-project-targets.json"; then
  echo 'transient git common-dir must not be persisted.' >&2
  exit 1
fi

# Separate checkouts with the same normalized remote require explicit
# confirmation before a second ACTIVE target is created.
REMOTE_ROOT="$TMP_ROOT/remote"
mkdir -p "$REMOTE_ROOT/one" "$REMOTE_ROOT/two"
git init -q "$REMOTE_ROOT/one"
git init -q "$REMOTE_ROOT/two"
git -C "$REMOTE_ROOT/one" remote add origin https://example.invalid/logical.git
git -C "$REMOTE_ROOT/two" remote add origin https://example.invalid/logical.git/
new_state "$REMOTE_ROOT"
add "$REMOTE_ROOT" one "$REMOTE_ROOT/one" repository
expect_rejected "$TMP_ROOT/remote.out" add "$REMOTE_ROOT" two "$REMOTE_ROOT/two" repository
grep -Fq 'SAME_LOGICAL_REPO' "$TMP_ROOT/remote.out"
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$REMOTE_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 1 ]]
add "$REMOTE_ROOT" two "$REMOTE_ROOT/two" repository --confirm-identity-duplicate
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$REMOTE_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 2 ]]

# D14 uses the same identity fence: a single parent confirmation does not
# silently activate two independent checkouts of the same logical repository.
D14_ROOT="$TMP_ROOT/d14"
mkdir -p "$D14_ROOT/parent/one" "$D14_ROOT/parent/two"
git init -q "$D14_ROOT/parent/one"
git init -q "$D14_ROOT/parent/two"
git -C "$D14_ROOT/parent/one" remote add origin https://example.invalid/d14.git
git -C "$D14_ROOT/parent/two" remote add origin https://example.invalid/d14.git/
printf '# roots\n' >"$D14_ROOT/mcp-roots.conf"
printf '%s\n' '{"schemaVersion":1,"targets":[]}' >"$D14_ROOT/mcp-project-targets.json"
printf '%s\n' '確認匯入' |
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$D14_ROOT/parent" "$D14_ROOT/mcp-roots.conf" "$D14_ROOT/mcp-project-targets.json" >"$TMP_ROOT/d14.out" 2>&1
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$D14_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 1 ]]
grep -Fq 'SAME_LOGICAL_REPO' "$TMP_ROOT/d14.out"
node - "$D14_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const repos = payload.targets.filter(target => target.kind === "repository");
if (repos.filter(target => target.status === "ACTIVE").length !== 1 || repos.filter(target => target.status === "PENDING").length !== 1) process.exit(1);
NODE
MCP_ROOT_ALIAS=second node "$MUTATE" add "$D14_ROOT/parent/two" "$D14_ROOT/mcp-roots.conf" "$D14_ROOT/mcp-project-targets.json" --root-type=repository --confirm-root --confirm-identity-duplicate
node - "$D14_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const repos = payload.targets.filter(target => target.kind === "repository");
const paths = new Set(repos.map(target => target.canonical_path_digest));
if (repos.length !== 2 || paths.size !== 2 || repos.some(target => target.status !== "ACTIVE")) process.exit(1);
NODE
# A later discovery pass must preserve explicitly confirmed ACTIVE aliases;
# duplicate detection is not allowed to downgrade them back to PENDING.
printf '%s\n' '確認匯入' |
  node "$SOURCE_ROOT/scripts/discover-mcp-projects.mjs" "$D14_ROOT/parent" "$D14_ROOT/mcp-roots.conf" "$D14_ROOT/mcp-project-targets.json" >"$TMP_ROOT/d14-rescan.out" 2>&1
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$D14_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 2 ]]
node - "$D14_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const repos = payload.targets.filter(target => target.kind === "repository");
if (repos.length !== 2 || repos.some(target => target.status !== "ACTIVE")) process.exit(1);
NODE

# A stale sidecar classification must not turn an ordinary folder into an
# ACTIVE root after its source/repository markers disappear.
STALE_ROOT="$TMP_ROOT/stale"
mkdir -p "$STALE_ROOT/ordinary"
new_state "$STALE_ROOT"
node - "$STALE_ROOT/mcp-project-targets.json" "$STALE_ROOT/ordinary" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const metadataPath = process.argv[2];
const ordinary = fs.realpathSync.native(process.argv[3]);
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const target = {
  project_identity: `path:${digest(ordinary)}`,
  display_name: "ordinary",
  selected_parent: path.dirname(ordinary),
  alias: "stale",
  kind: "repository",
  status: "PENDING",
  canonical_path: ordinary,
  canonical_path_digest: digest(ordinary),
  scan_depth: 1,
  scan_status: "PENDING",
  classification_basis: "source_manifest",
  reason: "SOURCE_MANIFEST",
  discovered_at: "2026-09-04T00:00:00.000Z",
};
fs.writeFileSync(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
NODE
STALE_CONFIG_BEFORE="$(shasum -a 256 "$STALE_ROOT/mcp-roots.conf" | awk '{print $1}')"
STALE_METADATA_BEFORE="$(shasum -a 256 "$STALE_ROOT/mcp-project-targets.json" | awk '{print $1}')"
MCP_ROOT_ALIAS=stale node "$MUTATE" add "$STALE_ROOT/ordinary" "$STALE_ROOT/mcp-roots.conf" "$STALE_ROOT/mcp-project-targets.json" --root-type=directory --confirm-root >"$TMP_ROOT/stale.out" 2>&1
grep -Fq 'READBACK=PASS' "$TMP_ROOT/stale.out"
[[ "$(shasum -a 256 "$STALE_ROOT/mcp-roots.conf" | awk '{print $1}')" != "$STALE_CONFIG_BEFORE" ]]
[[ "$(shasum -a 256 "$STALE_ROOT/mcp-project-targets.json" | awk '{print $1}')" != "$STALE_METADATA_BEFORE" ]]

# A stale repository classification must not override a fresh evidence
# classification for the same path.
TRANSITION_ROOT="$TMP_ROOT/transition"
mkdir -p "$TRANSITION_ROOT/test-report"
new_state "$TRANSITION_ROOT"
node - "$TRANSITION_ROOT/mcp-project-targets.json" "$TRANSITION_ROOT/test-report" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const metadataPath = process.argv[2];
const targetPath = fs.realpathSync.native(process.argv[3]);
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const target = {
  project_identity: `path:${digest(targetPath)}`,
  display_name: "test-report",
  selected_parent: path.dirname(targetPath),
  alias: "stale",
  kind: "repository",
  status: "PENDING",
  canonical_path: targetPath,
  canonical_path_digest: digest(targetPath),
  scan_depth: 1,
  scan_status: "PENDING",
  classification_basis: "source_manifest",
  reason: "SOURCE_MANIFEST",
  discovered_at: "2026-09-04T00:00:00.000Z",
};
fs.writeFileSync(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
NODE
MCP_ROOT_ALIAS=report node "$MUTATE" add "$TRANSITION_ROOT/test-report" "$TRANSITION_ROOT/mcp-roots.conf" "$TRANSITION_ROOT/mcp-project-targets.json" --root-type=evidence --confirm-root >/dev/null
node - "$TRANSITION_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const target = payload.targets.find(item => item.alias === "report");
if (!target || target.kind !== "evidence" || target.classification_basis !== "explicit_local_root" || target.reason !== "EXPLICIT_EVIDENCE_ROOT" || target.status !== "ACTIVE") process.exit(1);
NODE

# Alias changes use the same single-writer transaction as add/remove and keep
# the repository path and sidecar identity stable.
RENAME_ROOT="$TMP_ROOT/rename"
mkdir -p "$RENAME_ROOT/repo"
git init -q "$RENAME_ROOT/repo"
printf '# keep this comment\n' > "$RENAME_ROOT/mcp-roots.conf"
printf '%s\n' '{"schemaVersion":1,"targets":[]}' > "$RENAME_ROOT/mcp-project-targets.json"
RENAME_REPO_CANONICAL="$(cd "$RENAME_ROOT/repo" && pwd -P)"
MCP_ROOT_ALIAS=legacy node "$MUTATE" add "$RENAME_ROOT/repo" "$RENAME_ROOT/mcp-roots.conf" "$RENAME_ROOT/mcp-project-targets.json" --root-type=repository --confirm-root >/dev/null
node "$MUTATE" rename legacy 'Renamed Alias' "$RENAME_ROOT/mcp-roots.conf" "$RENAME_ROOT/mcp-project-targets.json" >"$TMP_ROOT/rename.out"
grep -Fq '已修改 alias：legacy -> renamed_alias' "$TMP_ROOT/rename.out"
grep -Fq "renamed_alias=$RENAME_REPO_CANONICAL" "$RENAME_ROOT/mcp-roots.conf"
grep -Fq '# keep this comment' "$RENAME_ROOT/mcp-roots.conf"
node - "$RENAME_ROOT/mcp-project-targets.json" "$RENAME_ROOT/repo" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const target = payload.targets.find(item => item.canonical_path === fs.realpathSync.native(process.argv[3]));
if (!target || target.alias !== "renamed_alias" || target.status !== "ACTIVE") process.exit(1);
NODE
mkdir -p "$RENAME_ROOT/other"
printf 'other=%s\n' "$RENAME_ROOT/other" >> "$RENAME_ROOT/mcp-roots.conf"
expect_rejected "$TMP_ROOT/rename-collision.out" node "$MUTATE" rename renamed_alias other "$RENAME_ROOT/mcp-roots.conf" "$RENAME_ROOT/mcp-project-targets.json"
grep -Fq 'Alias 已存在：other' "$TMP_ROOT/rename-collision.out"

# The standalone sidecar loader must reject control bytes in path fields just
# as the TypeScript loader does.
NUL_METADATA="$TMP_ROOT/nul-targets.json"
node --input-type=module - "$NUL_METADATA" <<'NODE'
import fs from "node:fs";
import crypto from "node:crypto";
const metadataPath = process.argv[2];
const badPath = "/tmp/invalid\u0000path";
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const target = {
  project_identity: `path:${digest(badPath)}`,
  display_name: "bad",
  selected_parent: "/tmp",
  alias: "bad",
  kind: "repository",
  status: "PENDING",
  canonical_path: badPath,
  canonical_path_digest: digest(badPath),
  scan_depth: 1,
  scan_status: "PENDING",
  classification_basis: "source_manifest",
  reason: "SOURCE_MANIFEST",
};
fs.writeFileSync(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
NODE
node --input-type=module - "$NUL_METADATA" "$SOURCE_ROOT/scripts/mcp-root-materialization.mjs" <<'NODE'
const metadataPath = process.argv[2];
const modulePath = process.argv[3];
const { loadSidecar } = await import(modulePath);
if (loadSidecar(metadataPath).state !== "INVALID") process.exit(1);
NODE

# A one-character typo warning is advisory only: distinct identities remain
# separate and are never fuzzy-merged.
TYPO_ROOT="$TMP_ROOT/typo"
mkdir -p "$TYPO_ROOT/first" "$TYPO_ROOT/second"
git init -q "$TYPO_ROOT/first"
git init -q "$TYPO_ROOT/second"
git -C "$TYPO_ROOT/first" remote add origin https://example.invalid/first.git
git -C "$TYPO_ROOT/second" remote add origin https://example.invalid/second.git
new_state "$TYPO_ROOT"
add "$TYPO_ROOT" iosandroi_app "$TYPO_ROOT/first" repository
set +e
MCP_ROOT_ALIAS=iosandroid_app node "$MUTATE" add "$TYPO_ROOT/second" "$TYPO_ROOT/mcp-roots.conf" "$TYPO_ROOT/mcp-project-targets.json" --root-type=repository --confirm-root >"$TMP_ROOT/typo.out" 2>&1
TYPO_STATUS=$?
set -e
[[ "$TYPO_STATUS" -eq 0 ]]
grep -Fq '近似警告' "$TMP_ROOT/typo.out"
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$TYPO_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 2 ]]

echo 'mutate identity/classification contract test passed.'
