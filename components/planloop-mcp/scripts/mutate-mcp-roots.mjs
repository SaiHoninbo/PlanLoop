#!/usr/bin/env node

// Single-writer mutation path for the local roots config and its V1 metadata
// sidecar. This is intentionally a small file transaction helper; it does not
// add authority and does not make the sidecar a replacement for legacy roots.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  aliasCollisionKey,
  aliasNear,
  atomicWritePair,
  canonical,
  classifyFilesystemTarget,
  inspectFilesystemIdentity,
  aliasOrFallback,
  loadSidecar,
  metadataText,
  normalizeAlias,
  parseConfig,
  renderConfigPreservingComments,
} from "./mcp-root-materialization.mjs";

const args = process.argv.slice(2);
const operation = args.shift();
const minimumArgs = operation === "remove-all" ? 1 : operation === "rename" ? 3 : 2;
if (!["add", "remove", "rename", "remove-all"].includes(operation) || args.length < minimumArgs) {
  console.error("usage: mutate-mcp-roots.mjs add PATH CONFIG [METADATA] [--root-type=repository|evidence|directory --confirm-root] [--confirm-identity-duplicate] | remove ALIAS CONFIG [METADATA] | rename OLD_ALIAS NEW_ALIAS CONFIG [METADATA] | remove-all CONFIG [METADATA]");
  process.exit(2);
}
const value = operation === "remove-all" ? undefined : args.shift();
const nextValue = operation === "rename" ? args.shift() : undefined;
const configArg = args.shift();
const metadataArg = args.shift();
const confirmIdentityDuplicate = args.includes("--confirm-identity-duplicate");
const rootTypeOption = args.find(argument => argument.startsWith("--root-type="));
const requestedRootType = rootTypeOption?.slice("--root-type=".length);
const confirmRoot = args.includes("--confirm-root");
if (!configArg) {
  console.error("usage: mutate-mcp-roots.mjs add PATH CONFIG [METADATA] [--root-type=repository|evidence|directory --confirm-root] [--confirm-identity-duplicate] | remove ALIAS CONFIG [METADATA] | rename OLD_ALIAS NEW_ALIAS CONFIG [METADATA] | remove-all CONFIG [METADATA]");
  process.exit(2);
}
const allowedOptions = new Set(["--confirm-identity-duplicate", "--confirm-root", ...(rootTypeOption ? [rootTypeOption] : [])]);
if (args.some(argument => !allowedOptions.has(argument)) || (operation !== "add" && (rootTypeOption || confirmRoot))) {
  console.error("unknown mutation option; no changes were made.");
  process.exit(2);
}
if (requestedRootType && !["repository", "evidence", "directory"].includes(requestedRootType)) {
  console.error("invalid --root-type; choose repository, evidence, or directory. No changes were made.");
  process.exit(2);
}
if (requestedRootType && !confirmRoot) {
  console.error("--root-type requires --confirm-root; no changes were made.");
  process.exit(2);
}
if (confirmRoot && !requestedRootType) {
  console.error("--confirm-root requires --root-type; no changes were made.");
  process.exit(2);
}
const configPath = path.resolve(configArg);
const metadataPath = path.resolve(metadataArg || path.join(path.dirname(configPath), "mcp-project-targets.json"));
const configText = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "# One repo per line: alias=/absolute/path\n";
let entries;
try { entries = parseConfig(configText); } catch (error) {
  console.error(`mcp-roots.conf invalid; no changes were made: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(4);
}
const configAliases = new Set(entries.map(entry => aliasCollisionKey(entry.alias)));
const configPaths = new Set(entries.map(entry => { try { return canonical(entry.path); } catch { return path.resolve(entry.path); } }));
const sidecar = loadSidecar(metadataPath);
if (sidecar.state === "INVALID") {
  console.error("project target metadata sidecar invalid; no changes were made.");
  process.exit(4);
}
const targets = sidecar.targets.map(target => ({ ...target }));
const parentConfirmations = sidecar.parent_confirmations || [];
const sidecarAliases = new Set(targets.flatMap(target => target.alias ? [aliasCollisionKey(target.alias)] : []));
const existingIdentityRecords = entries.map(entry => {
  try {
    const inspected = inspectFilesystemIdentity(canonical(entry.path));
    const target = targets.find(candidate => candidate.canonical_path === inspected.real && candidate.status === "ACTIVE");
    return { entry, inspected, target };
  } catch {
    return { entry, inspected: undefined, target: undefined };
  }
});
const expectedConfigSha = fs.existsSync(configPath)
  ? crypto.createHash("sha256").update(configText, "utf8").digest("hex")
  : crypto.createHash("sha256").update("", "utf8").digest("hex");
const expectedMetadataSha = fs.existsSync(metadataPath)
  ? crypto.createHash("sha256").update(fs.readFileSync(metadataPath, "utf8"), "utf8").digest("hex")
  : "__ABSENT__";

const fail = message => { console.error(message); process.exit(1); };
const dangerous = candidate => {
  const normalized = path.resolve(candidate).toLowerCase();
  const home = path.resolve(process.env.HOME || "").toLowerCase();
  const exact = new Set(["/", "/private", "/etc", "/var", "/system", "/library", "/users/md", home, path.join(home, ".codex")]);
  return exact.has(normalized) || ["desktop", "downloads"].includes(path.basename(normalized));
};
if (operation === "add") {
  if (!value) fail("沒有輸入路徑。");
  let real;
  try { real = canonical(value); } catch { fail(`路徑不存在：${value}`); }
  if (dangerous(real)) fail(`拒絕使用危險 root path：${real}`);
  if (configPaths.has(real)) fail("Repo 已存在：existing mapping");
  const requestedAlias = process.env.MCP_ROOT_ALIAS || path.basename(real);
  const normalizedRequestedAlias = normalizeAlias(requestedAlias);
  const alias = aliasOrFallback(requestedAlias, `${real}\u0000${requestedAlias}`);
  if (!normalizedRequestedAlias) {
    console.warn(`Alias 含有不支援字元；已自動產生 ASCII alias：${alias}`);
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(alias)) fail("Alias 正規化後為空或格式無效，請重新命名。");
  const candidatePathDigest = crypto.createHash("sha256").update(real, "utf8").digest("hex");
  const knownTargetAtPath = targets.find(target => target.canonical_path_digest === candidatePathDigest);
  const aliasKey = aliasCollisionKey(alias);
  const aliasOwnedByKnownPath = knownTargetAtPath?.alias && aliasCollisionKey(knownTargetAtPath.alias) === aliasKey;
  if (configAliases.has(aliasKey) || (sidecarAliases.has(aliasKey) && !aliasOwnedByKnownPath)) fail(`Alias 已存在：${alias}`);
  let identity;
  try { identity = inspectFilesystemIdentity(real); } catch { fail(`無法讀取路徑 identity：${real}`); }
  if (requestedRootType && identity.isRepository && requestedRootType !== "repository") {
    fail("可驗證的 Git Repo 只能以 REPOSITORY 加入。");
  }
  if (requestedRootType === "repository" && !identity.isRepository) {
    fail("此路徑不是可驗證的 Git Repo，拒絕以 REPOSITORY 加入。");
  }
  const classification = classifyFilesystemTarget(real, identity, requestedRootType);
  if (classification.kind === "excluded") {
    fail("拒絕加入普通資料夾：未偵測到 Git top-level、source manifest 或 evidence signal；請改用父資料夾 discovery。" );
  }

  const candidateIdentity = { real, inspected: identity };
  const identityRelationship = existingIdentityRecords.map(existing => {
    const inspected = existing.inspected;
    if (!inspected) return undefined;
    if (inspected.real === candidateIdentity.real) return { relation: "SAME_PATH", existing };
    if (inspected.stat.dev.toString() === identity.stat.dev.toString() && inspected.stat.ino.toString() === identity.stat.ino.toString()) {
      return { relation: "SAME_FILESYSTEM_IDENTITY", existing };
    }
    if (identity.isRepository && inspected.isRepository && identity.gitCommonDir && inspected.gitCommonDir && identity.gitCommonDir === inspected.gitCommonDir) {
      return { relation: "SAME_REPO_WORKTREE", existing };
    }
    if (identity.isRepository && inspected.isRepository && identity.identity.remote && inspected.identity.remote && identity.identity.remote === inspected.identity.remote) {
      return { relation: "SAME_LOGICAL_REPO", existing };
    }
    return undefined;
  }).find(Boolean);
  if (identityRelationship) {
    const { relation, existing } = identityRelationship;
    const existingAlias = existing.entry.alias;
    if (relation === "SAME_PATH" || relation === "SAME_FILESYSTEM_IDENTITY") {
      console.log(`既有 target 可重用：${existingAlias}（${relation}）；沒有新增 ACTIVE target。`);
      process.exit(0);
    }
    if (!confirmIdentityDuplicate) {
      fail(`${relation}：candidate 與既有 ${existingAlias} 屬於同一 repository identity；如需第二個 ACTIVE checkout，必須明確使用 --confirm-identity-duplicate。`);
    }
    console.warn(`已明確確認第二個 ACTIVE checkout：${existingAlias}（${relation}）。`);
  }
  const nearAlias = [...entries.map(entry => entry.alias), ...targets.flatMap(target => target.alias ? [target.alias] : [])]
    .find(existingAlias => aliasNear(alias, existingAlias));
  if (nearAlias) {
    const warning = `Alias 近似警告：${alias} 與既有 ${nearAlias} 僅有 bounded typo 差異；不會自動 merge。`;
    console.warn(warning);
  }
  const targetIdentity = classification.kind === "directory" || classification.kind === "evidence"
    ? { filesystem_device: identity.stat.dev.toString(), filesystem_inode: identity.stat.ino.toString() }
    : identity.identity;
  const remote = targetIdentity.remote;
  // Fresh filesystem classification is authoritative for this mutation. A
  // stale sidecar record may provide history, but it must not override a
  // current kind, basis, or reason after the path changes classification.
  const targetKind = classification.kind;
  const targetBasis = classification.classification_basis;
  const targetReason = classification.reason;
  const target = {
    project_identity: remote ? `remote:${crypto.createHash("sha256").update(remote, "utf8").digest("hex")}` : `path:${crypto.createHash("sha256").update(real, "utf8").digest("hex")}`,
    display_name: path.basename(real).normalize("NFC").slice(0, 160) || "Unnamed project",
    selected_parent: path.dirname(real), alias, kind: targetKind,
    status: "ACTIVE", canonical_path: real,
    canonical_path_digest: crypto.createHash("sha256").update(real, "utf8").digest("hex"),
    scan_depth: 1, scan_status: "SCANNED",
    classification_basis: targetBasis, identity: targetIdentity,
    reason: targetReason, discovered_at: new Date().toISOString(),
  };
  const nextEntries = [...entries, { alias, path: path.resolve(value) }];
  const nextTargets = [...targets];
  const existingTargetIndex = nextTargets.findIndex(candidate => candidate.canonical_path_digest === candidatePathDigest);
  if (existingTargetIndex >= 0) {
    const existingTarget = nextTargets[existingTargetIndex];
    if (existingTarget.status === "ACTIVE") fail("既有 sidecar target 已是 ACTIVE；請使用現有 alias，不要重複加入。");
    nextTargets[existingTargetIndex] = { ...existingTarget, ...target, alias, status: "ACTIVE" };
  } else {
    nextTargets.push(target);
  }
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha });
  console.log(`已加入：${alias} -> ${value}`);
} else if (operation === "rename") {
  if (!value || !nextValue) fail("需要提供原 alias 與新 alias。");
  const oldAliasKey = aliasCollisionKey(value);
  const existing = entries.find(entry => aliasCollisionKey(entry.alias) === oldAliasKey);
  if (!existing) fail(`Alias 不存在：${value}`);

  const normalizedNextAlias = normalizeAlias(nextValue);
  const alias = aliasOrFallback(nextValue, `${existing.path}\u0000${nextValue}`);
  if (!normalizedNextAlias) {
    console.warn(`新 alias 含有不支援字元；已自動產生 ASCII alias：${alias}`);
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(alias)) fail("新 alias 正規化後為空或格式無效，請重新命名。");
  const aliasKey = aliasCollisionKey(alias);
  if (aliasKey === oldAliasKey) fail("新 alias 與原本相同，沒有需要修改的內容。");

  if (entries.some(entry => aliasCollisionKey(entry.alias) === aliasKey)) {
    fail(`Alias 已存在：${alias}`);
  }
  if (targets.some(target => {
    const targetAliasKey = aliasCollisionKey(target.alias || "");
    return targetAliasKey === aliasKey && targetAliasKey !== oldAliasKey;
  })) {
    fail(`Alias 已存在於 project target metadata：${alias}`);
  }

  const nearAlias = [...entries.map(entry => entry.alias), ...targets.flatMap(target => target.alias ? [target.alias] : [])]
    .filter(existingAlias => aliasCollisionKey(existingAlias) !== oldAliasKey)
    .find(existingAlias => aliasNear(alias, existingAlias));
  if (nearAlias) {
    console.warn(`Alias 近似警告：${alias} 與既有 ${nearAlias} 僅有 bounded typo 差異；仍會保留這次明確修改。`);
  }

  const nextEntries = entries.map(entry => entry === existing ? { ...entry, alias } : entry);
  const nextTargets = targets.map(target => aliasCollisionKey(target.alias || "") === oldAliasKey ? { ...target, alias } : target);
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha });
  console.log(`已修改 alias：${existing.alias} -> ${alias}`);
  console.log("這只會修改 legacy local compatibility alias；不會修改硬碟路徑或 Desktop／Cloud declaration。");
} else if (operation === "remove") {
  const aliasKey = aliasCollisionKey(value || "");
  const removed = entries.find(entry => aliasCollisionKey(entry.alias) === aliasKey);
  if (!removed) fail(`Alias 不存在：${value}`);
  const nextEntries = entries.filter(entry => aliasCollisionKey(entry.alias) !== aliasKey);
  const nextTargets = targets.filter(target => aliasCollisionKey(target.alias || "") !== aliasKey);
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha });
  console.log(`已刪除 legacy local compatibility 設定：${removed.alias}`);
  console.log("這不會撤銷或修改 public managed authority；請在 Desktop 重新宣告 Repo。");
} else {
  const nextEntries = [];
  const nextTargets = targets.filter(target => target.status !== "ACTIVE" || !target.alias);
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha });
  console.log(`已清空 legacy local compatibility repo 清單，共移除 ${entries.length} 筆設定。`);
  console.log("硬碟 Repo 與 Desktop／Cloud declaration 均未變更。");
}
