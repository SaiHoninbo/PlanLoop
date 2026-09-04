#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MUTATE="$SOURCE_ROOT/scripts/mutate-mcp-roots.mjs"
TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

new_state() {
  local root="$1"
  printf '# roots\n' >"$root/mcp-roots.conf"
  printf '%s\n' '{"schemaVersion":1,"targets":[]}' >"$root/mcp-project-targets.json"
}

add() {
  local root="$1" alias="$2" path_value="$3"
  shift 3
  MCP_ROOT_ALIAS="$alias" node "$MUTATE" add "$path_value" "$root/mcp-roots.conf" "$root/mcp-project-targets.json" "$@"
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

# Ordinary folders are not repositories merely because a user supplied a
# path; source-manifest folders are accepted through the shared classifier.
CLASSIFY_ROOT="$TMP_ROOT/classify"
mkdir -p "$CLASSIFY_ROOT/ordinary" "$CLASSIFY_ROOT/manifest/src" "$CLASSIFY_ROOT/evidence-test-report"
new_state "$CLASSIFY_ROOT"
CONFIG_BEFORE="$(shasum -a 256 "$CLASSIFY_ROOT/mcp-roots.conf" | awk '{print $1}')"
METADATA_BEFORE="$(shasum -a 256 "$CLASSIFY_ROOT/mcp-project-targets.json" | awk '{print $1}')"
expect_rejected "$TMP_ROOT/ordinary.out" add "$CLASSIFY_ROOT" ordinary "$CLASSIFY_ROOT/ordinary"
grep -Fq '普通資料夾' "$TMP_ROOT/ordinary.out"
[[ "$(shasum -a 256 "$CLASSIFY_ROOT/mcp-roots.conf" | awk '{print $1}')" == "$CONFIG_BEFORE" ]]
[[ "$(shasum -a 256 "$CLASSIFY_ROOT/mcp-project-targets.json" | awk '{print $1}')" == "$METADATA_BEFORE" ]]
printf '%s\n' '{"name":"manifest"}' >"$CLASSIFY_ROOT/manifest/package.json"
add "$CLASSIFY_ROOT" manifest "$CLASSIFY_ROOT/manifest"
add "$CLASSIFY_ROOT" evidence "$CLASSIFY_ROOT/evidence-test-report"
node - "$CLASSIFY_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const byAlias = new Map(payload.targets.map(target => [target.alias, target]));
if (byAlias.get("manifest")?.classification_basis !== "source_manifest" || byAlias.get("manifest")?.kind !== "repository") process.exit(1);
if (byAlias.get("evidence")?.classification_basis !== "evidence_signal" || byAlias.get("evidence")?.kind !== "evidence") process.exit(1);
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
add "$WORKTREE_ROOT" base "$WORKTREE_ROOT/base"
expect_rejected "$TMP_ROOT/worktree.out" add "$WORKTREE_ROOT" linked "$WORKTREE_ROOT/linked"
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
add "$REMOTE_ROOT" one "$REMOTE_ROOT/one"
expect_rejected "$TMP_ROOT/remote.out" add "$REMOTE_ROOT" two "$REMOTE_ROOT/two"
grep -Fq 'SAME_LOGICAL_REPO' "$TMP_ROOT/remote.out"
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$REMOTE_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 1 ]]
add "$REMOTE_ROOT" two "$REMOTE_ROOT/two" --confirm-identity-duplicate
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
MCP_ROOT_ALIAS=second node "$MUTATE" add "$D14_ROOT/parent/two" "$D14_ROOT/mcp-roots.conf" "$D14_ROOT/mcp-project-targets.json" --confirm-identity-duplicate
node - "$D14_ROOT/mcp-project-targets.json" <<'NODE'
const fs = require("node:fs");
const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const repos = payload.targets.filter(target => target.kind === "repository");
const paths = new Set(repos.map(target => target.canonical_path_digest));
if (repos.length !== 2 || paths.size !== 2 || repos.some(target => target.status !== "ACTIVE")) process.exit(1);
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
add "$TYPO_ROOT" iosandroi_app "$TYPO_ROOT/first"
set +e
MCP_ROOT_ALIAS=iosandroid_app node "$MUTATE" add "$TYPO_ROOT/second" "$TYPO_ROOT/mcp-roots.conf" "$TYPO_ROOT/mcp-project-targets.json" >"$TMP_ROOT/typo.out" 2>&1
TYPO_STATUS=$?
set -e
[[ "$TYPO_STATUS" -eq 0 ]]
grep -Fq '近似警告' "$TMP_ROOT/typo.out"
[[ "$(grep -Ev '^[[:space:]]*(#|$)' "$TYPO_ROOT/mcp-roots.conf" | wc -l | tr -d ' ')" == 2 ]]

echo 'mutate identity/classification contract test passed.'
