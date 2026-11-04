#!/usr/bin/env node

// Single-writer mutation path for the local roots config and its V1 metadata
// sidecar. This is intentionally a small file transaction helper; it does not
// add authority and does not make the sidecar a replacement for legacy roots.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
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
if (!["add", "inspect", "remove", "rename", "remove-all"].includes(operation) || args.length < minimumArgs) {
  console.error("usage: mutate-mcp-roots.mjs add PATH CONFIG [METADATA] --root-type=repository|evidence|directory --confirm-root [--confirm-identity-duplicate] | inspect PATH CONFIG [METADATA] | remove ALIAS CONFIG [METADATA] | rename OLD_ALIAS NEW_ALIAS CONFIG [METADATA] | remove-all CONFIG [METADATA]");
  process.exit(2);
}
const value = operation === "remove-all" ? undefined : args.shift();
const nextValue = operation === "rename" ? args.shift() : undefined;
const configArg = args.shift();
const metadataArg = args.shift();
const confirmRoot = args.includes("--confirm-root");
const confirmIdentityDuplicate = args.includes("--confirm-identity-duplicate");
const rootTypeOption = args.find(argument => argument.startsWith("--root-type="));
const requestedRootType = rootTypeOption?.slice("--root-type=".length);
if (!configArg) {
  console.error("usage: mutate-mcp-roots.mjs add PATH CONFIG [METADATA] --root-type=repository|evidence|directory --confirm-root [--confirm-identity-duplicate] | inspect PATH CONFIG [METADATA] | remove ALIAS CONFIG [METADATA] | rename OLD_ALIAS NEW_ALIAS CONFIG [METADATA] | remove-all CONFIG [METADATA]");
  process.exit(2);
}
const allowedOptions = operation === "add"
  ? new Set(["--confirm-root", "--confirm-identity-duplicate", ...(rootTypeOption ? [rootTypeOption] : [])])
  : new Set();
