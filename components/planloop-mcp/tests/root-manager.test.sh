#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANAGER="$ROOT_DIR/scripts/manage-mcp-roots.sh"
START_FIXED="$ROOT_DIR/scripts/start-fixed-url.sh"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT

grep -q 'Repo Declaration / Authority Manager' "$MANAGER"
grep -q 'server-only' "$MANAGER"
grep -q 'UNAVAILABLE / PENDING SEPARATE AUTHENTICATED OPERATION' "$MANAGER"
grep -q 'Web GPT list／resolve／read E2E' "$MANAGER"
if grep -q '啟動全部 device-declared repo\|重啟 tunnel\|剪貼簿切換 global root' "$MANAGER"; then
  echo "Formal Root Manager menu must not expose global-root/start-all/tunnel lifecycle operations." >&2
  exit 1
fi
if grep -q 'CLOUDFLARE_TUNNEL_TOKEN\|start_named_tunnel_job\|validate-named-tunnel' "$START_FIXED"; then
  echo "Server-only startup must not read or mutate tunnel/token state." >&2
  exit 1
fi
grep -q 'MCP_LOCAL_ROOT_APPROVALS_FILE' "$START_FIXED"
grep -q 'MCP_DEVICE_REPO_MAPPINGS_FILE' "$START_FIXED"
grep -q 'node_modules/.bin/tsc' "$START_FIXED"
grep -q 'Number(profile.root_count) !== 1' "$MANAGER"

REPO_DIR="$TEMP_DIR/Repo With Spaces"
mkdir -p "$REPO_DIR"
MAPPING_FILE="$TEMP_DIR/mappings.json"
APPROVAL_FILE="$TEMP_DIR/approvals.json"
PATH_HASH="$(node -e 'const c=require("crypto"),f=require("fs"); process.stdout.write(c.createHash("sha256").update(f.realpathSync(process.argv[1])).digest("hex"))' "$REPO_DIR")"
FILESYSTEM_DEVICE_ID="$(node -e 'const f=require("fs"); process.stdout.write(f.statSync(f.realpathSync(process.argv[1]), {bigint:true}).dev.toString())' "$REPO_DIR")"
FILESYSTEM_INODE="$(node -e 'const f=require("fs"); process.stdout.write(f.statSync(f.realpathSync(process.argv[1]), {bigint:true}).ino.toString())' "$REPO_DIR")"
printf '{"schemaVersion":1,"mappings":[{"deviceId":"device-1","workspaceId":"workspace-1","logicalRepoId":"repo-1","alias":"planloop","absolutePath":"%s","status":"ACTIVE","updatedAt":"2026-08-09T00:00:00.000Z","canonicalRepoPathHash":"%s","locationRevision":3,"registryRevision":7,"filesystemDeviceId":"%s","filesystemInode":"%s"}]}\n' "$REPO_DIR" "$PATH_HASH" "$FILESYSTEM_DEVICE_ID" "$FILESYSTEM_INODE" > "$MAPPING_FILE"
printf '{"schemaVersion":1,"approvals":[]}\n' > "$APPROVAL_FILE"

OUTPUT="$TEMP_DIR/output.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 \
MCP_DEVICE_REPO_MAPPINGS_FILE="$MAPPING_FILE" \
MCP_LOCAL_ROOT_APPROVALS_FILE="$APPROVAL_FILE" \
bash -c '
  source "$1"
  list_managed_declarations
  verify_filesystem_identities
  show_deactivation_pending
' bash "$MANAGER" > "$OUTPUT"
grep -q 'planloop: ACTIVE locationRevision=3 registryRevision=7' "$OUTPUT"
grep -q 'planloop: filesystem_identity=PASS' "$OUTPUT"
grep -q 'PENDING SEPARATE AUTHENTICATED OPERATION' "$OUTPUT"
if grep -q "$REPO_DIR" "$OUTPUT"; then
  echo "Manager authority output must not disclose repository paths." >&2
  exit 1
fi

TAMPERED_MAPPING_FILE="$TEMP_DIR/tampered-mappings.json"
printf '{"schemaVersion":1,"mappings":[{"deviceId":"device-1","workspaceId":"workspace-1","logicalRepoId":"repo-1","alias":"planloop","absolutePath":"%s","status":"ACTIVE","updatedAt":"2026-08-09T00:00:00.000Z","canonicalRepoPathHash":"%s","locationRevision":3,"registryRevision":7,"filesystemDeviceId":"%s","filesystemInode":"1"}]}\n' "$REPO_DIR" "$PATH_HASH" "$FILESYSTEM_DEVICE_ID" > "$TAMPERED_MAPPING_FILE"
TAMPERED_OUTPUT="$TEMP_DIR/tampered-output.txt"
if MCP_ROOT_MANAGER_SOURCE_ONLY=1 \
  MCP_DEVICE_REPO_MAPPINGS_FILE="$TAMPERED_MAPPING_FILE" \
  MCP_LOCAL_ROOT_APPROVALS_FILE="$APPROVAL_FILE" \
  bash -c 'source "$1"; verify_filesystem_identities' bash "$MANAGER" > "$TAMPERED_OUTPUT"; then
  echo "Manager must reject a stale filesystem inode." >&2
  exit 1
