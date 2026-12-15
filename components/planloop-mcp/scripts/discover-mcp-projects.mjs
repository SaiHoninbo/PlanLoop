#!/usr/bin/env node

// Bounded, interactive discovery for the local Root Manager. The selected
// parent is a discovery boundary only; all filesystem authority remains on
// explicitly materialized child repository/evidence mappings.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { aliasCollisionKey, aliasNear, atomicWritePair, inspectFilesystemIdentity, loadSidecar } from "./mcp-root-materialization.mjs";

const [parentArg, configPathArg, metadataPathArg, depthArg] = process.argv.slice(2);
if (!parentArg || !configPathArg) {
  console.error("usage: discover-mcp-projects.mjs PARENT CONFIG [METADATA] [DEPTH<=2]");
  process.exit(2);
}
const configPath = path.resolve(configPathArg);
const metadataPath = path.resolve(metadataPathArg || path.join(path.dirname(configPath), "mcp-project-targets.json"));
const requestedDepth = Number.parseInt(depthArg || "1", 10);
const scanDepth = Number.isFinite(requestedDepth) ? Math.max(1, Math.min(2, requestedDepth)) : 1;
const digest = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const canonical = value => fs.realpathSync.native(path.resolve(value));
const requestedParent = path.resolve(parentArg);
const dangerousChildBasenames = new Set(["desktop", "downloads"]);
const dangerousParent = value => {
  const lower = value.toLowerCase();
  const exact = new Set(["/", "/private", "/etc", "/var", "/system", "/library", "/users/md"]);
  const withoutPrivate = lower.startsWith("/private/") ? lower.slice("/private".length) : lower;
  return exact.has(lower) || exact.has(withoutPrivate) || dangerousChildBasenames.has(path.basename(value).toLowerCase());
};
if (dangerousParent(requestedParent)) {
  console.error(`拒絕掃描危險父資料夾：${requestedParent}`);
  process.exit(3);
}
const parent = canonical(requestedParent);
const home = canonical(process.env.HOME || process.cwd());
const parentLower = parent.toLowerCase();
if (dangerousParent(parent) || [home.toLowerCase(), path.join(home, ".codex").toLowerCase()].includes(parentLower)) {
  console.error(`拒絕掃描危險父資料夾：${parent}`);
  process.exit(3);
}

const evidenceNames = new Set(["evidence", "evidence-bundle", "evidence_bundle", "test-report", "test-reports", "test_report", "test_reports", "pm_directory", "測試報告", "證據"]);
const inside = candidate => {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};
/* Retained for compatibility with old generated diagnostics; discovery uses
 * the shared helper below so remote normalization stays identical everywhere. */
const safeRemote = raw => {
  if (!raw || /[\u0000-\u001f\u007f]/u.test(raw)) return undefined;
  const value = raw.trim();
  const scp = value.match(/^[^/\s:@]+@([^:/\s]+):(.+)$/);
  if (scp) return `${scp[1]}:${scp[2].split(/[?#]/, 1)[0]}`.slice(0, 512);
  try { const url = new URL(value); url.username = ""; url.password = ""; url.search = ""; url.hash = ""; return url.toString().replace(/\/$/, "").slice(0, 512); } catch { return value.includes("@") ? undefined : value.slice(0, 512); }
};
const gitInfo = directory => {
  try {
    const inspected = inspectFilesystemIdentity(directory);
    return { isRepository: inspected.isRepository, identity: inspected.identity, gitCommonDir: inspected.gitCommonDir };
  } catch { return undefined; }
};

const existingText = fs.existsSync(configPath)
  ? fs.readFileSync(configPath, "utf8")
  : "# One repo per line: alias=/absolute/path\n";
