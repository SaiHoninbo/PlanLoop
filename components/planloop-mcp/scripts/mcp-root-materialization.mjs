#!/usr/bin/env node

// Shared, device-local materialization helpers for the Root Manager. This is
// deliberately a small file/config transaction utility; it does not create a
// second authority model and it never grants filesystem access by itself.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const MAX_PROJECT_TARGETS_BYTES = 2 * 1024 * 1024;
export const MAX_DISCOVERY_TARGETS = 5000;
export const MAX_ROOT_AUDIT_BYTES = 4 * 1024 * 1024;
const ROOT_AUDIT_ACTIONS = new Set([
  "ROOT_ADD", "ROOT_REMOVE", "ROOT_RENAME", "ROOT_REMOVE_ALL", "ROOT_IDENTITY_REVALIDATE", "ROOT_IDENTITY_REVALIDATE_ROLLBACK",
  "ROOT_IDENTITY_RECOVERY_BASELINE",
  "ROOT_DISCOVERY_MATERIALIZE", "ROOT_DISCOVERY_CONFIRMED",
  "CODEX_CONFIG_DIAGNOSTIC_GRANT", "CODEX_CONFIG_DIAGNOSTIC_REVOKE",
]);
const ROOT_AUDIT_TYPES = new Set(["repository", "evidence", "directory"]);
const ROOT_AUDIT_GIT_CAPABILITIES = new Set(["AVAILABLE", "NOT_APPLICABLE", "UNKNOWN"]);
const EVIDENCE_SIGNAL_NAMES = new Set(["evidence", "evidence-bundle", "evidence_bundle", "test-report", "test-reports", "test_report", "test_reports", "pm_directory", "測試報告", "證據"]);

function isEvidenceSignalName(value) {
  const normalized = String(value ?? "").normalize("NFC").toLowerCase();
  return EVIDENCE_SIGNAL_NAMES.has(normalized) || normalized.includes("test-report") || normalized.includes("test_report");
}

export function digest(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function canonical(value) {
  return fs.realpathSync.native(path.resolve(value));
}

const SYSTEM_DATA_VOLUME_PATH = "/System/Volumes/Data";
const APFS_VOLUME_UUID = /^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/u;

export function currentSystemDataVolumeIdentity() {
  if (process.platform !== "darwin") return undefined;
  try {
    const before = fs.lstatSync(SYSTEM_DATA_VOLUME_PATH, { bigint: true });
    if (!before.isDirectory()) return undefined;
    const plist = execFileSync("/usr/sbin/diskutil", ["info", "-plist", SYSTEM_DATA_VOLUME_PATH], {
      encoding: "utf8", timeout: 5_000, maxBuffer: 256 * 1024, stdio: ["ignore", "pipe", "ignore"],
    });
    const plistValue = key => {
      const marker = `<key>${key}</key>`;
      const index = plist.indexOf(marker);
      if (index < 0 || index !== plist.lastIndexOf(marker)) return undefined;
      return plist.slice(index + marker.length).match(/^\s*<string>([^<&]+)<\/string>/u)?.[1];
    };
    const mountPoint = plistValue("MountPoint");
    const filesystemType = plistValue("FilesystemType")?.toLowerCase();
    const filesystemVolumeUuid = plistValue("VolumeUUID")?.toUpperCase();
    const after = fs.lstatSync(SYSTEM_DATA_VOLUME_PATH, { bigint: true });
    if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino || mountPoint !== SYSTEM_DATA_VOLUME_PATH || filesystemType !== "apfs" || !filesystemVolumeUuid || !APFS_VOLUME_UUID.test(filesystemVolumeUuid)) return undefined;
    return { filesystem_device: after.dev.toString(), filesystem_volume_uuid: filesystemVolumeUuid };
  } catch {
    return undefined;
  }
}

// Retain the historical SMB source observation used by explicitly bound roots.
// Device numbers can change after a remount, so the source and inode are used
// together with the Git directory digests for those existing bindings.
function normalizeSmbSource(value) {
  if (typeof value !== "string" || /[\u0000-\u0020\u007f?#]/u.test(value)) throw new Error("Invalid SMB source.");
  const match = value.match(/^smb:\/\/([^/@:]+)\/([^/]+)\/?$/iu);
  if (!match) throw new Error("Invalid SMB source.");
  return `smb://${match[1].toLowerCase()}/${match[2]}`;
}

export function findSmbMountIdentity(rootPath, mountOutput) {
  const resolvedRoot = path.resolve(rootPath);
  const decode = value => value.replace(/\\([0-7]{3})/gu, (_match, octal) => String.fromCharCode(Number.parseInt(octal, 8)));
  const mounts = String(mountOutput ?? "").split(/\r?\n/u).flatMap(line => {
    const separator = line.lastIndexOf(" on ");
    if (separator <= 0) return [];
    const source = decode(line.slice(0, separator).trim());
    const rest = line.slice(separator + 4);
    const optionStart = rest.lastIndexOf(" (");
    if (optionStart < 0 || !rest.endsWith(")")) return [];
    return [{ source, mountPoint: decode(rest.slice(0, optionStart)), options: rest.slice(optionStart + 2, -1).split(",").map(option => option.trim()) }];
  }).filter(item => resolvedRoot === item.mountPoint || resolvedRoot.startsWith(`${item.mountPoint.replace(/\/$/u, "")}/`))
    .sort((left, right) => right.mountPoint.length - left.mountPoint.length);
  const mount = mounts[0];
  if (!mount || !mount.options.includes("smbfs")) return undefined;
  const source = mount.source.replace(/^\/\/[^/@]+@/u, "//");
  const match = source.match(/^\/\/([^/]+)\/([^/]+)$/u);
  if (!match) throw new Error("Could not identify the mounted SMB source.");
  return { mount_point: mount.mountPoint, identity: normalizeSmbSource(`smb://${match[1]}/${match[2]}`) };
}

export function currentSmbMountIdentity(rootPath) {
  const output = execFileSync("/sbin/mount", [], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 1024 * 1024,
  });
  return findSmbMountIdentity(rootPath, output);
}

export function normalizeAlias(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 64);
}