if (args.some(argument => !allowedOptions.has(argument))) {
  console.error("unknown mutation option; no changes were made.");
  process.exit(2);
}
if (operation === "add" && (!confirmRoot || !["repository", "evidence", "directory"].includes(requestedRootType || ""))) {
  console.error("新增 root 必須明確提供 --root-type=repository|evidence|directory 與 --confirm-root；沒有變更任何設定。");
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
const sha256 = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const makeAuditEvent = (action, alias, rootType, rootPath, identity = {}) => ({
  action,
  alias: alias || null,
  root_type: rootType || null,
  root_path_digest: rootPath ? sha256(rootPath) : null,
  root_identity_digest: identity.remote ? sha256(identity.remote) : null,
  filesystem_device: identity.filesystem_device || null,
  filesystem_inode: identity.filesystem_inode || null,
  git_capability: rootType === "repository" ? "AVAILABLE" : rootType ? "NOT_APPLICABLE" : "UNKNOWN",
});
const dangerous = candidate => {
  const normalized = path.resolve(candidate).toLowerCase();
  const canonicalOrResolved = value => { try { return canonical(value).toLowerCase(); } catch { return path.resolve(value).toLowerCase(); } };
  const home = canonicalOrResolved(process.env.HOME || "/__missing_home__");
  const exact = new Set([
    "/", "/private", "/tmp", "/private/tmp", "/etc", "/private/etc", "/var", "/private/var",
    "/system", "/library", "/users/md", home, canonicalOrResolved(path.join(home, ".codex")),
  ]);
  return exact.has(normalized) || ["desktop", "downloads"].includes(path.basename(normalized));
};
const gitRead = (root, gitArgs, timeout = 2_000) => {
  try {
    return execFileSync("git", ["-C", root, "-c", "core.fsmonitor=false", ...gitArgs], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, maxBuffer: 64 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    }).trim();
  } catch {
    return undefined;
  }
};
if (operation === "inspect") {
  let real;
  try { real = canonical(value); } catch { fail(`路徑不存在或無法標準化：${value}`); }
  if (/[\u0000-\u001f\u007f]/u.test(real)) fail("路徑包含控制字元，拒絕新增。");
  if (dangerous(real)) fail(`拒絕使用危險 root path：${real}`);
  let inspected;
  try {
    if (!fs.statSync(real).isDirectory()) fail(`Root 必須是資料夾：${real}`);
    inspected = inspectFilesystemIdentity(real);
  } catch (error) {
    if (error instanceof Error && error.message === "GIT_CLASSIFICATION_UNAVAILABLE") fail(`Git 身分無法驗證；拒絕把未知狀態當成非 Git 資料夾：${real}`);
    fail(`無法讀取路徑 identity：${real}`);
  }
  const relationship = existingIdentityRecords.map(existing => {
    const prior = existing.inspected;
    if (!prior) return undefined;
    if (prior.real === inspected.real) return "SAME_PATH";
    if (prior.stat.dev.toString() === inspected.stat.dev.toString() && prior.stat.ino.toString() === inspected.stat.ino.toString()) return "SAME_FILESYSTEM_IDENTITY";
    if (inspected.gitCommonDir && prior.gitCommonDir && inspected.gitCommonDir === prior.gitCommonDir) return "SAME_REPO_WORKTREE";
    if (inspected.identity.remote && prior.identity.remote && inspected.identity.remote === prior.identity.remote) return "SAME_LOGICAL_REPO";
    return undefined;
  }).find(Boolean) || "NONE";
  const head = inspected.isRepository ? gitRead(real, ["rev-parse", "--verify", "HEAD"]) : undefined;
  const rawStatus = inspected.isRepository ? gitRead(real, ["status", "--porcelain=v1", "--untracked-files=normal"], 3_000) : undefined;
  const gitStatus = !inspected.isRepository ? "NOT_APPLICABLE" : rawStatus === undefined ? "UNKNOWN" : rawStatus ? "DIRTY" : "CLEAN";
  const safeBranch = inspected.identity.default_branch && !/[\u0000-\u001f\u007f]/u.test(inspected.identity.default_branch)
    ? inspected.identity.default_branch.slice(0, 128)
    : null;
  const summary = {
    canonical_path: real,
    git_capability: inspected.isRepository ? "AVAILABLE" : "NOT_APPLICABLE",
    git_remote_status: inspected.gitRemoteStatus,
    remote_identity_proven: inspected.gitRemoteStatus === "AVAILABLE" && Boolean(inspected.identity.remote),
    head: head && /^[a-f0-9]{40,64}$/iu.test(head) ? head : null,
    branch: inspected.isRepository ? safeBranch ?? "DETACHED_OR_UNBORN" : null,
    git_status: gitStatus,
    worktree_relation: relationship,
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exit(0);
}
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
  const candidatePathDigest = sha256(real);
  const knownTargetAtPath = targets.find(target => target.canonical_path_digest === candidatePathDigest);
  const aliasKey = aliasCollisionKey(alias);
  const aliasOwnedByKnownPath = knownTargetAtPath?.alias && aliasCollisionKey(knownTargetAtPath.alias) === aliasKey;
  if (configAliases.has(aliasKey) || (sidecarAliases.has(aliasKey) && !aliasOwnedByKnownPath)) fail(`Alias 已存在：${alias}`);
  let identity;
  try {
    if (!fs.statSync(real).isDirectory()) fail(`Root 必須是資料夾：${real}`);
    identity = inspectFilesystemIdentity(real);
  } catch (error) {
    if (error instanceof Error && error.message === "GIT_CLASSIFICATION_UNAVAILABLE") fail(`Git 身分無法驗證；拒絕把未知狀態當成非 Git 資料夾：${real}`);
    fail(`無法讀取路徑 identity：${real}`);
  }
  if (/[\u0000-\u001f\u007f]/u.test(real)) fail("路徑包含控制字元，拒絕新增。");
  if (identity.isRepository && identity.gitRemoteStatus === "UNKNOWN") fail("Git remote 身分無法驗證；拒絕建立來源 mapping。");
  if (identity.isRepository && requestedRootType !== "repository") fail("可驗證的 Git Repo 只能以 REPOSITORY 加入。");
  if (!identity.isRepository && requestedRootType === "repository") fail("此路徑不是可驗證的 Git Repo；請選擇 EVIDENCE 或 DIRECTORY。");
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
    if (identity.gitCommonDir && inspected.gitCommonDir && identity.gitCommonDir === inspected.gitCommonDir) {
      return { relation: "SAME_REPO_WORKTREE", existing };
    }
    if (identity.identity.remote && inspected.identity.remote && identity.identity.remote === inspected.identity.remote) {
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
  const remote = identity.identity.remote;
  // Fresh filesystem classification is authoritative for this mutation. A
  // stale sidecar record may provide history, but it must not override a
  // current kind, basis, or reason after the path changes classification.
  const targetKind = classification.kind;
  const targetBasis = classification.classification_basis;
  const targetReason = classification.reason;
  const target = {
    project_identity: remote ? `remote:${sha256(remote)}` : `path:${sha256(real)}`,
    display_name: path.basename(real).normalize("NFC").slice(0, 160) || "Unnamed project",
    selected_parent: path.dirname(real), alias, kind: targetKind,
    status: "ACTIVE", canonical_path: real,
    canonical_path_digest: sha256(real),
    scan_depth: 1, scan_status: "SCANNED",
    classification_basis: targetBasis, identity: identity.identity,
    reason: targetReason, discovered_at: new Date().toISOString(),
  };
  const nextEntries = [...entries, { alias, path: real }];
  const nextTargets = [...targets];
  const existingTargetIndex = nextTargets.findIndex(candidate => candidate.canonical_path_digest === candidatePathDigest);
  if (existingTargetIndex >= 0) {
    const existingTarget = nextTargets[existingTargetIndex];
    if (existingTarget.status === "ACTIVE") fail("既有 sidecar target 已是 ACTIVE；請使用現有 alias，不要重複加入。");
    nextTargets[existingTargetIndex] = { ...existingTarget, ...target, alias, status: "ACTIVE" };
  } else {
    nextTargets.push(target);
  }
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha,
    auditEvents: [makeAuditEvent("ROOT_ADD", alias, targetKind, real, identity.identity)] });
  const readBackConfig = parseConfig(fs.readFileSync(configPath, "utf8"));
  const readBackSidecar = loadSidecar(metadataPath);
  const readBackTarget = readBackSidecar.targets.find(target => target.canonical_path === real && target.alias === alias && target.status === "ACTIVE");
  if (!readBackConfig.some(entry => entry.alias === alias && entry.path === real) || readBackSidecar.state !== "VALID" || readBackTarget?.kind !== requestedRootType) {
    fail("新增後重新讀回驗證失敗；請檢查或移除此 mapping。");
  }
  console.log(`已加入：${alias} -> ${real}（${requestedRootType.toUpperCase()}）`);
  console.log("READBACK=PASS");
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
  const existingTarget = targets.find(target => aliasCollisionKey(target.alias || "") === oldAliasKey);
  let existingRealPath = existingTarget?.canonical_path;
  let existingIdentity = existingTarget?.identity;
  let existingKind = existingTarget?.kind;
  if (!existingRealPath) {
    try {
      const inspected = inspectFilesystemIdentity(canonical(existing.path));
      existingRealPath = inspected.real;
      existingIdentity = inspected.identity;
      if (!existingKind && inspected.isRepository) existingKind = "repository";
    } catch { existingRealPath = path.resolve(existing.path); }
  }
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha,
    auditEvents: [{ ...makeAuditEvent("ROOT_RENAME", alias, existingKind, existingRealPath, existingIdentity), previous_alias: existing.alias }] });
  console.log(`已修改 alias：${existing.alias} -> ${alias}`);
  console.log("這只會修改 legacy local compatibility alias；不會修改硬碟路徑或 Desktop／Cloud declaration。");
} else if (operation === "remove") {
  const aliasKey = aliasCollisionKey(value || "");
  const removed = entries.find(entry => aliasCollisionKey(entry.alias) === aliasKey);
  if (!removed) fail(`Alias 不存在：${value}`);
  const nextEntries = entries.filter(entry => aliasCollisionKey(entry.alias) !== aliasKey);
  const removedTarget = targets.find(target => aliasCollisionKey(target.alias || "") === aliasKey);
  let removedRealPath = removedTarget?.canonical_path;
  let removedIdentity = removedTarget?.identity;
  let removedKind = removedTarget?.kind;
  if (!removedRealPath) {
    try {
      const inspected = inspectFilesystemIdentity(canonical(removed.path));
      removedRealPath = inspected.real;
      removedIdentity = inspected.identity;
      if (!removedKind && inspected.isRepository) removedKind = "repository";
    } catch { removedRealPath = path.resolve(removed.path); }
  }
  const nextTargets = targets.filter(target => aliasCollisionKey(target.alias || "") !== aliasKey);
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha,
    auditEvents: [makeAuditEvent("ROOT_REMOVE", removed.alias, removedKind, removedRealPath, removedIdentity)] });
  console.log(`已刪除 legacy local compatibility 設定：${removed.alias}`);
  console.log("這不會撤銷或修改 public managed authority；請在 Desktop 重新宣告 Repo。");
} else {
  const nextEntries = [];
  const auditEvents = entries.map(entry => {
    const target = targets.find(candidate => aliasCollisionKey(candidate.alias || "") === aliasCollisionKey(entry.alias));
    let rootPath = target?.canonical_path;
    let identity = target?.identity;
    let rootType = target?.kind;
    if (!rootPath) {
      try {
        const inspected = inspectFilesystemIdentity(canonical(entry.path));
        rootPath = inspected.real;
        identity = inspected.identity;
        if (!rootType && inspected.isRepository) rootType = "repository";
      } catch { rootPath = path.resolve(entry.path); }
    }
    return makeAuditEvent("ROOT_REMOVE_ALL", entry.alias, rootType, rootPath, identity);
  });
  if (auditEvents.length === 0) auditEvents.push({ action: "ROOT_REMOVE_ALL", alias: null, root_type: null, root_path_digest: null, root_identity_digest: null, filesystem_device: null, filesystem_inode: null, git_capability: "UNKNOWN", scope_item_count: 0 });
  else auditEvents[0].scope_item_count = entries.length;
  const nextTargets = targets.filter(target => target.status !== "ACTIVE" || !target.alias);
  atomicWritePair({ configPath, metadataPath, configText: renderConfigPreservingComments(configText, nextEntries), metadataText: metadataText(nextTargets, parentConfirmations), expectedConfigSha, expectedMetadataSha, auditEvents });
  console.log(`已清空 legacy local compatibility repo 清單，共移除 ${entries.length} 筆設定。`);
  console.log("硬碟 Repo 與 Desktop／Cloud declaration 均未變更。");
}