const existingAliases = new Map();
const existingAliasKeys = new Map();
for (const line of existingText.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
  const [alias, ...parts] = trimmed.split("=");
  const normalizedAlias = alias.normalize("NFKC").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(normalizedAlias) || parts.join("=").trim() === "") {
    console.error("mcp-roots.conf contains an invalid alias or path; no changes were made.");
    process.exit(4);
  }
  const aliasKey = aliasCollisionKey(normalizedAlias);
  if (existingAliasKeys.has(aliasKey)) {
    console.error("mcp-roots.conf contains duplicate or confusable aliases; no changes were made.");
    process.exit(4);
  }
  try {
    const canonicalPath = canonical(parts.join("="));
    if ([...existingAliases.keys()].includes(canonicalPath)) {
      console.error("mcp-roots.conf contains duplicate canonical paths; no changes were made.");
      process.exit(4);
    }
    existingAliases.set(canonicalPath, normalizedAlias);
    existingAliasKeys.set(aliasKey, canonicalPath);
  } catch {
    console.error("mcp-roots.conf contains a missing or non-canonical root; no changes were made.");
    process.exit(4);
  }
}
const existingSidecar = loadSidecar(metadataPath);
if (existingSidecar.state === "INVALID") {
  console.error("project target metadata sidecar invalid; no changes were made.");
  process.exit(4);
}
const existingRootKinds = new Map();
for (const target of existingSidecar.targets) {
  if (target.status === "ACTIVE" && target.alias && existingAliases.get(target.canonical_path) === target.alias) {
    existingRootKinds.set(target.canonical_path, target.kind);
  }
}

const hasFile = (directory, name) => {
  try { return fs.statSync(path.join(directory, name)).isFile(); } catch { return false; }
};
const hasDirectory = (directory, name) => {
  try { return fs.statSync(path.join(directory, name)).isDirectory(); } catch { return false; }
};
const sourceManifestSignal = directory => {
  if (hasFile(directory, "composer.json") && hasFile(directory, "artisan")) return "source_manifest";
  if (hasFile(directory, "pubspec.yaml") && hasDirectory(directory, "lib")) return "source_manifest";
  if (hasFile(directory, "package.json") && hasDirectory(directory, "src")) return "source_manifest";
  if (hasFile(directory, "package.json")) {
    try {
      if (fs.readdirSync(directory, { withFileTypes: true }).some(entry => entry.isFile() && /^nuxt\.config\.[^/]+$/u.test(entry.name))) return "source_manifest";
    } catch {}
  }
  return undefined;
};

const moduleDirectoryNames = new Set([
  "api", "app", "android", "backend", "client", "frontend", "integrations", "ios", "mobile", "scraper", "server", "src", "web",
]);
const previewModuleHints = records => {
  const hints = [];
  for (const record of records) {
    if (record.kind !== "repository") continue;
    let entries;
    try { entries = fs.readdirSync(record.canonical_path, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 128)) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
      const child = path.join(record.canonical_path, entry.name);
      const manifest = sourceManifestSignal(child);
      const namedSourceDirectory = moduleDirectoryNames.has(entry.name.normalize("NFKC").toLowerCase());
      if (!manifest && !namedSourceDirectory) continue;
      hints.push({ alias: record.alias, relativePath: entry.name, reason: manifest ? "source_manifest" : "source_directory" });
    }
  }
  return hints;
};