/**
 * Keep the persisted alias protocol ASCII-only while making non-ASCII project
 * names usable.  The path/name seed makes the fallback deterministic for the
 * same target, and the caller still applies its normal collision checks.
 */
export function aliasOrFallback(value, seed = value) {
  const normalized = normalizeAlias(value);
  if (normalized) return normalized;
  return `repo_${digest(String(seed ?? "")).slice(0, 10)}`;
}

const CONFUSABLES = new Map([
  ["а", "a"], ["ｅ", "e"], ["і", "i"], ["ο", "o"], ["о", "o"],
  ["р", "p"], ["с", "c"], ["х", "x"], ["у", "y"], ["Α", "a"],
  ["Β", "b"], ["Ε", "e"], ["Ι", "i"], ["Κ", "k"], ["Μ", "m"],
  ["Ν", "n"], ["Ο", "o"], ["Ρ", "p"], ["Τ", "t"], ["Χ", "x"],
]);

export function aliasCollisionKey(value) {
  const normalized = String(value ?? "").normalize("NFKC").toLowerCase();
  return [...normalized].map(char => CONFUSABLES.get(char) ?? char).join("").replace(/[_-]+/g, "");
}

export function aliasConfusable(left, right) {
  return aliasCollisionKey(left) !== "" && aliasCollisionKey(left) === aliasCollisionKey(right);
}

function boundedEditDistance(left, right, maxDistance = 1) {
  if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    let minimum = current[0];
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      const value = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + cost,
      );
      current[column] = value;
      minimum = Math.min(minimum, value);
    }
    if (minimum > maxDistance) return maxDistance + 1;
    previous = current;
  }
  return previous[right.length];
}

export function aliasNear(left, right, maxDistance = 1) {
  const leftKey = aliasCollisionKey(left);
  const rightKey = aliasCollisionKey(right);
  if (!leftKey || !rightKey || leftKey === rightKey) return false;
  const distance = boundedEditDistance(leftKey, rightKey, maxDistance);
  const maxLength = Math.max(leftKey.length, rightKey.length);
  return distance <= maxDistance || (maxLength >= 8 && distance / maxLength <= 0.1);
}

export function parseConfig(text) {
  const entries = [];
  const aliases = new Set();
  const aliasKeys = new Set();
  const paths = new Set();
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!line.includes("=")) throw new Error("CONFIG_INVALID_LINE");
    const index = line.indexOf("=");
    const alias = normalizeAlias(line.slice(0, index).trim());
    const targetPath = line.slice(index + 1).trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(alias) || !path.isAbsolute(targetPath)) throw new Error("CONFIG_INVALID_LINE");
    const key = aliasCollisionKey(alias);
    if (aliases.has(alias) || aliasKeys.has(key)) throw new Error("CONFIG_DUPLICATE_ALIAS");
    let canonicalPath = path.resolve(targetPath);
    try { canonicalPath = canonical(targetPath); } catch {}
    if (paths.has(canonicalPath)) throw new Error("CONFIG_DUPLICATE_PATH");
    aliases.add(alias);
    aliasKeys.add(key);
    paths.add(canonicalPath);
    entries.push({ alias, path: targetPath });
  }
  return entries;
}

export function renderConfigPreservingComments(text, entries) {
  const desired = new Set(entries.map(entry => `${entry.alias}=${entry.path}`));
  const lines = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) { lines.push(rawLine); continue; }
    if (trimmed.startsWith("#")) { lines.push(rawLine); continue; }
    const index = trimmed.indexOf("=");
    const key = index > 0 ? `${normalizeAlias(trimmed.slice(0, index))}=${trimmed.slice(index + 1).trim()}` : trimmed;
    if (desired.has(key)) { lines.push(rawLine); desired.delete(key); }
  }
  for (const entry of entries) {
    const key = `${entry.alias}=${entry.path}`;
    if (desired.has(key)) { lines.push(key); desired.delete(key); }
  }
  return `${lines.join("\n").replace(/\n+$/u, "")}\n`;
}