fi
grep -q 'planloop: filesystem_identity=FAIL' "$TAMPERED_OUTPUT"
if grep -q "$REPO_DIR" "$TAMPERED_OUTPUT"; then
  echo "Manager mismatch output must not disclose repository paths." >&2
  exit 1
fi

MENU_OUTPUT="$TEMP_DIR/menu.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 bash -c '
  source "$1"
  start_server_only() { echo "SERVER_ONLY_START"; }
  printf "1\n\n13\n" | main
' bash "$MANAGER" > "$MENU_OUTPUT"
grep -q 'SERVER_ONLY_START' "$MENU_OUTPUT"
if grep -q 'TUNNEL_START\|TOKEN' "$MENU_OUTPUT"; then
  echo "Root Manager server start unexpectedly touched tunnel/token flow." >&2
  exit 1
fi

CLEAR_REPO_A="$TEMP_DIR/Clear Repo A"
CLEAR_REPO_B="$TEMP_DIR/Clear Repo B"
mkdir -p "$CLEAR_REPO_A" "$CLEAR_REPO_B"

CANCEL_CONFIG="$TEMP_DIR/cancel-clear-roots.conf"
printf '# keep this comment\n\nalpha=%s\nbeta=%s\n' "$CLEAR_REPO_A" "$CLEAR_REPO_B" > "$CANCEL_CONFIG"
CANCEL_OUTPUT="$TEMP_DIR/cancel-clear-output.txt"
printf '取消\n' | MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$CANCEL_CONFIG" bash -c '
  source "$1"
  remove_all_repos
' bash "$MANAGER" > "$CANCEL_OUTPUT"
grep -q '已取消，legacy repo 清單沒有變更。' "$CANCEL_OUTPUT"
grep -Fq "alpha=$CLEAR_REPO_A" "$CANCEL_CONFIG"
grep -Fq "beta=$CLEAR_REPO_B" "$CANCEL_CONFIG"

CLEAR_CONFIG="$TEMP_DIR/clear-all-roots.conf"
printf '# keep this comment\n\nalpha=%s\nbeta=%s\n' "$CLEAR_REPO_A" "$CLEAR_REPO_B" > "$CLEAR_CONFIG"
CLEAR_OUTPUT="$TEMP_DIR/clear-all-output.txt"
printf '全部刪除\n' | MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$CLEAR_CONFIG" bash -c '
  source "$1"
  remove_all_repos
' bash "$MANAGER" > "$CLEAR_OUTPUT"
grep -q '已清空 legacy local compatibility repo 清單，共移除 2 筆設定。' "$CLEAR_OUTPUT"
grep -q '硬碟 Repo 與 Desktop／Cloud declaration 均未變更。' "$CLEAR_OUTPUT"
grep -q '^# keep this comment$' "$CLEAR_CONFIG"
if grep -Ev '^[[:space:]]*(#|$)' "$CLEAR_CONFIG" | grep -q .; then
  echo "Expected bulk clear to remove every legacy mapping while preserving comments." >&2
  exit 1
fi
if [[ ! -d "$CLEAR_REPO_A" || ! -d "$CLEAR_REPO_B" ]]; then
  echo "Expected bulk clear to preserve physical repository directories." >&2
  exit 1
fi

EMPTY_CONFIG="$TEMP_DIR/empty-clear-roots.conf"
printf '# comments only\n\n' > "$EMPTY_CONFIG"
EMPTY_OUTPUT="$TEMP_DIR/empty-clear-output.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$EMPTY_CONFIG" bash -c '
  source "$1"
  remove_all_repos
' bash "$MANAGER" > "$EMPTY_OUTPUT"
grep -q 'Legacy local compatibility repo 清單目前是空的。' "$EMPTY_OUTPUT"

MISSING_CONFIG="$TEMP_DIR/missing-clear-roots.conf"
MISSING_OUTPUT="$TEMP_DIR/missing-clear-output.txt"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$MISSING_CONFIG" bash -c '
  source "$1"
  remove_all_repos
' bash "$MANAGER" > "$MISSING_OUTPUT"
grep -q 'Legacy local compatibility repo 清單不存在' "$MISSING_OUTPUT"
if [[ -e "$MISSING_CONFIG" ]]; then
  echo "Bulk clear must not create a legacy config when none exists." >&2
  exit 1
fi

# A directory read scope is a Root, but is not a Git repository. Keep the
# manager's Root listing label accurate when it displays D15 entries.
WORKTREES_ROOT="$TEMP_DIR/Worktrees"
WORKTREES_CONFIG="$TEMP_DIR/worktrees-roots.conf"
WORKTREES_OUTPUT="$TEMP_DIR/worktrees-roots-output.txt"
mkdir -p "$WORKTREES_ROOT"
printf 'worktrees=%s\n' "$WORKTREES_ROOT" > "$WORKTREES_CONFIG"
MCP_ROOT_MANAGER_SOURCE_ONLY=1 MCP_ROOTS_FILE="$WORKTREES_CONFIG" bash -c '
  source "$1"
  list_roots