const records = [];
const seen = new Set();
const transientCommonDirs = new Map();
const MAX_CHILDREN = 1000;
const MAX_TARGETS = 5000;
const scan = (directory, depth) => {
  if (depth > scanDepth) return;
  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
  for (const entry of entries.slice(0, MAX_CHILDREN)) {
    if (records.length >= MAX_TARGETS) { console.error(`目標數量超過上限 ${MAX_TARGETS}，其餘保持未掃描。`); return; }
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const lexical = path.join(directory, entry.name);
    const canonicalPath = (() => { try { return canonical(lexical); } catch { return lexical; } })();
    const pathDigest = digest(canonicalPath);
    if (seen.has(pathDigest)) continue;
    seen.add(pathDigest);
    const escaped = !inside(canonicalPath);
    // Never persist an external realpath discovered through a symlink. Keep
    // the lexical in-bound candidate as rejected advisory metadata only.
    if (escaped) {
      const lexicalDigest = digest(lexical);
      records.push({ project_identity: `path:${lexicalDigest}`, display_name: entry.name, selected_parent: parent, kind: "excluded", status: "REJECTED", canonical_path: lexical, canonical_path_digest: lexicalDigest, scan_depth: depth, scan_status: "ERROR", classification_basis: "symlink_escape", reason: "SYMLINK_ESCAPE", discovered_at: new Date().toISOString() });
      continue;
    }
    if (!escaped && (dangerousParent(canonicalPath) || dangerousChildBasenames.has(path.basename(canonicalPath).toLowerCase()) || [home.toLowerCase(), path.join(home, ".codex").toLowerCase()].includes(canonicalPath.toLowerCase()))) {
      records.push({ project_identity: `path:${pathDigest}`, display_name: entry.name.normalize("NFC").slice(0, 160), selected_parent: parent, kind: "excluded", status: "REJECTED", canonical_path: canonicalPath, canonical_path_digest: pathDigest, scan_depth: depth, scan_status: "ERROR", classification_basis: "unknown", reason: "DANGEROUS_PATH", discovered_at: new Date().toISOString() });
      continue;
    }
    const git = !escaped ? gitInfo(canonicalPath) : undefined;
    if (git?.isRepository && git.gitCommonDir) transientCommonDirs.set(pathDigest, git.gitCommonDir);
    const lower = entry.name.normalize("NFC").toLowerCase();
    const existingKind = existingRootKinds.get(canonicalPath);
    const explicitRoot = !escaped && existingAliases.has(canonicalPath) && existingKind !== undefined;
    const sourceManifest = !escaped && !git?.isRepository ? sourceManifestSignal(canonicalPath) : undefined;
    const evidenceSignal = evidenceNames.has(lower) || lower.includes("test-report") || lower.includes("test_report");
    let classificationBasis;
    let kind;
    let reason;
    if (escaped) {
      classificationBasis = "symlink_escape";
      kind = "excluded";
      reason = "SYMLINK_ESCAPE";
    } else if (git?.isRepository) {
      classificationBasis = "git_top_level";
      kind = "repository";
      if (existingKind && existingKind !== "repository") reason = "ROOT_TYPE_CHANGED";
    } else if (explicitRoot && (existingKind === "directory" || existingKind === "evidence")) {
      classificationBasis = "explicit_local_root";
      kind = existingKind;
      reason = existingKind === "directory" ? "EXPLICIT_DIRECTORY_ROOT" : "EXPLICIT_EVIDENCE_ROOT";
    } else if (existingKind === "repository") {
      classificationBasis = "unknown";
      kind = "excluded";
      reason = "ROOT_TYPE_CHANGED";
    } else if (evidenceSignal) {
      classificationBasis = "evidence_signal";
      kind = "evidence";
      reason = "EVIDENCE_SIGNAL";
    } else if (existingAliases.has(canonicalPath)) {
      // Legacy explicit roots without a typed sidecar retain their existing
      // repository classification until the manager explicitly reclassifies them.
      classificationBasis = "explicit_local_root";
      kind = "repository";
      reason = "EXPLICIT_LOCAL_ROOT";
    } else if (sourceManifest) {
      classificationBasis = "source_manifest";
      kind = "repository";
      reason = "SOURCE_MANIFEST";
    } else {
      classificationBasis = "unknown";
      kind = "excluded";
      reason = "NO_REPOSITORY_OR_EVIDENCE_SIGNAL";
    }
    const identity = git?.isRepository
      ? git.identity
      : explicitRoot && git?.identity
        ? { filesystem_device: git.identity.filesystem_device, filesystem_inode: git.identity.filesystem_inode }
        : undefined;
    records.push({
      project_identity: identity?.remote ? "remote:" + digest(identity.remote) : "path:" + pathDigest,
      display_name: entry.name.normalize("NFC").slice(0, 160),
      selected_parent: parent,
      kind,
      status: kind === "repository" ? "PENDING" : explicitRoot && kind !== "excluded" ? "ACTIVE" : "REJECTED",
      canonical_path: canonicalPath,
      canonical_path_digest: pathDigest,
      scan_depth: depth,
      scan_status: escaped ? "ERROR" : "SCANNED",
      classification_basis: classificationBasis,
      ...(identity ? { identity } : {}),
      reason,
      discovered_at: new Date().toISOString(),
    });
    if (!escaped && depth < scanDepth && kind === "excluded") scan(canonicalPath, depth + 1);
  }
  if (entries.length > MAX_CHILDREN) console.error(`子項目超過上限 ${MAX_CHILDREN}，其餘保持 excluded/pending 未掃描。`);
};
scan(parent, 1);
const metadataExists = fs.existsSync(metadataPath);
let metadata;
if (!metadataExists) {
  metadata = { schemaVersion: 1, targets: [] };
} else {
  try {
    const metadataStat = fs.statSync(metadataPath);
    if (!metadataStat.isFile() || metadataStat.size > 2 * 1024 * 1024) throw new Error("metadata-size");
    const metadataText = fs.readFileSync(metadataPath, "utf8");
    if (Buffer.byteLength(metadataText, "utf8") > 2 * 1024 * 1024) throw new Error("metadata-size");
    metadata = JSON.parse(metadataText);
  } catch {
    console.error("project target metadata sidecar invalid; no changes were made.");
    process.exit(4);
  }
}
const isValidMetadataTarget = item => {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const allowed = new Set(["project_identity", "display_name", "selected_parent", "alias", "kind", "status", "canonical_path", "canonical_path_digest", "scan_depth", "scan_status", "classification_basis", "identity", "reason", "discovered_at"]);
  if (Object.keys(item).some(key => !allowed.has(key))) return false;
  if (typeof item.project_identity !== "string" || !/^(path|remote):[a-f0-9]{64}$/i.test(item.project_identity)) return false;
  if (typeof item.display_name !== "string" || item.display_name.length > 160 || /[\u0000-\u001f\u007f]/u.test(item.display_name)) return false;
  if (typeof item.selected_parent !== "string" || !path.isAbsolute(item.selected_parent) || path.resolve(item.selected_parent) !== item.selected_parent) return false;
  if (item.alias !== undefined && (typeof item.alias !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(item.alias))) return false;
  if (!["repository", "evidence", "directory", "excluded"].includes(item.kind) || !["ACTIVE", "PENDING", "REJECTED"].includes(item.status)) return false;
  if (item.kind === "excluded" && item.status === "ACTIVE") return false;
  if (typeof item.canonical_path !== "string" || !path.isAbsolute(item.canonical_path) || path.resolve(item.canonical_path) !== item.canonical_path || /[\u0000-\u001f\u007f]/u.test(item.canonical_path)) return false;
  if (!/^[a-f0-9]{64}$/i.test(item.canonical_path_digest || "") || digest(item.canonical_path) !== item.canonical_path_digest.toLowerCase()) return false;
  if (!Number.isInteger(item.scan_depth) || item.scan_depth < 1 || item.scan_depth > 2) return false;
  if (!["SCANNED", "PENDING", "ERROR"].includes(item.scan_status)) return false;
  if (item.classification_basis !== undefined && !["git_top_level", "evidence_signal", "explicit_local_root", "source_manifest", "symlink_escape", "unknown"].includes(item.classification_basis)) return false;
  if (item.classification_basis !== undefined) {
    const allowed = item.kind === "repository" ? ["git_top_level", "source_manifest", "explicit_local_root"] : item.kind === "evidence" ? ["evidence_signal", "explicit_local_root"] : item.kind === "directory" ? ["explicit_local_root"] : ["unknown", "symlink_escape"];
    if (!allowed.includes(item.classification_basis)) return false;
    if (item.kind === "directory" && item.reason !== "EXPLICIT_DIRECTORY_ROOT") return false;
  }
  if (item.kind === "directory" && (item.classification_basis !== "explicit_local_root" || item.reason !== "EXPLICIT_DIRECTORY_ROOT")) return false;
  if (item.reason !== undefined && (typeof item.reason !== "string" || item.reason.length > 128 || /[\u0000-\u001f\u007f]/u.test(item.reason))) return false;
  if (item.discovered_at !== undefined && (typeof item.discovered_at !== "string" || Number.isNaN(Date.parse(item.discovered_at)))) return false;
  if (item.identity !== undefined) {
    if (!item.identity || typeof item.identity !== "object" || Array.isArray(item.identity)) return false;
    const keys = Object.keys(item.identity);
    if (keys.some(key => !["remote", "default_branch", "filesystem_device", "filesystem_inode"].includes(key))) return false;
    if (item.identity.remote !== undefined && (typeof item.identity.remote !== "string" || item.identity.remote.length > 512 || item.identity.remote.includes("@") || /[\u0000-\u001f\u007f]/u.test(item.identity.remote))) return false;
    if (item.identity.default_branch !== undefined && (typeof item.identity.default_branch !== "string" || item.identity.default_branch.length > 128 || /[\u0000-\u001f\u007f]/u.test(item.identity.default_branch))) return false;
    if (item.identity.filesystem_device !== undefined && (typeof item.identity.filesystem_device !== "string" || !/^[1-9][0-9]*$/u.test(item.identity.filesystem_device))) return false;
    if (item.identity.filesystem_inode !== undefined && (typeof item.identity.filesystem_inode !== "string" || !/^[1-9][0-9]*$/u.test(item.identity.filesystem_inode))) return false;
    if ((item.kind === "directory" || item.kind === "evidence") && item.identity.remote !== undefined) return false;
  }
  if (item.kind === "directory" && (!item.identity?.filesystem_device || !item.identity?.filesystem_inode)) return false;
  return true;
};
const isValidParentConfirmation = item => {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  if (Object.keys(item).some(key => !["selected_parent", "generation", "confirmed_at"].includes(key))) return false;
  return typeof item.selected_parent === "string" && path.isAbsolute(item.selected_parent) && path.resolve(item.selected_parent) === item.selected_parent && !/[\u0000-\u001f\u007f]/u.test(item.selected_parent)
    && Number.isSafeInteger(item.generation) && item.generation >= 1
    && typeof item.confirmed_at === "string" && !Number.isNaN(Date.parse(item.confirmed_at));
};
if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || Object.keys(metadata).some(key => !["schemaVersion", "targets", "parent_confirmations"].includes(key)) || metadata.schemaVersion !== 1 || !Array.isArray(metadata.targets) || metadata.targets.length > 5000 || metadata.targets.some(item => !isValidMetadataTarget(item)) || (metadata.parent_confirmations !== undefined && (!Array.isArray(metadata.parent_confirmations) || metadata.parent_confirmations.length > 1000 || metadata.parent_confirmations.some(item => !isValidParentConfirmation(item))))) {
  console.error("project target metadata sidecar invalid; no changes were made.");
  process.exit(4);
}
const parentConfirmations = metadata.parent_confirmations || [];
const confirmationParents = new Set();
for (const confirmation of parentConfirmations) {
  if (confirmationParents.has(confirmation.selected_parent)) {
    console.error("project target metadata sidecar contains duplicate parent confirmations; no changes were made.");
    process.exit(4);
  }
  confirmationParents.add(confirmation.selected_parent);
}
const metadataTargets = [];
const metadataDigests = new Set();
const metadataAliases = new Set();
const metadataAliasKeys = new Set();
for (const item of metadata.targets || []) {
  const itemAlias = item.alias ? String(item.alias).toLowerCase() : undefined;
  if (metadataDigests.has(item.canonical_path_digest.toLowerCase()) || (itemAlias && (metadataAliases.has(itemAlias) || metadataAliasKeys.has(aliasCollisionKey(itemAlias))))) {
    console.error("project target metadata sidecar contains a duplicate path or alias; no changes were made.");
    process.exit(4);
  }
  metadataDigests.add(item.canonical_path_digest.toLowerCase());
  if (itemAlias) { metadataAliases.add(itemAlias); metadataAliasKeys.add(aliasCollisionKey(itemAlias)); }
  metadataTargets.push({ ...item, canonical_path_digest: item.canonical_path_digest.toLowerCase(), ...(itemAlias ? { alias: itemAlias } : {}) });
}
for (const item of metadataTargets) {
  const identityRemote = item.identity?.remote;
  const expectedProjectIdentity = identityRemote ? `remote:${digest(identityRemote)}` : `path:${digest(item.canonical_path)}`;
  if (String(item.project_identity).toLowerCase() !== expectedProjectIdentity) {
    console.error("project target metadata sidecar identity mismatch; no changes were made.");
    process.exit(4);
  }
}
const oldByPath = new Map(metadataTargets.map(item => [item.canonical_path_digest, item]));
const existingTransientCommonDirs = new Map();
for (const [existingPath] of existingAliases) {
  try {
    const inspected = inspectFilesystemIdentity(existingPath);
    if (inspected.gitCommonDir) existingTransientCommonDirs.set(digest(inspected.real), inspected.gitCommonDir);
  } catch {}
}
const parentConfirmed = parentConfirmations.some(item => item.selected_parent === parent);
const samePathIdentityConflict = (left, right) => {
  if (!left || !right || left.canonical_path !== right.canonical_path) return false;
  const leftRemote = left.identity?.remote;
  const rightRemote = right.identity?.remote;
  if (leftRemote || rightRemote) {
    if (leftRemote !== rightRemote) return true;
  }
  const fields = ["filesystem_device", "filesystem_inode"];
  return fields.some(field => (left.identity?.[field] !== undefined || right.identity?.[field] !== undefined) && left.identity?.[field] !== right.identity?.[field]);
};
const identitiesMatch = (left, right) => {
  if (!left?.identity || !right?.identity) return false;
  if (left.identity.remote !== undefined || right.identity.remote !== undefined) {
    if (!left.identity.remote || !right.identity.remote || left.identity.remote !== right.identity.remote) return false;
  }
  if (left.identity.filesystem_device !== undefined || right.identity.filesystem_device !== undefined || left.identity.filesystem_inode !== undefined || right.identity.filesystem_inode !== undefined) {
    if (!left.identity.filesystem_device || !right.identity.filesystem_device || !left.identity.filesystem_inode || !right.identity.filesystem_inode) return false;
    if (left.identity.filesystem_device !== right.identity.filesystem_device || left.identity.filesystem_inode !== right.identity.filesystem_inode) return false;
  }
  return Boolean(left.identity.remote || (left.identity.filesystem_device && left.identity.filesystem_inode));
};
const identityRelation = (left, right) => {
  if (!left?.identity || !right?.identity) return undefined;
  if (left.identity.filesystem_device && left.identity.filesystem_inode && right.identity.filesystem_device && right.identity.filesystem_inode
    && left.identity.filesystem_device === right.identity.filesystem_device && left.identity.filesystem_inode === right.identity.filesystem_inode) return "SAME_FILESYSTEM_IDENTITY";
  const leftCommon = transientCommonDirs.get(left.canonical_path_digest) || existingTransientCommonDirs.get(left.canonical_path_digest);
  const rightCommon = transientCommonDirs.get(right.canonical_path_digest) || existingTransientCommonDirs.get(right.canonical_path_digest);
  if (leftCommon && rightCommon && leftCommon === rightCommon) return "SAME_REPO_WORKTREE";
  if (left.identity.remote && right.identity.remote && left.identity.remote === right.identity.remote) return "SAME_LOGICAL_REPO";
  return undefined;
};
const duplicateIdentityReasons = new Map();
const duplicateIdentityPeers = new Map();
const addDuplicatePeer = (digestValue, peer) => {
  const peers = duplicateIdentityPeers.get(digestValue) || [];
  peers.push(peer);
  duplicateIdentityPeers.set(digestValue, peers);
};
for (let index = 0; index < records.length; index += 1) {
  const record = records[index];
  if (record.kind !== "repository") continue;
  for (let previousIndex = 0; previousIndex < index; previousIndex += 1) {
    const previous = records[previousIndex];
    if (previous.kind !== "repository") continue;
    const relation = identityRelation(previous, record);
    if (relation) {
      const firstDuplicate = !duplicateIdentityReasons.has(record.canonical_path_digest);
      if (firstDuplicate) duplicateIdentityReasons.set(record.canonical_path_digest, relation);
      if (!duplicateIdentityPeers.get(record.canonical_path_digest)?.some(peer => peer.canonical_path_digest === previous.canonical_path_digest)) addDuplicatePeer(record.canonical_path_digest, previous);
      if (!duplicateIdentityPeers.get(previous.canonical_path_digest)?.some(peer => peer.canonical_path_digest === record.canonical_path_digest)) addDuplicatePeer(previous.canonical_path_digest, record);
      if (firstDuplicate) console.warn(`${relation}：${record.display_name} 與 ${previous.display_name} 屬於同一 repository identity；第二個 target 保持 PENDING。`);
    }
  }
}
const movedByDigest = new Map();
const used = new Set([...existingAliases.values(), ...metadataTargets.flatMap(item => item.alias ? [item.alias] : [])].map(alias => aliasCollisionKey(String(alias))));
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
});
// Buffer lines as they arrive so piped confirmations cannot be lost between prompts.
const lines = rl[Symbol.asyncIterator]();
const ask = async prompt => {
  process.stdout.write(prompt);
  const line = await lines.next();
  return line.done ? "" : line.value;
};
const explicitDirectoryApprovals = new Set();
const directoryCandidates = records.filter(record => record.kind === "excluded" && record.reason === "NO_REPOSITORY_OR_EVIDENCE_SIGNAL");
if (directoryCandidates.length > 0) {
  console.log("以下普通資料夾仍是 excluded。可選一個以 DIRECTORY Root 類型明確授權；其他目標保持 excluded。");
  directoryCandidates.forEach((record, index) => console.log(`${index + 1}. ${record.canonical_path}`));
  const selection = String(await ask("輸入要授權的資料夾編號；Enter 略過：")).trim();
  if (/^[1-9][0-9]*$/u.test(selection) && Number(selection) <= directoryCandidates.length) {
    const selected = directoryCandidates[Number(selection) - 1];
    try {
      const inspected = inspectFilesystemIdentity(selected.canonical_path);
      if (inspected.isRepository || !fs.statSync(selected.canonical_path).isDirectory()) {
        console.error("選定路徑不是可明確分類的非 Git 資料夾；保持 excluded。");
      } else {
        selected.kind = "directory";
        selected.classification_basis = "explicit_local_root";
        selected.identity = {
          filesystem_device: inspected.identity.filesystem_device,
          filesystem_inode: inspected.identity.filesystem_inode,
        };
        selected.reason = "EXPLICIT_DIRECTORY_ROOT";
        explicitDirectoryApprovals.add(selected.canonical_path_digest);
      }
    } catch {
      console.error("選定路徑的 filesystem identity 無法驗證；保持 excluded。");
    }
  }
}
const aliasFor = record => {
  const old = oldByPath.get(record.canonical_path_digest);
  if (old?.alias) {
    const oldAlias = String(old.alias).toLowerCase();
    const oldKey = aliasCollisionKey(oldAlias);
    const conflictingPath = [...existingAliases.entries()].find(([candidatePath, alias]) => aliasCollisionKey(String(alias)) === oldKey && candidatePath !== record.canonical_path)?.[0];
    const metadataConflict = [...oldByPath.values()].find(item => aliasCollisionKey(String(item.alias || "")) === oldKey && item.canonical_path_digest !== record.canonical_path_digest);
    if (!conflictingPath && !metadataConflict) return oldAlias;
  }
  if (existingAliases.has(record.canonical_path)) return String(existingAliases.get(record.canonical_path)).toLowerCase();
  const moved = metadataTargets.find(item => existingAliases.has(item.canonical_path)
    && !records.some(candidate => candidate.canonical_path_digest === item.canonical_path_digest)
    && identitiesMatch(item, record));
  if (moved?.alias) { movedByDigest.set(record.canonical_path_digest, moved); return String(moved.alias).toLowerCase(); }
  const source = record.identity?.remote ? path.basename(record.identity.remote.replace(/[\\/]+$/, ""), ".git") : record.display_name;
  let base = source.normalize("NFKC").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(source) || !base) base = `${base || "project"}_${record.canonical_path_digest.slice(0, 8)}`;
  if (used.has(aliasCollisionKey(base))) base = `${base.slice(0, 54)}_${record.canonical_path_digest.slice(0, 8)}`;
  used.add(aliasCollisionKey(base));
  return base;
};
for (const record of records) if (record.kind === "repository" || record.kind === "evidence" || record.kind === "directory") record.alias = aliasFor(record);
const moduleHints = previewModuleHints(records);
console.log(`掃描邊界：${parent}（depth<=${scanDepth}；parent 不會成為 active root）`);
for (const record of records) console.log(`- ${record.kind}: ${record.display_name}${record.kind === "repository" || record.kind === "evidence" || record.kind === "directory" ? ` -> ${record.alias}` : "（不匯入）"}`);
for (const hint of moduleHints) console.log(`- module_hint: ${hint.alias}/${hint.relativePath}（${hint.reason}；preview only，不建立 root）`);
const answer = await ask("輸入「確認匯入」以 materialize confirmed repository/evidence/explicit directory targets：");
rl.close();
if (String(answer).trim() !== "確認匯入") { console.log("已取消；設定沒有變更。"); process.exit(0); }