export function loadSidecar(metadataPath) {
  if (!fs.existsSync(metadataPath)) return { state: "ABSENT", targets: [], parent_confirmations: [] };
  let parsed;
  try {
    const stat = fs.statSync(metadataPath);
    if (!stat.isFile() || stat.size > MAX_PROJECT_TARGETS_BYTES) return { state: "INVALID", targets: [], parent_confirmations: [] };
    parsed = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  } catch {
    return { state: "INVALID", targets: [], parent_confirmations: [] };
  }
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.targets) || parsed.targets.length > MAX_DISCOVERY_TARGETS || Object.keys(parsed).some(key => !["schemaVersion", "targets", "parent_confirmations"].includes(key))) {
    return { state: "INVALID", targets: [], parent_confirmations: [] };
  }
  const parentConfirmations = parsed.parent_confirmations ?? [];
  if (!Array.isArray(parentConfirmations) || parentConfirmations.length > 1000) return { state: "INVALID", targets: [], parent_confirmations: [] };
  const confirmationParents = new Set();
  for (const confirmation of parentConfirmations) {
    if (!confirmation || typeof confirmation !== "object" || Array.isArray(confirmation) || Object.keys(confirmation).some(key => !["selected_parent", "generation", "confirmed_at"].includes(key)) || typeof confirmation.selected_parent !== "string" || !path.isAbsolute(confirmation.selected_parent) || path.resolve(confirmation.selected_parent) !== confirmation.selected_parent || /[\u0000-\u001f\u007f]/u.test(confirmation.selected_parent) || !Number.isSafeInteger(confirmation.generation) || confirmation.generation < 1 || typeof confirmation.confirmed_at !== "string" || Number.isNaN(Date.parse(confirmation.confirmed_at)) || confirmationParents.has(confirmation.selected_parent)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    confirmationParents.add(confirmation.selected_parent);
  }
  const paths = new Set();
  const aliases = new Set();
  const aliasKeys = new Set();
  for (const item of parsed.targets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    const allowed = new Set(["project_identity", "display_name", "selected_parent", "alias", "kind", "status", "canonical_path", "canonical_path_digest", "scan_depth", "scan_status", "classification_basis", "identity", "reason", "discovered_at"]);
    if (Object.keys(item).some(key => !allowed.has(key))) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (typeof item.project_identity !== "string" || !/^(path|remote):[a-f0-9]{64}$/iu.test(item.project_identity)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (typeof item.display_name !== "string" || item.display_name.length > 160 || /[\u0000-\u001f\u007f]/u.test(item.display_name)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (typeof item.selected_parent !== "string" || !path.isAbsolute(item.selected_parent) || path.resolve(item.selected_parent) !== item.selected_parent || /[\u0000-\u001f\u007f]/u.test(item.selected_parent)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (typeof item.canonical_path !== "string" || !path.isAbsolute(item.canonical_path) || path.resolve(item.canonical_path) !== item.canonical_path || /[\u0000-\u001f\u007f]/u.test(item.canonical_path)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (typeof item.canonical_path_digest !== "string" || !/^[a-f0-9]{64}$/iu.test(item.canonical_path_digest) || digest(item.canonical_path) !== item.canonical_path_digest.toLowerCase()) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (paths.has(item.canonical_path_digest.toLowerCase())) return { state: "INVALID", targets: [], parent_confirmations: [] };
    paths.add(item.canonical_path_digest.toLowerCase());
    if (item.alias !== undefined) {
      if (typeof item.alias !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(item.alias)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      const aliasKey = aliasCollisionKey(item.alias);
      if (aliases.has(item.alias) || aliasKeys.has(aliasKey)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      aliases.add(item.alias);
      aliasKeys.add(aliasKey);
    }
    if (!["repository", "evidence", "directory", "excluded"].includes(item.kind) || !["ACTIVE", "PENDING", "REJECTED"].includes(item.status)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.kind === "excluded" && item.status === "ACTIVE") return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.classification_basis !== undefined) {
      const allowed = item.kind === "repository" ? ["git_top_level", "source_manifest", "explicit_local_root"]
        : item.kind === "evidence" ? ["evidence_signal", "explicit_local_root"]
          : item.kind === "directory" ? ["explicit_local_root"] : ["unknown", "symlink_escape"];
      if (!allowed.includes(item.classification_basis)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (item.kind === "repository" && item.classification_basis === "explicit_local_root" && !["EXPLICIT_LOCAL_ROOT", "RETAINED_ROOT_MIGRATION", "MOVED_EXISTING_TARGET"].includes(item.reason)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (item.kind === "repository" && item.classification_basis === "explicit_local_root" && isEvidenceSignalName(item.display_name)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (item.kind === "evidence" && item.classification_basis === "evidence_signal" && !isEvidenceSignalName(item.display_name)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (item.kind === "directory" && item.classification_basis === "explicit_local_root" && item.reason !== "EXPLICIT_DIRECTORY_ROOT") return { state: "INVALID", targets: [], parent_confirmations: [] };
    }
    if (item.kind === "directory" && (item.classification_basis !== "explicit_local_root" || item.reason !== "EXPLICIT_DIRECTORY_ROOT")) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (!Number.isInteger(item.scan_depth) || item.scan_depth < 1 || item.scan_depth > 2 || !["SCANNED", "PENDING", "ERROR"].includes(item.scan_status)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.reason !== undefined && (typeof item.reason !== "string" || item.reason.length > 128 || /[\u0000-\u001f\u007f]/u.test(item.reason))) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.discovered_at !== undefined && (typeof item.discovered_at !== "string" || Number.isNaN(Date.parse(item.discovered_at)))) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.identity !== undefined) {
      if (!item.identity || typeof item.identity !== "object" || Array.isArray(item.identity)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      const identityKeys = new Set(["remote", "default_branch", "filesystem_device", "filesystem_inode", "filesystem_mount", "git_dir_digest", "git_common_dir_digest", "filesystem_volume_uuid"]);
      if (Object.keys(item.identity).some(key => !identityKeys.has(key))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      const identity = item.identity;
      if (identity.remote !== undefined && (typeof identity.remote !== "string" || identity.remote.length > 512 || identity.remote.includes("@") || /[\u0000-\u001f\u007f]/u.test(identity.remote))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.default_branch !== undefined && (typeof identity.default_branch !== "string" || identity.default_branch.length > 128 || /[\u0000-\u001f\u007f]/u.test(identity.default_branch))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.filesystem_device !== undefined && (typeof identity.filesystem_device !== "string" || !/^[1-9][0-9]*$/u.test(identity.filesystem_device))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.filesystem_inode !== undefined && (typeof identity.filesystem_inode !== "string" || !/^[1-9][0-9]*$/u.test(identity.filesystem_inode))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.filesystem_mount !== undefined && (typeof identity.filesystem_mount !== "string" || identity.filesystem_mount.length > 512 || !/^smb:\/\/[^/@\s?#]+\/[^/\s?#]+$/u.test(identity.filesystem_mount) || /[\u0000-\u001f\u007f]/u.test(identity.filesystem_mount))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      for (const key of ["git_dir_digest", "git_common_dir_digest"]) if (identity[key] !== undefined && (typeof identity[key] !== "string" || !/^[a-f0-9]{64}$/iu.test(identity[key]))) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.filesystem_volume_uuid !== undefined && (typeof identity.filesystem_volume_uuid !== "string" || !APFS_VOLUME_UUID.test(identity.filesystem_volume_uuid) || identity.filesystem_mount !== undefined || item.kind !== "directory" || item.alias !== "private" || item.canonical_path !== "/private" || item.classification_basis !== "explicit_directory_scope" || item.reason !== "EXPLICIT_DIRECTORY_SCOPE")) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if (identity.filesystem_mount !== undefined && item.kind === "repository" && (!identity.git_dir_digest || !identity.git_common_dir_digest)) return { state: "INVALID", targets: [], parent_confirmations: [] };
      if ((item.kind === "evidence" || item.kind === "directory") && (identity.remote !== undefined || identity.default_branch !== undefined || identity.git_dir_digest !== undefined || identity.git_common_dir_digest !== undefined)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    }
    if (item.kind === "directory" && (!item.identity?.filesystem_device || !item.identity?.filesystem_inode)) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.kind === "directory" && item.classification_basis === "explicit_directory_scope" && (item.alias === "private" || item.canonical_path === "/private") && !item.identity?.filesystem_volume_uuid) return { state: "INVALID", targets: [], parent_confirmations: [] };
    const expectedIdentity = item.identity?.remote ? `remote:${digest(item.identity.remote)}` : `path:${digest(item.canonical_path)}`;
    if (String(item.project_identity).toLowerCase() !== expectedIdentity) return { state: "INVALID", targets: [], parent_confirmations: [] };
    if (item.identity?.remote && typeof item.identity.remote !== "string") return { state: "INVALID", targets: [], parent_confirmations: [] };
  }
  return { state: "VALID", targets: parsed.targets, parent_confirmations: parentConfirmations };
}

export function inspectFilesystemIdentity(targetPath) {
  const real = canonical(targetPath);
  const stat = fs.statSync(real, { bigint: true });
  let remote;
  let branch;
  let gitDir;
  let gitCommonDir;
  try {
    remote = requireGit(real, ["config", "--get", "remote.origin.url"]);
    remote = sanitizeRemote(remote);
  } catch {}
  try { branch = requireGit(real, ["symbolic-ref", "--quiet", "--short", "HEAD"]); } catch {}
  try {
    const rawGitDir = requireGit(real, ["rev-parse", "--git-dir"]);
    gitDir = canonical(path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(real, rawGitDir));
  } catch {}
  try {
    const rawCommonDir = requireGit(real, ["rev-parse", "--git-common-dir"]);
    gitCommonDir = canonical(path.isAbsolute(rawCommonDir) ? rawCommonDir : path.resolve(real, rawCommonDir));
  } catch {}
  let isRepository = false;
  try {
    const top = canonical(requireGit(real, ["rev-parse", "--show-toplevel"]));
    isRepository = top === real;
  } catch {}
  return { real, stat, isRepository, gitDir, gitCommonDir, identity: { ...(remote ? { remote } : {}), ...(branch ? { default_branch: branch.replace(/^origin\//u, "") } : {}), filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() } };
}

function hasRegularFile(directory, fileName) {
  try { return fs.statSync(path.join(directory, fileName)).isFile(); } catch { return false; }
}

function hasDirectory(directory, childName) {
  try { return fs.statSync(path.join(directory, childName)).isDirectory(); } catch { return false; }
}

export function sourceManifestSignal(directory) {
  if (hasRegularFile(directory, "composer.json") && hasRegularFile(directory, "artisan")) return true;
  if (hasRegularFile(directory, "pubspec.yaml") && hasDirectory(directory, "lib")) return true;
  if (hasRegularFile(directory, "package.json") && hasDirectory(directory, "src")) return true;
  if (hasRegularFile(directory, "package.json")) {
    try { return fs.readdirSync(directory, { withFileTypes: true }).some(entry => entry.isFile() && /^nuxt\.config\.[^/]+$/u.test(entry.name)); } catch { return false; }
  }
  return false;
}

export function classifyFilesystemTarget(targetPath, inspected = inspectFilesystemIdentity(targetPath), requestedKind) {
  if (inspected.isRepository) return { kind: "repository", classification_basis: "git_top_level", reason: "GIT_TOP_LEVEL" };
  if (requestedKind === "evidence" || requestedKind === "directory") {
    return {
      kind: requestedKind,
      classification_basis: "explicit_local_root",
      reason: requestedKind === "evidence" ? "EXPLICIT_EVIDENCE_ROOT" : "EXPLICIT_DIRECTORY_ROOT",
    };
  }
  if (isEvidenceSignalName(path.basename(inspected.real))) return { kind: "evidence", classification_basis: "evidence_signal", reason: "EVIDENCE_SIGNAL" };
  if (sourceManifestSignal(inspected.real)) return { kind: "repository", classification_basis: "source_manifest", reason: "SOURCE_MANIFEST" };
  return { kind: "excluded", classification_basis: "unknown", reason: "NO_REPOSITORY_OR_EVIDENCE_SIGNAL" };
}

function requireGit(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 2000, maxBuffer: 16 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function sanitizeRemote(raw) {
  if (!raw || /[\u0000-\u001f\u007f]/u.test(raw)) return undefined;
  const value = raw.trim();
  const scp = value.match(/^[^/\s:@]+@([^:/\s]+):(.+)$/u);
  if (scp) return `${scp[1]}:${scp[2].split(/[?#]/u, 1)[0]}`.slice(0, 512);
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/u, "").slice(0, 512);
  } catch {
    return value.includes("@") ? undefined : value.slice(0, 512);
  }
}

export function identitiesMatch(left, right) {
  if (!left || !right) return false;
  const leftRemote = left.identity?.remote;
  const rightRemote = right.identity?.remote;
  if (leftRemote !== undefined || rightRemote !== undefined) {
    if (!leftRemote || !rightRemote || leftRemote !== rightRemote) return false;
  }
  const leftDevice = left.identity?.filesystem_device;
  const rightDevice = right.identity?.filesystem_device;
  const leftInode = left.identity?.filesystem_inode;
  const rightInode = right.identity?.filesystem_inode;
  const leftVolume = left.identity?.filesystem_volume_uuid;
  const rightVolume = right.identity?.filesystem_volume_uuid;
  if ((leftVolume !== undefined || rightVolume !== undefined) && (!leftVolume || !rightVolume || leftVolume !== rightVolume)) return false;
  const leftMount = left.identity?.filesystem_mount;
  const rightMount = right.identity?.filesystem_mount;
  for (const key of ["git_dir_digest", "git_common_dir_digest"]) {
    if ((left.identity?.[key] !== undefined || right.identity?.[key] !== undefined) && left.identity?.[key] !== right.identity?.[key]) return false;
  }
  if ((leftMount !== undefined || rightMount !== undefined) && (!leftMount || !rightMount || leftMount !== rightMount)) return false;
  const stableSmbBinding = Boolean(leftMount && rightMount && leftMount === rightMount);
  if (leftDevice !== undefined || rightDevice !== undefined || leftInode !== undefined || rightInode !== undefined) {
    if (!leftDevice || !rightDevice || !leftInode || !rightInode) return false;
    if ((!stableSmbBinding && leftDevice !== rightDevice) || leftInode !== rightInode) return false;
  }
  if (stableSmbBinding) {
    if (!leftInode || !rightInode || leftInode !== rightInode) return false;
    return Boolean(leftRemote || leftMount);
  }
  return Boolean(leftRemote || (leftDevice && leftInode));
}

// The list and runtime projection must use the same registered identity check.
// A bound SMB root requires a live source observation before a remount can match.
export function matchesRegisteredRootIdentity(target, inspected) {
  if (!target?.identity || !inspected?.stat.isDirectory() || target.canonical_path !== inspected.real) return false;
  if ((target.kind === "repository") !== inspected.isRepository) return false;
  const smbMount = target.identity.filesystem_mount ? currentSmbMountIdentity(inspected.real) : undefined;
  const observedIdentity = {
    ...(target.kind === "repository" ? inspected.identity : {
      filesystem_device: inspected.stat.dev.toString(),
      filesystem_inode: inspected.stat.ino.toString(),
    }),
    ...(target.identity.filesystem_volume_uuid ? currentSystemDataVolumeIdentity() : {}),
    ...(smbMount ? { filesystem_mount: smbMount.identity } : {}),
    ...(target.identity.git_dir_digest && inspected.gitDir ? { git_dir_digest: digest(inspected.gitDir) } : {}),
    ...(target.identity.git_common_dir_digest && inspected.gitCommonDir ? { git_common_dir_digest: digest(inspected.gitCommonDir) } : {}),
  };
  return identitiesMatch(target, { identity: observedIdentity });
}

export function identityConflict(left, right) {
  if (!left || !right) return false;
  if (left.canonical_path !== right.canonical_path) return false;
  const leftRemote = left.identity?.remote;
  const rightRemote = right.identity?.remote;
  if (leftRemote || rightRemote) {
    if (leftRemote !== rightRemote) return true;
  }
  const leftDevice = left.identity?.filesystem_device;
  const rightDevice = right.identity?.filesystem_device;
  const leftInode = left.identity?.filesystem_inode;
  const rightInode = right.identity?.filesystem_inode;
  const leftMount = left.identity?.filesystem_mount;
  const rightMount = right.identity?.filesystem_mount;
  for (const key of ["git_dir_digest", "git_common_dir_digest"]) {
    if ((left.identity?.[key] !== undefined || right.identity?.[key] !== undefined) && left.identity?.[key] !== right.identity?.[key]) return true;
  }
  if ((leftMount !== undefined || rightMount !== undefined) && leftMount !== rightMount) return true;
  const stableSmbBinding = Boolean(leftMount && rightMount && leftMount === rightMount);
  if (stableSmbBinding) {
    return !leftInode || !rightInode || leftInode !== rightInode;
  }
  if ((leftDevice || leftInode || rightDevice || rightInode) && (leftDevice !== rightDevice || leftInode !== rightInode)) return true;
  if ((left.identity?.filesystem_volume_uuid || right.identity?.filesystem_volume_uuid) && left.identity?.filesystem_volume_uuid !== right.identity?.filesystem_volume_uuid) return true;
  return false;
}

function isRootAuditRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value;
  const allowed = new Set([
    "schema_version", "event_id", "occurred_at", "actor", "action", "result", "alias", "previous_alias",
    "root_type", "root_path_digest", "root_identity_digest", "filesystem_device", "filesystem_inode", "filesystem_volume_uuid",
    "git_capability", "scope_item_count", "config_digest_before", "config_digest_after",
    "metadata_digest_before", "metadata_digest_after",
  ]);
  const isDigest = candidate => typeof candidate === "string" && /^[a-f0-9]{64}$/iu.test(candidate);
  if (Object.keys(item).some(key => !allowed.has(key))) return false;
  if (item.schema_version !== 1 || typeof item.event_id !== "string" || !/^[a-f0-9-]{36}$/iu.test(item.event_id) ||
      typeof item.occurred_at !== "string" || Number.isNaN(Date.parse(item.occurred_at)) ||
      item.actor !== "LOCAL_ROOT_MANAGER" || !ROOT_AUDIT_ACTIONS.has(item.action) || item.result !== "COMMIT_ATTEMPTED") return false;
  for (const key of ["alias", "previous_alias"]) {
    if (item[key] !== null && item[key] !== undefined && (typeof item[key] !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(item[key]))) return false;
  }
  if (item.root_type !== null && item.root_type !== undefined && !ROOT_AUDIT_TYPES.has(item.root_type)) return false;
  for (const key of ["root_path_digest", "root_identity_digest"]) {
    if (item[key] !== null && item[key] !== undefined && !isDigest(item[key])) return false;
  }
  for (const key of ["filesystem_device", "filesystem_inode"]) {
    if (item[key] !== null && item[key] !== undefined && (typeof item[key] !== "string" || !/^[1-9][0-9]*$/u.test(item[key]))) return false;
  }
  if (item.filesystem_volume_uuid !== null && item.filesystem_volume_uuid !== undefined && (typeof item.filesystem_volume_uuid !== "string" || !APFS_VOLUME_UUID.test(item.filesystem_volume_uuid))) return false;
  if (!ROOT_AUDIT_GIT_CAPABILITIES.has(item.git_capability)) return false;
  if (item.scope_item_count !== undefined && (!Number.isSafeInteger(item.scope_item_count) || item.scope_item_count < 0)) return false;
  for (const key of ["config_digest_before", "config_digest_after", "metadata_digest_after"]) if (!isDigest(item[key])) return false;
  if (item.metadata_digest_before !== null && item.metadata_digest_before !== undefined && !isDigest(item.metadata_digest_before)) return false;
  return true;
}

function loadRootAuditText(auditPath) {
  let stat;
  try { stat = fs.lstatSync(auditPath); } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw new Error("ROOT_AUDIT_UNAVAILABLE");
  }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > MAX_ROOT_AUDIT_BYTES) {
    throw new Error("ROOT_AUDIT_INVALID");
  }
  const text = fs.readFileSync(auditPath, "utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_ROOT_AUDIT_BYTES || !text.endsWith("\n")) throw new Error("ROOT_AUDIT_INVALID");
  const lines = text.split("\n").filter(Boolean);
  if (lines.some(line => { try { return !isRootAuditRecord(JSON.parse(line)); } catch { return true; } })) throw new Error("ROOT_AUDIT_INVALID");
  return text;
}

export function readRootAuditRecords(configPath) {
  const text = loadRootAuditText(`${path.resolve(configPath)}.audit.jsonl`);
  return text ? text.trimEnd().split("\n").map(line => JSON.parse(line)) : [];
}

function auditTransitionKey(record) {
  return JSON.stringify([
    record.config_digest_before,
    record.config_digest_after,
    record.metadata_digest_before ?? null,
    record.metadata_digest_after,
  ]);
}

/**
 * Read-only integrity diagnostics for the append-only Root Manager audit.
 * This does not grant authority or alter the existing mutation/gate policy.
 */
export function inspectRootAuditConsistency({ records, configText, metadataText }) {
  const unverifiable = (reason, firstFailure) => ({
    state: "UNVERIFIABLE",
    reason,
    ...(firstFailure ? { first_failure: firstFailure } : {}),
  });
  if (!Array.isArray(records)) return unverifiable("AUDIT_RECORDS_UNAVAILABLE");
  if (records.length === 0) return unverifiable("AUDIT_ABSENT");
  for (let index = 0; index < records.length; index += 1) {
    if (!isRootAuditRecord(records[index])) {
      return unverifiable("AUDIT_RECORD_INVALID", {
        record_index: index + 1,
        event_id: records[index]?.event_id ?? null,
        reason: "ROOT_AUDIT_RECORD_SCHEMA_INVALID",
      });
    }
  }

  // Legacy records do not carry an explicit transaction id. Events emitted
  // together share the same before/after digest tuple, so contiguous identical
  // transitions are treated as one transaction group for chain verification.
  const groups = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const key = auditTransitionKey(record);
    let group = groups.at(-1);
    if (!group || group.key !== key) {
      group = { key, first_record_index: index + 1, records: [] };
      groups.push(group);
    }
    group.records.push(record);
  }

  const inconsistent = (reason, firstFailure) => ({
    state: "INCONSISTENT",
    reason,
    transaction_group_count: groups.length,
    record_count: records.length,
    first_failure: firstFailure,
  });
  for (let index = 1; index < groups.length; index += 1) {
    const previous = groups[index - 1].records.at(-1);
    const current = groups[index].records[0];
    for (const [field, previousAfter, currentBefore] of [
      ["config_digest", previous.config_digest_after, current.config_digest_before],
      ["metadata_digest", previous.metadata_digest_after, current.metadata_digest_before ?? null],
    ]) {
      if (previousAfter !== currentBefore) {
        return inconsistent("AUDIT_TRANSACTION_CHAIN_GAP", {
          transaction_group: index + 1,
          record_index: groups[index].first_record_index,
          event_id: current.event_id,
          field,
          expected: previousAfter,
          actual: currentBefore,
        });
      }
    }
  }

  if (typeof configText !== "string") return unverifiable("CURRENT_CONFIG_UNAVAILABLE");
  if (typeof metadataText !== "string") return unverifiable("CURRENT_SIDECAR_UNAVAILABLE");
  const last = groups.at(-1).records.at(-1);
  const currentConfigDigest = digest(configText);
  if (currentConfigDigest !== last.config_digest_after) {
    return inconsistent("CURRENT_CONFIG_DIGEST_MISMATCH", {
      transaction_group: groups.length,
      event_id: last.event_id,
      field: "config_digest_current",
      expected: last.config_digest_after,
      actual: currentConfigDigest,
    });
  }
  const currentMetadataDigest = digest(metadataText);
  if (currentMetadataDigest !== last.metadata_digest_after) {
    return inconsistent("CURRENT_SIDECAR_DIGEST_MISMATCH", {
      transaction_group: groups.length,
      event_id: last.event_id,
      field: "metadata_digest_current",
      expected: last.metadata_digest_after,
      actual: currentMetadataDigest,
    });
  }
  return {
    state: "VALID",
    reason: "AUDIT_CHAIN_AND_CURRENT_FILES_MATCH",
    record_count: records.length,
    transaction_group_count: groups.length,
    grouping: "CONTIGUOUS_IDENTICAL_DIGEST_TRANSITIONS",
    history_anchor: "FIRST_RECORDED_TRANSACTION_BEFORE_DIGESTS_NOT_EXTERNALLY_VERIFIED",
  };
}

/**
 * The legacy `state` remains a parse/read status for compatibility. Callers
 * that need chain truth must inspect `consistency.state`; no gate is widened
 * or newly rejected by this diagnostic result.
 */
export function readRootAuditSummary(configPath, { metadataPath } = {}) {
  const resolvedConfigPath = path.resolve(configPath);
  const resolvedMetadataPath = path.resolve(metadataPath || path.join(path.dirname(resolvedConfigPath), "mcp-project-targets.json"));
  try {
    const records = readRootAuditRecords(resolvedConfigPath);
    if (records.length === 0) {
      return { state: "ABSENT", count: 0, consistency: { state: "UNVERIFIABLE", reason: "AUDIT_ABSENT" } };
    }
    const last = records.at(-1);
    let configText;
    let metadataText;
    try { configText = fs.readFileSync(resolvedConfigPath, "utf8"); } catch {}
    try { metadataText = fs.readFileSync(resolvedMetadataPath, "utf8"); } catch {}
    return {
      state: "VALID",
      count: records.length,
      last_action: last.action,
      last_occurred_at: last.occurred_at,
      consistency: inspectRootAuditConsistency({ records, configText, metadataText }),
    };
  } catch (error) {
    return {
      state: "INVALID",
      count: 0,
      error: error instanceof Error ? error.message : "ROOT_AUDIT_INVALID",
      consistency: { state: "UNVERIFIABLE", reason: "AUDIT_READ_OR_PARSE_FAILED" },
    };
  }
}

function createRootAuditRecords(events, configDigestBefore, configDigestAfter, metadataDigestBefore, metadataDigestAfter) {
  return events.map(event => {
    const record = {
      schema_version: 1,
      event_id: crypto.randomUUID(),
      occurred_at: new Date().toISOString(),
      actor: "LOCAL_ROOT_MANAGER",
      action: event.action,
      result: "COMMIT_ATTEMPTED",
      alias: event.alias ?? null,
      previous_alias: event.previous_alias ?? null,
      root_type: event.root_type ?? null,
      root_path_digest: event.root_path_digest ?? null,
      root_identity_digest: event.root_identity_digest ?? null,
      filesystem_device: event.filesystem_device ?? null,
      filesystem_inode: event.filesystem_inode ?? null,
      ...(event.filesystem_volume_uuid ? { filesystem_volume_uuid: event.filesystem_volume_uuid } : {}),
      git_capability: event.git_capability ?? "UNKNOWN",
      ...(event.scope_item_count !== undefined ? { scope_item_count: event.scope_item_count } : {}),
      config_digest_before: configDigestBefore,
      config_digest_after: configDigestAfter,
      metadata_digest_before: metadataDigestBefore ?? null,
      metadata_digest_after: metadataDigestAfter,
    };
    if (!isRootAuditRecord(record)) throw new Error("ROOT_AUDIT_EVENT_INVALID");
    return record;
  });
}

export function appendRootAuditEvents(configPath, metadataPath, events) {
  if (!Array.isArray(events) || events.length === 0) return;
  const resolvedConfig = path.resolve(configPath);
  const resolvedMetadata = path.resolve(metadataPath);
  if (!fs.existsSync(resolvedConfig) || !fs.existsSync(resolvedMetadata)) throw new Error("ROOT_AUDIT_SOURCE_FILES_UNAVAILABLE");
  const configText = fs.existsSync(resolvedConfig) ? fs.readFileSync(resolvedConfig, "utf8") : "";
  const metadataTextValue = fs.existsSync(resolvedMetadata) ? fs.readFileSync(resolvedMetadata, "utf8") : undefined;
  atomicWritePair({
    configPath: resolvedConfig,
    metadataPath: resolvedMetadata,
    configText,
    metadataText: metadataTextValue ?? "",
    expectedConfigSha: digest(configText),
    expectedMetadataSha: metadataTextValue === undefined ? "__ABSENT__" : digest(metadataTextValue),
    auditEvents: events,
  });
}

export function atomicWritePair({ configPath, metadataPath, configText, metadataText, expectedConfigSha, expectedMetadataSha, auditEvents = [] }) {
  const lockPath = `${configPath}.materialize.lock`;
  const auditPath = `${configPath}.audit.jsonl`;
  let lockFd;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
    lockFd = fs.openSync(lockPath, "wx", 0o600);
    const currentConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath) : Buffer.from("");
    const currentMetadata = fs.existsSync(metadataPath) ? fs.readFileSync(metadataPath) : undefined;
    const currentConfigSha = digest(currentConfig.toString("utf8"));
    const currentMetadataSha = currentMetadata === undefined ? undefined : digest(currentMetadata.toString("utf8"));
    if (expectedConfigSha !== undefined && currentConfigSha !== expectedConfigSha) throw new Error("CONFIG_EXPECTED_OLD_MISMATCH");
    if (expectedMetadataSha === "__ABSENT__" && currentMetadataSha !== undefined) throw new Error("METADATA_EXPECTED_OLD_MISMATCH");
    if (expectedMetadataSha !== undefined && expectedMetadataSha !== "__ABSENT__" && currentMetadataSha !== expectedMetadataSha) throw new Error("METADATA_EXPECTED_OLD_MISMATCH");
    const auditText = auditEvents.length > 0 ? loadRootAuditText(auditPath) : undefined;
    const auditRecords = auditEvents.length > 0
      ? createRootAuditRecords(auditEvents, currentConfigSha, digest(String(configText)), currentMetadataSha, digest(String(metadataText)))
      : [];
    const nextAuditText = auditText === undefined
      ? undefined
      : `${auditText}${auditRecords.map(record => JSON.stringify(record)).join("\n")}\n`;
    if (nextAuditText !== undefined && Buffer.byteLength(nextAuditText, "utf8") > MAX_ROOT_AUDIT_BYTES) throw new Error("ROOT_AUDIT_LIMIT");
    const nextConfig = Buffer.from(String(configText), "utf8");
    const nextMetadata = Buffer.from(String(metadataText), "utf8");
    const writeConfig = !currentConfig.equals(nextConfig);
    const writeMetadata = currentMetadata === undefined || !currentMetadata.equals(nextMetadata);
    const transactionId = `${process.pid}.${crypto.randomUUID()}`;
    const configTemp = `${configPath}.${transactionId}.tmp`;
    const metadataTemp = `${metadataPath}.${transactionId}.tmp`;
    const configBackup = `${configPath}.${transactionId}.before`;
    const metadataBackup = `${metadataPath}.${transactionId}.before`;
    const auditTemp = `${auditPath}.${transactionId}.tmp`;
    const configBackupExists = writeConfig && fs.existsSync(configPath);
    const metadataBackupExists = writeMetadata && fs.existsSync(metadataPath);
    const auditBackupExists = nextAuditText !== undefined && fs.existsSync(auditPath);
    if (configBackupExists) fs.copyFileSync(configPath, configBackup);
    if (metadataBackupExists) fs.copyFileSync(metadataPath, metadataBackup);
    const auditBackup = `${auditPath}.${transactionId}.before`;
    if (auditBackupExists) fs.copyFileSync(auditPath, auditBackup);
    try {
      if (writeConfig) fs.writeFileSync(configTemp, nextConfig, { mode: 0o600, flag: "wx" });
      if (writeMetadata) fs.writeFileSync(metadataTemp, nextMetadata, { mode: 0o600, flag: "wx" });
      if (nextAuditText !== undefined) fs.writeFileSync(auditTemp, nextAuditText, { mode: 0o600, flag: "wx" });
      // The append-only event records the transaction attempt. Publish the
      // advisory sidecar before any changed config; failures restore all files.
      if (nextAuditText !== undefined) fs.renameSync(auditTemp, auditPath);
      if (writeMetadata) fs.renameSync(metadataTemp, metadataPath);
      // Publish advisory metadata first. If the process dies before the
      // config rename, an orphan ACTIVE sidecar cannot grant filesystem
      // authority; a config-first crash could expose an unclassified root.
      if (writeConfig) fs.renameSync(configTemp, configPath);
    } catch (error) {
      if (configBackupExists && fs.existsSync(configBackup)) fs.renameSync(configBackup, configPath); else if (writeConfig && fs.existsSync(configPath)) fs.unlinkSync(configPath);
      if (metadataBackupExists && fs.existsSync(metadataBackup)) fs.renameSync(metadataBackup, metadataPath); else if (writeMetadata && fs.existsSync(metadataPath)) fs.unlinkSync(metadataPath);
      if (nextAuditText !== undefined) {
        if (auditBackupExists && fs.existsSync(auditBackup)) fs.renameSync(auditBackup, auditPath); else if (fs.existsSync(auditPath)) fs.unlinkSync(auditPath);
      }
      if (fs.existsSync(configTemp)) fs.unlinkSync(configTemp);
      if (fs.existsSync(metadataTemp)) fs.unlinkSync(metadataTemp);
      if (fs.existsSync(auditTemp)) fs.unlinkSync(auditTemp);
      throw error;
    } finally {
      if (fs.existsSync(configBackup)) fs.unlinkSync(configBackup);
      if (fs.existsSync(metadataBackup)) fs.unlinkSync(metadataBackup);
      if (fs.existsSync(auditBackup)) fs.unlinkSync(auditBackup);
      if (fs.existsSync(configTemp)) fs.unlinkSync(configTemp);
      if (fs.existsSync(metadataTemp)) fs.unlinkSync(metadataTemp);
      if (fs.existsSync(auditTemp)) fs.unlinkSync(auditTemp);
    }
  } finally {
    if (lockFd !== undefined) fs.closeSync(lockFd);
    if (lockFd !== undefined) {
      try { fs.unlinkSync(lockPath); } catch {}
    }
  }
}

export function metadataText(targets, parentConfirmations = []) {
  return `${JSON.stringify({ schemaVersion: 1, targets, ...(parentConfirmations.length > 0 ? { parent_confirmations: parentConfirmations } : {}) }, null, 2)}\n`;
}