' bash "$MANAGER" > "$WORKTREES_OUTPUT"
grep -q '目前 Root 清單：' "$WORKTREES_OUTPUT"
grep -Fq "worktrees -> $WORKTREES_ROOT" "$WORKTREES_OUTPUT"
if grep -q '目前 repo 清單：' "$WORKTREES_OUTPUT"; then
  echo "Root listing must not label a Directory Read Scope as a Git repository list." >&2
  exit 1
fi

# Runtime projection must recheck the registered identity before exposing a
# path. All mutations here are confined to the test's temporary directory.
IDENTITY_ROOT="$TEMP_DIR/identity-repo"
IDENTITY_CONFIG="$TEMP_DIR/identity-roots.conf"
IDENTITY_SIDECAR="$TEMP_DIR/identity-targets.json"
mkdir -p "$IDENTITY_ROOT"
git -C "$IDENTITY_ROOT" init -q -b main
git -C "$IDENTITY_ROOT" remote add origin https://example.invalid/identity.git
git -C "$IDENTITY_ROOT" -c user.name=Fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m fixture
printf '# isolated fixture\n' > "$IDENTITY_CONFIG"
MCP_ROOT_ALIAS=planloop node "$ROOT_DIR/scripts/mutate-mcp-roots.mjs" add "$IDENTITY_ROOT" "$IDENTITY_CONFIG" "$IDENTITY_SIDECAR" --root-type=repository --confirm-root >/dev/null
assert_identity_projection() {
  node "$ROOT_DIR/scripts/runtime-root-projection.mjs" --config "$IDENTITY_CONFIG" --sidecar "$IDENTITY_SIDECAR" --format json |
    node -e 'const assert = require("node:assert/strict"); const p = JSON.parse(require("node:fs").readFileSync(0, "utf8")); if (process.argv[1] === "active") assert.equal(p.activated[0]?.alias, "planloop"); else { assert.equal(p.activated.length, 0); assert.equal(p.excluded[0]?.reason, "ROOT_IDENTITY_MISMATCH"); }' "$1"
}
assert_identity_projection active
node "$ROOT_DIR/scripts/list-mcp-roots.mjs" "$IDENTITY_CONFIG" "$IDENTITY_SIDECAR" > "$TEMP_DIR/identity-list.txt"
awk -F '\t' '$1 == "planloop" && $4 == "ACTIVE" && $7 == "PASS" { found = 1 } END { exit !found }' "$TEMP_DIR/identity-list.txt"
git -C "$IDENTITY_ROOT" switch -q -c codex/normal-work
assert_identity_projection active
git -C "$IDENTITY_ROOT" remote set-url origin https://example.invalid/replaced.git
assert_identity_projection rejected
node "$ROOT_DIR/scripts/list-mcp-roots.mjs" "$IDENTITY_CONFIG" "$IDENTITY_SIDECAR" > "$TEMP_DIR/identity-list.txt"
awk -F '\t' '$1 == "planloop" && $4 == "STALE" && $7 == "FAIL" { found = 1 } END { exit !found }' "$TEMP_DIR/identity-list.txt"
git -C "$IDENTITY_ROOT" remote set-url origin https://example.invalid/identity.git
mv "$IDENTITY_ROOT" "$TEMP_DIR/original-identity-repo"
mkdir -p "$IDENTITY_ROOT"
git -C "$IDENTITY_ROOT" init -q -b main
git -C "$IDENTITY_ROOT" remote add origin https://example.invalid/identity.git
assert_identity_projection rejected

node --input-type=module -e '
  import assert from "node:assert/strict";
  import { pathToFileURL } from "node:url";
  const { findSmbMountIdentity, identitiesMatch } = await import(pathToFileURL(process.argv[1]));
  const mounts = "//user@SERVER/Share on /Volumes/Home (smbfs, nodev)\n/dev/disk on /Volumes/Home/local (apfs, local)\n";
  assert.equal(findSmbMountIdentity("/Volumes/Home/Repo", mounts)?.identity, "smb://server/Share");
  assert.equal(findSmbMountIdentity("/Volumes/Home/local/Repo", mounts), undefined);
  const saved = { identity: { remote: "repo", filesystem_device: "1", filesystem_inode: "2", filesystem_mount: "smb://server/Share", git_dir_digest: "a", git_common_dir_digest: "b" } };
  const remounted = { identity: { ...saved.identity, filesystem_device: "3" } };
  assert.equal(identitiesMatch(saved, remounted), true);
  assert.equal(identitiesMatch(saved, { identity: { ...remounted.identity, filesystem_mount: "smb://other/Share" } }), false);
  assert.equal(identitiesMatch(saved, { identity: { ...remounted.identity, filesystem_mount: undefined } }), false);
' "$ROOT_DIR/scripts/mcp-root-materialization.mjs"

echo "root manager authority model test passed."