const existingDiscoveredPath = records.some(record => existingAliases.has(record.canonical_path));
const initialScan = ((metadataTargets.length === 0) && !existingDiscoveredPath) || (!metadataExists && !existingDiscoveredPath);
const materialized = records.map(record => {
  if (record.kind !== "repository" && record.kind !== "evidence" && record.kind !== "directory") return record;
  const prior = oldByPath.get(record.canonical_path_digest);
  if (prior && samePathIdentityConflict(prior, record)) {
    delete record.alias;
    return { ...record, status: "PENDING", reason: "IDENTITY_CONFLICT" };
  }
  // Metadata is advisory: an ACTIVE sidecar record without a currently
  // materialized roots-config alias must not resurrect filesystem authority.
  const previouslyActive = existingAliases.has(record.canonical_path);
  // An explicit confirmation can activate a newly discovered evidence
  // signal even when a non-empty sidecar already exists. New repository or
  // source-manifest children remain PENDING until separately approved.
  const confirmedEvidence = record.kind === "evidence" && record.classification_basis === "evidence_signal" && !parentConfirmed;
  const moved = movedByDigest.get(record.canonical_path_digest);
  const duplicateIdentity = duplicateIdentityReasons.get(record.canonical_path_digest);
  const duplicatePeers = duplicateIdentityPeers.get(record.canonical_path_digest) || [];
  const hasExistingActiveDuplicate = duplicatePeers.some(peer => existingAliases.has(peer.canonical_path));
  const duplicateRequiresApproval = Boolean(!previouslyActive && (duplicateIdentity || hasExistingActiveDuplicate));
  const explicitlyApprovedDirectory = record.kind === "directory" && explicitDirectoryApprovals.has(record.canonical_path_digest);
  const canActivate = record.kind === "directory"
    ? previouslyActive || explicitlyApprovedDirectory
    : initialScan || previouslyActive || confirmedEvidence || moved?.status === "ACTIVE";
  return { ...record, status: duplicateRequiresApproval ? "PENDING" : canActivate ? "ACTIVE" : "PENDING", ...(duplicateRequiresApproval ? { reason: duplicateIdentity || "SAME_REPOSITORY_IDENTITY" } : moved ? { reason: "MOVED_EXISTING_TARGET" } : {}) };
});
const discoveredDigests = new Set(materialized.map(record => record.canonical_path_digest));
for (const old of metadataTargets) if (!discoveredDigests.has(old.canonical_path_digest)) materialized.push(old);
if (materialized.length > 5000) {
  console.error("project target metadata exceeds the bounded target limit; no changes were made.");
  process.exit(4);
}
const discoveredByDigest = new Map(records.map(record => [record.canonical_path_digest, record]));
let payload = existingText;
if (payload.length > 0 && !payload.endsWith("\n")) payload += "\n";
for (const record of materialized) {
  // Only targets observed in this scan may be materialized into the explicit
  // roots config. Undiscovered stale metadata remains advisory and inert.
  if (!discoveredByDigest.has(record.canonical_path_digest)) continue;
  if ((record.kind === "repository" || record.kind === "evidence" || record.kind === "directory") && record.status === "ACTIVE" && !existingAliases.has(record.canonical_path)) payload += `${record.alias}=${record.canonical_path}\n`;
}
// The confirmation is a durable boundary decision, not an evidence shortcut.
// Persist it even when the first scan contains no evidence child so a later
// folder cannot become readable merely because the operator confirms another
// scan. Explicit root mutation/approval is required for later children.
const shouldConfirmParent = !parentConfirmed;
const updatedParentConfirmations = shouldConfirmParent
  ? [...parentConfirmations, { selected_parent: parent, generation: parentConfirmations.reduce((max, item) => Math.max(max, item.generation), 0) + 1, confirmed_at: new Date().toISOString() }]
  : parentConfirmations;
const metadataPayload = `${JSON.stringify({ schemaVersion: 1, targets: materialized, ...(updatedParentConfirmations.length > 0 ? { parent_confirmations: updatedParentConfirmations } : {}) }, null, 2)}\n`;
try {
  const expectedConfigSha = fs.existsSync(configPath) ? digest(fs.readFileSync(configPath, "utf8")) : digest("");
  const expectedMetadataSha = fs.existsSync(metadataPath) ? digest(fs.readFileSync(metadataPath, "utf8")) : "__ABSENT__";
  atomicWritePair({ configPath, metadataPath, configText: payload, metadataText: metadataPayload, expectedConfigSha, expectedMetadataSha });
} catch (error) {
  console.error(`materialization failed; existing files were left unchanged: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(4);
}
const confirmed = materialized.filter(item => (item.kind === "repository" || item.kind === "evidence" || item.kind === "directory") && item.status === "ACTIVE").length;
const pending = materialized.filter(item => (item.kind === "repository" || item.kind === "evidence" || item.kind === "directory") && item.status === "PENDING").length;
console.log(`已 materialize ${confirmed} 個 confirmed target（repository + evidence + existing directory）；另有 ${pending} 個新 target 保持 PENDING，unknown/excluded/parent 保持非 active。`);
