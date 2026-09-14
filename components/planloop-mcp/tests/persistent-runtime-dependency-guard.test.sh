#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEMP_ROOT"' EXIT

REPO_ROOT="$TEMP_ROOT/durable-repo"
COMPONENT_ROOT="$REPO_ROOT/components/planloop-mcp"
DURABLE_SOURCE="$REPO_ROOT/packages/shared-contracts"
DEPENDENCY_LINK="$COMPONENT_ROOT/node_modules/@planloop/shared-contracts"

mkdir -p "$COMPONENT_ROOT/scripts" "$DURABLE_SOURCE/dist" "$COMPONENT_ROOT/node_modules/@planloop"
cp "$SOURCE_ROOT/scripts/runtime-common.sh" "$COMPONENT_ROOT/scripts/runtime-common.sh"
printf '%s\n' '{"name":"@planloop/shared-contracts","type":"module","main":"./dist/index.js"}' > "$DURABLE_SOURCE/package.json"
printf '%s\n' 'export const durable = true;' > "$DURABLE_SOURCE/dist/index.js"

run_guard() {
  (cd "$COMPONENT_ROOT" && bash -c 'source scripts/runtime-common.sh; ensure_persistent_shared_contracts_dependency')
}

assert_node_dependency_imports() {
  (cd "$COMPONENT_ROOT" && node --input-type=module -e 'import("@planloop/shared-contracts").then(module => { if (module.durable !== true) process.exit(1); }).catch(() => process.exit(1))')
}

resolved_link() {
  realpath "$DEPENDENCY_LINK"
}

# A valid durable link is accepted without being rewritten.
ln -s "$DURABLE_SOURCE" "$DEPENDENCY_LINK"
before_valid_link="$(readlink "$DEPENDENCY_LINK")"
run_guard >/dev/null
[[ "$(readlink "$DEPENDENCY_LINK")" == "$before_valid_link" ]]
[[ "$(resolved_link)" == "$(realpath "$DURABLE_SOURCE")" ]]

# A deleted isolated worktree is repaired before Node starts.
rm -f "$DEPENDENCY_LINK"
DELETED_WORKTREE="$TEMP_ROOT/deleted-isolated-worktree"
DELETED_SOURCE="$DELETED_WORKTREE/packages/shared-contracts"
mkdir -p "$DELETED_SOURCE/dist"
printf '%s\n' '{"name":"@planloop/shared-contracts","type":"module","main":"./dist/index.js"}' > "$DELETED_SOURCE/package.json"
printf '%s\n' 'export const deleted = true;' > "$DELETED_SOURCE/dist/index.js"
ln -s "$DELETED_SOURCE" "$DEPENDENCY_LINK"
rm -rf "$DELETED_WORKTREE"
if assert_node_dependency_imports; then
  echo "deleted isolated dependency unexpectedly imported" >&2
  exit 1
fi
run_guard >/dev/null
[[ "$(resolved_link)" == "$(realpath "$DURABLE_SOURCE")" ]]
assert_node_dependency_imports

# Restart remains idempotent and still resolves the durable package.
run_guard >/dev/null
assert_node_dependency_imports

# An existing ephemeral worktree is rejected and repaired; no path prefix is
# used as the policy signal.
EPHEMERAL_SOURCE="$TEMP_ROOT/another-isolated-worktree/packages/shared-contracts"
mkdir -p "$EPHEMERAL_SOURCE/dist"
printf '%s\n' '{"name":"@planloop/shared-contracts","type":"module","main":"./dist/index.js"}' > "$EPHEMERAL_SOURCE/package.json"
printf '%s\n' 'export const ephemeral = true;' > "$EPHEMERAL_SOURCE/dist/index.js"
rm -f "$DEPENDENCY_LINK"
ln -s "$EPHEMERAL_SOURCE" "$DEPENDENCY_LINK"
run_guard >/dev/null
[[ "$(resolved_link)" == "$(realpath "$DURABLE_SOURCE")" ]]

# A missing durable source fails closed and leaves the observed link untouched.
rm -f "$DEPENDENCY_LINK"
ln -s "$TEMP_ROOT/missing-target" "$DEPENDENCY_LINK"
mv "$DURABLE_SOURCE" "$REPO_ROOT/packages/shared-contracts-missing"
if run_guard >/dev/null 2>&1; then
  echo "missing durable source must fail closed" >&2
  exit 1
fi
[[ "$(readlink "$DEPENDENCY_LINK")" == "$TEMP_ROOT/missing-target" ]]
mv "$REPO_ROOT/packages/shared-contracts-missing" "$DURABLE_SOURCE"

# A regular directory is never overwritten implicitly.
rm -f "$DEPENDENCY_LINK"
mkdir -p "$DEPENDENCY_LINK"
if run_guard >/dev/null 2>&1; then
  echo "regular dependency directory must fail closed" >&2
  exit 1
fi
[[ -d "$DEPENDENCY_LINK" && ! -L "$DEPENDENCY_LINK" ]]

echo "persistent runtime dependency guard test passed."
