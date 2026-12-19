import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import type { RootConfig } from "./config.js";
import { isDangerousRootCandidate, normalizeRootAlias } from "./config.js";

const execFileAsync = promisify(execFile);

export const PROJECT_TARGETS_SCHEMA_VERSION = 1 as const;
export const DEFAULT_DISCOVERY_DEPTH = 1;
export const MAX_DISCOVERY_DEPTH = 2;
export const MAX_DISCOVERY_CHILDREN = 1000;
export const MAX_DISCOVERY_TARGETS = 5000;
export const MAX_PROJECT_TARGETS_BYTES = 2 * 1024 * 1024;
export const DEFAULT_PROJECT_TARGETS_FILE = "mcp-project-targets.json";
const APFS_VOLUME_UUID = /^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/iu;
const SMB_FILESYSTEM_MOUNT = /^smb:\/\/[^/@\s?#]+\/[^/\s?#]+$/u;
const SHA256_HEX = /^[a-f0-9]{64}$/iu;

export type ProjectTargetKind = "repository" | "evidence" | "directory" | "excluded";
export type ProjectTargetStatus = "ACTIVE" | "PENDING" | "REJECTED";
export type ProjectClassificationBasis =
  | "git_top_level"
  | "evidence_signal"
  | "explicit_local_root"
  | "explicit_directory_scope"
  | "source_manifest"
  | "symlink_escape"
  | "unknown";
export type ProjectTargetsState = "ABSENT" | "VALID" | "INVALID";

export interface ProjectIdentity {
  remote?: string;
  default_branch?: string;
  filesystem_device?: string;
  filesystem_inode?: string;
  filesystem_mount?: string;
  git_dir_digest?: string;
  git_common_dir_digest?: string;
  filesystem_volume_uuid?: string;
}

export interface ProjectTargetRecord {
  project_identity: string;
  display_name: string;
  selected_parent: string;
  alias?: string;
  kind: ProjectTargetKind;
  status: ProjectTargetStatus;
  canonical_path: string;
  canonical_path_digest: string;
  scan_depth: number;
  scan_status: "SCANNED" | "PENDING" | "ERROR";
  classification_basis?: ProjectClassificationBasis;
  identity?: ProjectIdentity;
  reason?: string;
  discovered_at: string;
}

export interface ProjectParentConfirmation {
  selected_parent: string;
  generation: number;
  confirmed_at: string;
}

export interface ProjectTargetsFileV1 {
  schemaVersion: 1;
  targets: ProjectTargetRecord[];
  parent_confirmations?: ProjectParentConfirmation[];
}

export interface DiscoveryOptions {
  depth?: number;
  maxChildren?: number;
  includeParent?: boolean;
  existingRoots?: readonly string[];
  existingRootKinds?: ReadonlyMap<string, ProjectTargetKind>;
}

export interface ProjectTargetsLoadResult {
  state: ProjectTargetsState;
  targets?: ProjectTargetsFileV1;
}

export interface ProjectTargetsLoadOptions {
  /** Explicit roots are the only roots that can become active local targets. */
  expectedRootPaths?: readonly string[];
}

export interface ProjectDiscoveryResult {
  parent: string;
  depth: number;
  targets: ProjectTargetRecord[];
  warnings: string[];
  /** Preview-only child hints; never materialized into the sidecar or roots. */
  module_hints?: ProjectModuleHint[];
}

export interface ProjectModuleHint {
  repository_path: string;
  repository_display_name: string;
  relative_path: string;
  display_name: string;
  reason: "source_manifest" | "source_directory";
}

type TransientProjectTarget = ProjectTargetRecord & { readonly __gitCommonDir?: string };

const EVIDENCE_NAMES = new Set([
  "evidence",
  "test-report",
  "test-reports",
  "test_report",
  "test_reports",
  "測試報告",
  "證據",
  "evidence-bundle",
  "evidence_bundle",
]);

function isEvidenceSignalName(value: string): boolean {
  const normalized = value.normalize("NFC").toLowerCase();
  return EVIDENCE_NAMES.has(normalized) || normalized.includes("test-report") || normalized.includes("test_report");
}

function digest(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function canonicalPathDigest(value: string): string {
  return digest(value);
}

const ALIAS_CONFUSABLES: Readonly<Record<string, string>> = {
  а: "a", е: "e", і: "i", ο: "o", о: "o", р: "p", с: "c", х: "x", у: "y",
  Α: "a", Β: "b", Ε: "e", Ι: "i", Κ: "k", Μ: "m", Ν: "n", Ο: "o", Ρ: "p", Τ: "t", Χ: "x",
};

export function aliasCollisionKey(value: string): string {
  return [...String(value).normalize("NFKC").toLocaleLowerCase("en-US")]
    .map(char => ALIAS_CONFUSABLES[char] ?? char)
    .join("")
    .replace(/[_-]+/g, "");
}

export function aliasesConfusable(left: string, right: string): boolean {
  const leftKey = aliasCollisionKey(left);
  return leftKey.length > 0 && leftKey === aliasCollisionKey(right);
}

function boundedEditDistance(left: string, right: string, maxDistance = 1): number {
  if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    let minimum = current[0];
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      const value = Math.min(current[column - 1] + 1, previous[column] + 1, previous[column - 1] + cost);
      current[column] = value;
      minimum = Math.min(minimum, value);
    }
    if (minimum > maxDistance) return maxDistance + 1;
    previous = current;
  }
  return previous[right.length];
}

export function aliasesNear(left: string, right: string, maxDistance = 1): boolean {
  const leftKey = aliasCollisionKey(left);
  const rightKey = aliasCollisionKey(right);
  if (!leftKey || !rightKey || leftKey === rightKey) return false;
  const distance = boundedEditDistance(leftKey, rightKey, maxDistance);
  const maxLength = Math.max(leftKey.length, rightKey.length);
  return distance <= maxDistance || (maxLength >= 8 && distance / maxLength <= 0.1);
}

function shortDigest(value: string): string {
  return digest(value).slice(0, 8);
}

function safeDisplayName(value: string): string {
  return value.normalize("NFC").trim().slice(0, 160) || "Unnamed project";
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export type GitProbeStatus = "VALUE" | "EMPTY" | "NONZERO_EXIT" | "TIMED_OUT" | "SPAWN_FAILED" | "FAILED";
export interface GitProbeResult {
  status: GitProbeStatus;
  value?: string;
  elapsedMs: number;
}
export type GitValueProbe = (cwd: string, args: string[]) => Promise<GitProbeResult>;
export type GitIdentityProbeState = "VERIFIED" | "NOT_REPOSITORY" | "PARTIAL" | "UNPROVEN" | "NOT_PROBED";
export interface GitIdentityResult {
  isRepository: boolean;
  probeState: GitIdentityProbeState;
  reason?: string;
  identity?: ProjectIdentity;
  gitCommonDir?: string;
  probeDurationMs: number;
}

export function classifyGitProbeFailure(error: unknown): GitProbeStatus {
  const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null };
  if (failure.code === "ETIMEDOUT" || (failure.killed === true && failure.signal !== null && failure.signal !== undefined)) return "TIMED_OUT";
  if (failure.code === "ENOENT" || typeof failure.errno === "number") return "SPAWN_FAILED";
  if (typeof failure.code === "number") return "NONZERO_EXIT";
  return "FAILED";
}

async function gitValue(cwd: string, args: string[]): Promise<GitProbeResult> {
  const startedAt = performance.now();
  try {
    const result = await execFileAsync("git", ["-C", cwd, ...args], { timeout: 2_000, maxBuffer: 16 * 1024 });
    const value = String(result.stdout).trim();
    return {
      status: value ? "VALUE" : "EMPTY",
      ...(value ? { value } : {}),
      elapsedMs: performance.now() - startedAt,
    };
  } catch (error) {
    return { status: classifyGitProbeFailure(error), elapsedMs: performance.now() - startedAt };
  }
}

export function sanitizeRemoteIdentity(raw: string | undefined): string | undefined {
  if (!raw || /[\u0000-\u001f\u007f]/u.test(raw)) return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  // SCP-style Git remotes commonly contain a user before `@`; that user is
  // transport metadata, not a repository identity and may be a credential.
  const scp = value.match(/^[^/\s:@]+@([^:/\s]+):(.+)$/);
  if (scp) return `${scp[1]}:${scp[2].split(/[?#]/, 1)[0]}`.slice(0, 512);
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "").slice(0, 512);
  } catch {
    // Non-URL remotes (for example a local path) are safe only when they do
    // not contain an at-sign, which is the usual credential marker.
    if (value.includes("@")) return undefined;
    return value.slice(0, 512);
  }
}

export async function inspectGitIdentity(
  candidate: string,
  probe: GitValueProbe = gitValue,
): Promise<GitIdentityResult> {
  const startedAt = performance.now();
  const topLevel = await probe(candidate, ["rev-parse", "--show-toplevel"]);
  if (topLevel.status !== "VALUE") {
    const expectedAbsence = topLevel.status === "NONZERO_EXIT";
    const reason = topLevel.status === "TIMED_OUT"
      ? "GIT_PROBE_TIMEOUT"
      : topLevel.status === "SPAWN_FAILED"
        ? "GIT_PROBE_START_FAILED"
        : topLevel.status === "FAILED" || topLevel.status === "EMPTY"
          ? "GIT_PROBE_FAILED"
          : undefined;
    return {
      isRepository: false,
      probeState: expectedAbsence ? "NOT_REPOSITORY" : "UNPROVEN",
      ...(reason ? { reason } : {}),
      probeDurationMs: performance.now() - startedAt,
    };
  }
  let topReal: string;
  try {
    topReal = await fs.realpath(topLevel.value!);
  } catch {
    return { isRepository: false, probeState: "UNPROVEN", reason: "GIT_TOP_LEVEL_UNAVAILABLE", probeDurationMs: performance.now() - startedAt };
  }
  let candidateReal: string;
  try {
    candidateReal = await fs.realpath(candidate);
  } catch {
    return { isRepository: false, probeState: "UNPROVEN", reason: "GIT_CANDIDATE_UNAVAILABLE", probeDurationMs: performance.now() - startedAt };
  }
  if (topReal !== candidateReal) {
    return { isRepository: false, probeState: "NOT_REPOSITORY", probeDurationMs: performance.now() - startedAt };
  }
  // These probes are independent once Git has confirmed the top-level. Run
  // them concurrently so a slow SMB metadata read does not add several
  // sequential two-second waits. A missing origin/HEAD is ordinary absence;
  // the current branch is deliberately not substituted as repository identity.
  const [remoteProbe, defaultBranchProbe, rawCommonDirProbe] = await Promise.all([
    probe(candidate, ["config", "--get", "remote.origin.url"]),
    probe(candidate, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
    probe(candidate, ["rev-parse", "--git-common-dir"]),
  ]);
  const failedOptionalProbe = [remoteProbe, defaultBranchProbe, rawCommonDirProbe]
    .find(result => result.status === "TIMED_OUT" || result.status === "SPAWN_FAILED" || result.status === "FAILED" || result.status === "EMPTY");
  const reason = failedOptionalProbe?.status === "TIMED_OUT"
    ? "GIT_PROBE_TIMEOUT"
    : failedOptionalProbe?.status === "SPAWN_FAILED"
      ? "GIT_PROBE_START_FAILED"
      : failedOptionalProbe
        ? "GIT_PROBE_FAILED"
        : undefined;
  const remote = sanitizeRemoteIdentity(remoteProbe.status === "VALUE" ? remoteProbe.value : undefined);
  const defaultBranch = defaultBranchProbe.status === "VALUE" ? defaultBranchProbe.value : undefined;
  let stat: Awaited<ReturnType<typeof fs.stat>> | undefined;
  try { stat = await fs.stat(candidate); } catch { /* identity remains path based */ }
  let gitCommonDir: string | undefined;
  if (rawCommonDirProbe.status === "VALUE" && rawCommonDirProbe.value) {
    try { gitCommonDir = await fs.realpath(path.isAbsolute(rawCommonDirProbe.value) ? rawCommonDirProbe.value : path.resolve(candidate, rawCommonDirProbe.value)); } catch { /* transient signal is optional */ }
  }
  return {
    isRepository: true,
    probeState: reason ? "PARTIAL" : "VERIFIED",
    ...(reason ? { reason } : {}),
    identity: {
      ...(remote ? { remote: remote.slice(0, 512) } : {}),
      ...(defaultBranch ? { default_branch: defaultBranch.replace(/^origin\//, "").slice(0, 128) } : {}),
      ...(stat ? { filesystem_device: String(stat.dev), filesystem_inode: String(stat.ino) } : {}),
    },
    ...(gitCommonDir ? { gitCommonDir } : {}),
    probeDurationMs: performance.now() - startedAt,
  };
}

function evidenceSignal(name: string): boolean {
  const normalized = name.normalize("NFC").toLowerCase();
  if (EVIDENCE_NAMES.has(normalized)) return true;
  return normalized.includes("test-report") || normalized.includes("test_report") || normalized === "evidence";
}

export function classifyProjectName(name: string, isRepository: boolean): ProjectTargetKind {
  // Repo truth always wins over a suggestive folder name.
  if (isRepository) return "repository";
  if (evidenceSignal(name)) return "evidence";
  return "excluded";
}

export function allocateStableAlias(
  displayName: string,
  canonicalPath: string,
  usedAliases: Iterable<string> = [],
  remote?: string,
): string {
  const used = new Set([...usedAliases].map(alias => aliasCollisionKey(alias)));
  const source = remote ? path.basename(remote.replace(/[\\/]+$/, ""), ".git") : displayName;
  const aliasSource = source.replace(/\.git$/i, "");
  let base = aliasSource.normalize("NFKC").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  const sourceIsAsciiAlias = /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(aliasSource);
  if (!base || !sourceIsAsciiAlias) base = `${base || "project"}_${shortDigest(canonicalPath)}`;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(base)) base = `${base.slice(0, 54)}_${shortDigest(canonicalPath)}`;
  let alias = base;
  while (used.has(aliasCollisionKey(alias))) {
    alias = `${base.slice(0, 54)}_${shortDigest(canonicalPath)}`;
    if (used.has(aliasCollisionKey(alias))) {
      // This can only occur when a caller has supplied the same path twice;
      // keep the result deterministic and valid rather than order-dependent.
      alias = `project_${shortDigest(`${canonicalPath}:collision`)}`;
    }
    break;
  }
  return normalizeRootAlias(alias);
}

async function hasRegularFile(directory: string, fileName: string): Promise<boolean> {
  try {
    return (await fs.stat(path.join(directory, fileName))).isFile();
  } catch {
    return false;
  }
}

async function hasDirectory(directory: string, childName: string): Promise<boolean> {
  try {
    return (await fs.stat(path.join(directory, childName))).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Conservative source-tree recognition for exported/non-Git project folders.
 * Marker names only are inspected; manifest contents are deliberately never
 * read, so credentials in backup metadata cannot enter discovery output.
 */
export async function sourceManifestSignal(directory: string): Promise<boolean> {
  if (await hasRegularFile(directory, "composer.json") && await hasRegularFile(directory, "artisan")) {
    return true;
  }
  if (await hasRegularFile(directory, "pubspec.yaml") && await hasDirectory(directory, "lib")) {
    return true;
  }
  if (await hasRegularFile(directory, "package.json") && await hasDirectory(directory, "src")) {
    return true;
  }
  if (await hasRegularFile(directory, "package.json")) {
    try {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      if (entries.some(entry => entry.isFile() && /^nuxt\.config\.[^/]+$/u.test(entry.name))) return true;
    } catch {
      return false;
    }
  }
  return false;
}

const MODULE_DIRECTORY_NAMES = new Set([
  "api", "app", "android", "backend", "client", "frontend", "integrations", "ios", "mobile", "scraper", "server", "src", "web",
]);

async function previewModuleHints(targets: readonly ProjectTargetRecord[]): Promise<ProjectModuleHint[]> {
  const hints: ProjectModuleHint[] = [];
  for (const repository of targets) {
    if (repository.kind !== "repository") continue;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(repository.canonical_path, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries.slice(0, 128)) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
      const child = path.join(repository.canonical_path, entry.name);
      const manifest = await sourceManifestSignal(child);
      const namedSourceDirectory = MODULE_DIRECTORY_NAMES.has(entry.name.normalize("NFKC").toLowerCase());
      if (!manifest && !namedSourceDirectory) continue;
      hints.push({
        repository_path: repository.canonical_path,
        repository_display_name: repository.display_name,
        relative_path: entry.name,
        display_name: safeDisplayName(entry.name),
        reason: manifest ? "source_manifest" : "source_directory",
      });
    }
  }
  return hints;
}

async function inspectCandidate(
  parent: string,
  candidate: string,
  depth: number,
  existingRoots: ReadonlySet<string>,
  existingRootKinds: ReadonlyMap<string, ProjectTargetKind>,
): Promise<ProjectTargetRecord> {
  const name = path.basename(candidate);
  let canonicalPath = candidate;
  let scanStatus: ProjectTargetRecord["scan_status"] = "SCANNED";
  let reason: string | undefined;
  try {
    canonicalPath = await fs.realpath(candidate);
    if (!isInside(parent, canonicalPath)) {
      return {
        project_identity: `path:${digest(candidate)}`,
        display_name: safeDisplayName(name), selected_parent: parent, kind: "excluded", status: "REJECTED",
        canonical_path: candidate, canonical_path_digest: digest(candidate), scan_depth: depth, scan_status: "ERROR",
        classification_basis: "symlink_escape", reason: "SYMLINK_ESCAPE", discovered_at: new Date().toISOString(),
      };
    }
  } catch {
    scanStatus = "ERROR";
    reason = "UNREADABLE";
  }
  if (isDangerousRootCandidate(canonicalPath)) {
    return { project_identity: `path:${digest(canonicalPath)}`, display_name: safeDisplayName(name), selected_parent: parent, kind: "excluded", status: "REJECTED", canonical_path: canonicalPath, canonical_path_digest: digest(canonicalPath), scan_depth: depth, scan_status: "ERROR", reason: "DANGEROUS_PATH", discovered_at: new Date().toISOString() };
  }
  const git: GitIdentityResult = scanStatus === "SCANNED"
    ? await inspectGitIdentity(canonicalPath)
    : { isRepository: false, probeState: "NOT_PROBED", probeDurationMs: 0 };
  if (git.probeState === "UNPROVEN") {
    scanStatus = "ERROR";
    reason = git.reason ?? "GIT_PROBE_FAILED";
  } else if (git.reason) {
    reason = git.reason;
  }
  let kind: ProjectTargetKind;
  let classificationBasis: ProjectClassificationBasis;
  const existingKind = existingRootKinds.get(canonicalPath);
  let explicitRoot = false;
  if (git.isRepository) {
    kind = "repository";
    classificationBasis = "git_top_level";
  } else if (git.probeState === "UNPROVEN") {
    // A timed-out Git probe is not evidence that this is a non-Git folder.
    // Keep the target rejected and surface the exact probe state for retry.
    kind = "excluded";
    classificationBasis = "unknown";
  } else if (existingRoots.has(canonicalPath) && existingKind === "directory") {
    kind = "directory";
    classificationBasis = "explicit_local_root";
    reason = "EXPLICIT_DIRECTORY_ROOT";
    explicitRoot = true;
  } else if (existingRoots.has(canonicalPath) && existingKind === "evidence") {
    kind = "evidence";
    classificationBasis = "explicit_local_root";
    reason = "EXPLICIT_EVIDENCE_ROOT";
    explicitRoot = true;
  } else if (existingRoots.has(canonicalPath) && existingKind === "repository") {
    kind = "excluded";
    classificationBasis = "unknown";
    reason = "ROOT_TYPE_CHANGED";
  } else if (evidenceSignal(name)) {
    kind = "evidence";
    classificationBasis = "evidence_signal";
  } else if (existingRoots.has(canonicalPath)) {
    kind = "repository";
    classificationBasis = "explicit_local_root";
  } else if (scanStatus === "SCANNED" && await sourceManifestSignal(canonicalPath)) {
    kind = "repository";
    classificationBasis = "source_manifest";
  } else {
    kind = "excluded";
    classificationBasis = "unknown";
  }
  let identity = git.identity;
  if (explicitRoot && !identity) {
    try {
      const stat = await fs.stat(canonicalPath, { bigint: true });
      identity = { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() };
    } catch {
      kind = "excluded";
      classificationBasis = "unknown";
      reason = "ROOT_IDENTITY_UNAVAILABLE";
      explicitRoot = false;
    }
  }
  const projectIdentity = identity?.remote ? `remote:${digest(identity.remote)}` : `path:${digest(canonicalPath)}`;
  const target: TransientProjectTarget = {
    project_identity: projectIdentity,
    display_name: safeDisplayName(name),
    selected_parent: parent,
    kind,
    status: kind === "repository" ? "PENDING" : explicitRoot && kind !== "excluded" ? "ACTIVE" : "REJECTED",
    canonical_path: canonicalPath,
    canonical_path_digest: digest(canonicalPath),
    scan_depth: depth,
    scan_status: scanStatus,
    classification_basis: classificationBasis,
    ...(identity ? { identity } : {}),
    ...(reason ? { reason } : kind === "excluded" ? { reason: "NO_REPOSITORY_OR_EVIDENCE_SIGNAL" } : classificationBasis === "source_manifest" ? { reason: "SOURCE_MANIFEST" } : classificationBasis === "explicit_local_root" ? { reason: kind === "evidence" ? "EXPLICIT_EVIDENCE_ROOT" : kind === "directory" ? "EXPLICIT_DIRECTORY_ROOT" : "EXPLICIT_LOCAL_ROOT" } : {}),
    discovered_at: new Date().toISOString(),
  };
  if (git.gitCommonDir) Object.defineProperty(target, "__gitCommonDir", { value: git.gitCommonDir, enumerable: false });
  return target;
}

export async function discoverProjectTargets(parentPath: string, options: DiscoveryOptions = {}): Promise<ProjectDiscoveryResult> {
  const requestedDepth = options.depth ?? DEFAULT_DISCOVERY_DEPTH;
  const depth = Math.max(1, Math.min(MAX_DISCOVERY_DEPTH, Math.floor(requestedDepth)));
  const warnings: string[] = [];
  const requestedParent = path.resolve(parentPath);
  if (isDangerousRootCandidate(requestedParent)) throw new Error("DISCOVERY_PARENT_DANGEROUS");
  const parent = await fs.realpath(requestedParent);
  if (isDangerousRootCandidate(parent)) throw new Error("DISCOVERY_PARENT_DANGEROUS");
  const parentStat = await fs.stat(parent);
  if (!parentStat.isDirectory()) throw new Error("DISCOVERY_PARENT_NOT_DIRECTORY");
  const maxChildren = Math.max(1, Math.min(MAX_DISCOVERY_CHILDREN, options.maxChildren ?? MAX_DISCOVERY_CHILDREN));
  const existingRoots = new Set<string>();
  const existingRootKinds = new Map<string, ProjectTargetKind>();
  for (const root of options.existingRoots ?? []) {
    try {
      const canonicalRoot = await fs.realpath(path.resolve(root));
      if (!isDangerousRootCandidate(canonicalRoot)) {
        existingRoots.add(canonicalRoot);
        const explicitKind = options.existingRootKinds?.get(path.resolve(root));
        if (explicitKind) existingRootKinds.set(canonicalRoot, explicitKind);
      }
    } catch {
      // A stale explicit root cannot classify a missing child.
    }
  }
  const targets: ProjectTargetRecord[] = [];
  const queue: Array<{ directory: string; level: number }> = [{ directory: parent, level: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: import("node:fs").Dirent[];
    try { entries = await fs.readdir(current.directory, { withFileTypes: true }); } catch { warnings.push(`UNREADABLE:${current.directory}`); continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries.slice(0, maxChildren)) {
      if (targets.length >= MAX_DISCOVERY_TARGETS) {
        warnings.push("TARGETS_TRUNCATED");
        break;
      }
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidate = path.join(current.directory, entry.name);
      const target = await inspectCandidate(parent, candidate, current.level + 1, existingRoots, existingRootKinds);
      if (target.scan_status === "ERROR" && target.reason === "SYMLINK_ESCAPE") warnings.push(`SYMLINK_ESCAPE:${candidate}`);
      targets.push(target);
      if (current.level + 1 < depth && target.scan_status === "SCANNED" && target.kind !== "repository" && target.kind !== "evidence" && target.kind !== "directory") {
        queue.push({ directory: target.canonical_path, level: current.level + 1 });
      }
    }
    if (entries.length > maxChildren) warnings.push(`CHILDREN_TRUNCATED:${current.directory}`);
  }
  const seen = new Set<string>();
  const deduplicatedTargets = targets.filter(target => { const key = target.canonical_path_digest; if (seen.has(key)) return false; seen.add(key); return true; });
  const identityRepresentatives: TransientProjectTarget[] = [];
  for (const target of deduplicatedTargets as TransientProjectTarget[]) {
    if (target.kind !== "repository") continue;
    const duplicate = identityRepresentatives.map(previous => {
      const leftDevice = target.identity?.filesystem_device;
      const rightDevice = previous.identity?.filesystem_device;
      const leftInode = target.identity?.filesystem_inode;
      const rightInode = previous.identity?.filesystem_inode;
      if (leftDevice && rightDevice && leftInode && rightInode && leftDevice === rightDevice && leftInode === rightInode) return "SAME_FILESYSTEM_IDENTITY";
      if (target.__gitCommonDir && previous.__gitCommonDir && target.__gitCommonDir === previous.__gitCommonDir) return "SAME_REPO_WORKTREE";
      if (target.identity?.remote && previous.identity?.remote && target.identity.remote === previous.identity.remote) return "SAME_LOGICAL_REPO";
      return undefined;
    }).find(Boolean);
    if (duplicate) {
      target.status = "PENDING";
      target.reason = duplicate;
      warnings.push(`${duplicate}:${target.display_name}`);
    } else {
      identityRepresentatives.push(target);
    }
  }
  return { parent, depth, targets: deduplicatedTargets, warnings, module_hints: await previewModuleHints(deduplicatedTargets) };
}

function isTargetRecord(value: unknown): value is ProjectTargetRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const allowed = new Set(["project_identity", "display_name", "selected_parent", "alias", "kind", "status", "canonical_path", "canonical_path_digest", "scan_depth", "scan_status", "classification_basis", "identity", "reason", "discovered_at"]);
  if (Object.keys(item).some(key => !allowed.has(key))) return false;
  if (typeof item.project_identity !== "string" || !/^(path|remote):[a-f0-9]{64}$/iu.test(item.project_identity) || typeof item.display_name !== "string" || item.display_name.length > 160 || /[\u0000-\u001f\u007f]/u.test(item.display_name) || typeof item.selected_parent !== "string" || !path.isAbsolute(item.selected_parent) || path.resolve(item.selected_parent) !== item.selected_parent || /[\u0000-\u001f\u007f]/u.test(item.selected_parent) || typeof item.canonical_path !== "string" || !path.isAbsolute(item.canonical_path) || path.resolve(item.canonical_path) !== item.canonical_path || /[\u0000-\u001f\u007f]/u.test(item.canonical_path) || typeof item.canonical_path_digest !== "string" || !SHA256_HEX.test(item.canonical_path_digest) || typeof item.scan_depth !== "number" || !Number.isInteger(item.scan_depth) || item.scan_depth < 1 || item.scan_depth > MAX_DISCOVERY_DEPTH || (item.scan_status !== "SCANNED" && item.scan_status !== "PENDING" && item.scan_status !== "ERROR") || (item.kind !== "repository" && item.kind !== "evidence" && item.kind !== "directory" && item.kind !== "excluded") || (item.status !== "ACTIVE" && item.status !== "PENDING" && item.status !== "REJECTED")) return false;
  if (item.alias !== undefined && (typeof item.alias !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(item.alias))) return false;
  if (item.classification_basis !== undefined && !["git_top_level", "evidence_signal", "explicit_local_root", "explicit_directory_scope", "source_manifest", "symlink_escape", "unknown"].includes(item.classification_basis as string)) return false;
  if (item.classification_basis !== undefined) {
    const allowedBasis = item.kind === "repository"
      ? new Set(["git_top_level", "source_manifest", "explicit_local_root"])
      : item.kind === "evidence" ? new Set(["evidence_signal", "explicit_local_root"])
        : item.kind === "directory" ? new Set(["explicit_local_root", "explicit_directory_scope"]) : new Set(["unknown", "symlink_escape"]);
    if (!allowedBasis.has(item.classification_basis as string)) return false;
    if (item.kind === "repository" && item.classification_basis === "explicit_local_root" && !["EXPLICIT_LOCAL_ROOT", "RETAINED_ROOT_MIGRATION", "MOVED_EXISTING_TARGET"].includes(item.reason as string)) return false;
    if (item.kind === "repository" && item.classification_basis === "explicit_local_root" && isEvidenceSignalName(item.display_name as string)) return false;
    if (item.kind === "evidence" && item.classification_basis === "evidence_signal" && !isEvidenceSignalName(item.display_name as string)) return false;
    if (item.kind === "directory" && item.classification_basis === "explicit_local_root" && item.reason !== "EXPLICIT_DIRECTORY_ROOT") return false;
    if (item.kind === "directory" && item.classification_basis === "explicit_directory_scope" && item.reason !== "EXPLICIT_DIRECTORY_SCOPE") return false;
  }
  if (item.kind === "directory" && (
    !["ACTIVE"].includes(item.status as string) ||
    !["explicit_local_root", "explicit_directory_scope"].includes(item.classification_basis as string) ||
    (item.classification_basis === "explicit_local_root" && item.reason !== "EXPLICIT_DIRECTORY_ROOT") ||
    (item.classification_basis === "explicit_directory_scope" && item.reason !== "EXPLICIT_DIRECTORY_SCOPE")
  )) return false;
  // Evidence can be an explicitly confirmed local read target. Unknown and
  // excluded folders can never become active through advisory metadata.
  if (item.kind === "excluded" && item.status === "ACTIVE") return false;
  if (item.discovered_at !== undefined && (typeof item.discovered_at !== "string" || Number.isNaN(Date.parse(item.discovered_at)))) return false;
  if (item.reason !== undefined && (typeof item.reason !== "string" || item.reason.length > 128 || /[\u0000-\u001f\u007f]/u.test(item.reason))) return false;
  let identity: ProjectIdentity | undefined;
  if (item.identity !== undefined) {
    if (!item.identity || typeof item.identity !== "object" || Array.isArray(item.identity)) return false;
    const identityRecord = item.identity as Record<string, unknown>;
    if (Object.keys(identityRecord).some(key => !["remote", "default_branch", "filesystem_device", "filesystem_inode", "filesystem_mount", "git_dir_digest", "git_common_dir_digest", "filesystem_volume_uuid"].includes(key))) return false;
    identity = identityRecord as ProjectIdentity;
    if (identity.remote !== undefined && (typeof identity.remote !== "string" || identity.remote.length > 512 || identity.remote.includes("@") || /[\u0000-\u001f\u007f]/u.test(identity.remote))) return false;
    if ((item.kind === "directory" || item.kind === "evidence") && identity.remote !== undefined) return false;
    if (identity.default_branch !== undefined && (typeof identity.default_branch !== "string" || identity.default_branch.length > 128 || /[\u0000-\u001f\u007f]/u.test(identity.default_branch))) return false;
    if (identity.filesystem_device !== undefined && (typeof identity.filesystem_device !== "string" || !/^[1-9][0-9]*$/u.test(identity.filesystem_device))) return false;
    if (identity.filesystem_inode !== undefined && (typeof identity.filesystem_inode !== "string" || !/^[1-9][0-9]*$/u.test(identity.filesystem_inode))) return false;
    if (identity.filesystem_mount !== undefined && (typeof identity.filesystem_mount !== "string" || !SMB_FILESYSTEM_MOUNT.test(identity.filesystem_mount) || /[\u0000-\u001f\u007f]/u.test(identity.filesystem_mount))) return false;
    for (const key of ["git_dir_digest", "git_common_dir_digest"] as const) {
      if (identity[key] !== undefined && (typeof identity[key] !== "string" || !SHA256_HEX.test(identity[key]))) return false;
    }
    if (identity.filesystem_volume_uuid !== undefined && (
      typeof identity.filesystem_volume_uuid !== "string" ||
      !APFS_VOLUME_UUID.test(identity.filesystem_volume_uuid) ||
      identity.filesystem_mount !== undefined ||
      item.kind !== "directory" ||
      item.alias !== "private" ||
      item.canonical_path !== "/private" ||
      item.classification_basis !== "explicit_directory_scope" ||
      item.reason !== "EXPLICIT_DIRECTORY_SCOPE"
    )) return false;
    if (item.kind === "repository" && identity.filesystem_mount !== undefined && (!identity.git_dir_digest || !identity.git_common_dir_digest)) return false;
    if ((item.kind === "evidence" || item.kind === "directory") && (identity.remote !== undefined || identity.default_branch !== undefined || identity.git_dir_digest !== undefined || identity.git_common_dir_digest !== undefined)) return false;
  }
  if (item.kind === "directory" && (!identity?.filesystem_device || !identity.filesystem_inode || item.status !== "ACTIVE")) return false;
  const expectedProjectIdentity = identity?.remote ? `remote:${digest(identity.remote)}` : `path:${digest(item.canonical_path)}`;
  if (item.project_identity.toLowerCase() !== expectedProjectIdentity) return false;
  return true;
}

function isParentConfirmation(value: unknown): value is ProjectParentConfirmation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !["selected_parent", "generation", "confirmed_at"].includes(key))) return false;
  if (typeof item.selected_parent !== "string" || !path.isAbsolute(item.selected_parent) || path.resolve(item.selected_parent) !== item.selected_parent || /[\u0000-\u001f\u007f]/u.test(item.selected_parent)) return false;
  if (!Number.isSafeInteger(item.generation) || (item.generation as number) < 1) return false;
  if (typeof item.confirmed_at !== "string" || Number.isNaN(Date.parse(item.confirmed_at))) return false;
  return true;
}

export async function loadProjectTargetsState(filePath: string | undefined, options: ProjectTargetsLoadOptions = {}): Promise<ProjectTargetsLoadResult> {
  if (!filePath) return { state: "ABSENT" };
  let initialStat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    initialStat = await fs.stat(filePath);
    if (!initialStat.isFile() || initialStat.size > MAX_PROJECT_TARGETS_BYTES) return { state: "INVALID" };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "ABSENT" } : { state: "INVALID" };
  }
  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, "utf8");
    if (Buffer.byteLength(rawText, "utf8") > MAX_PROJECT_TARGETS_BYTES) return { state: "INVALID" };
  } catch {
    // The initial stat already proved that this sidecar existed. If it
    // disappears before readFile (for example during an atomic replacement),
    // fail closed instead of downgrading the configured state to ABSENT.
    return { state: "INVALID" };
  }
  try {
    const finalStat = await fs.stat(filePath);
    if (finalStat.dev !== initialStat.dev || finalStat.ino !== initialStat.ino) return { state: "INVALID" };
  } catch {
    return { state: "INVALID" };
  }
  try {
    const raw: unknown = JSON.parse(rawText);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { state: "INVALID" };
    const rawRecord = raw as Record<string, unknown>;
    if (Object.keys(rawRecord).some(key => !["schemaVersion", "targets", "parent_confirmations"].includes(key)) || rawRecord.schemaVersion !== 1 || !Array.isArray(rawRecord.targets) || rawRecord.targets.length > MAX_DISCOVERY_TARGETS) return { state: "INVALID" };
    if (rawRecord.parent_confirmations !== undefined && (!Array.isArray(rawRecord.parent_confirmations) || rawRecord.parent_confirmations.length > MAX_DISCOVERY_CHILDREN || rawRecord.parent_confirmations.some(item => !isParentConfirmation(item)))) return { state: "INVALID" };
    const parentConfirmations = (rawRecord.parent_confirmations as ProjectParentConfirmation[] | undefined) ?? [];
    const confirmationParents = new Set<string>();
    for (const confirmation of parentConfirmations) {
      const parent = confirmation.selected_parent;
      if (confirmationParents.has(parent)) return { state: "INVALID" };
      confirmationParents.add(parent);
    }
    const rawTargets = rawRecord.targets as unknown[];
    if (rawTargets.some(target => !isTargetRecord(target))) return { state: "INVALID" };
    const targets = rawTargets as ProjectTargetRecord[];
    let acceptedTargets = targets;
    const digests = new Set<string>();
    const aliases = new Set<string>();
    const aliasKeys = new Set<string>();
    for (const target of targets) {
      if (canonicalPathDigest(target.canonical_path) !== target.canonical_path_digest || digests.has(target.canonical_path_digest)) return { state: "INVALID" };
      digests.add(target.canonical_path_digest);
      if (target.alias) {
        const key = aliasCollisionKey(target.alias);
        if (aliases.has(normalizeRootAlias(target.alias)) || aliasKeys.has(key)) return { state: "INVALID" };
        aliases.add(target.alias);
        aliasKeys.add(key);
      }
    }
    if (options.expectedRootPaths) {
      const expected = new Set(options.expectedRootPaths.map(root => path.resolve(root)));
      // Evidence classification is advisory metadata, not runtime filesystem
      // authority. A stale ACTIVE evidence item that is not projected into a
      // configured root must not poison unrelated Repo reads; remove it from
      // this runtime view. ACTIVE Repository and Directory scopes stay strict.
      const unprojectedEvidence = new Set<string>();
      for (const target of targets) {
        if (target.status !== "ACTIVE" || expected.has(target.canonical_path)) continue;
        if (target.kind !== "evidence") return { state: "INVALID" };
        unprojectedEvidence.add(target.canonical_path_digest.toLowerCase());
      }
      if (unprojectedEvidence.size > 0) acceptedTargets = targets.filter(target => !unprojectedEvidence.has(target.canonical_path_digest.toLowerCase()));
    }
    return {
      state: "VALID",
      targets: {
        schemaVersion: 1,
        targets: acceptedTargets.map(target => ({ ...target, display_name: safeDisplayName(target.display_name) })),
        ...(parentConfirmations.length > 0 ? { parent_confirmations: parentConfirmations } : {}),
      },
    };
  } catch { return { state: "INVALID" }; }
}

export async function loadProjectTargets(filePath: string | undefined): Promise<ProjectTargetsFileV1 | undefined> {
  const result = await loadProjectTargetsState(filePath);
  if (result.state === "INVALID") throw new Error("PROJECT_TARGETS_INVALID");
  return result.state === "VALID" ? result.targets : undefined;
}

function strongIdentityMatches(left: ProjectTargetRecord, right: ProjectTargetRecord): boolean {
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
  if (leftVolume !== undefined || rightVolume !== undefined) {
    if (!leftVolume || !rightVolume || leftVolume !== rightVolume) return false;
  }
  if (leftDevice !== undefined || rightDevice !== undefined || leftInode !== undefined || rightInode !== undefined) {
    if (!leftDevice || !rightDevice || !leftInode || !rightInode) return false;
    if (leftDevice !== rightDevice || leftInode !== rightInode) return false;
  }
  return Boolean(leftRemote || (leftDevice && leftInode) || leftVolume);
}

function samePathIdentityConflict(left: ProjectTargetRecord, right: ProjectTargetRecord): boolean {
  if (left.canonical_path !== right.canonical_path) return false;
  const leftRemote = left.identity?.remote;
  const rightRemote = right.identity?.remote;
  if (leftRemote || rightRemote) {
    if (leftRemote !== rightRemote) return true;
  }
  const fields = ["filesystem_device", "filesystem_inode", "filesystem_volume_uuid"] as const;
  return fields.some(field => {
    const a = left.identity?.[field];
    const b = right.identity?.[field];
    return (a !== undefined || b !== undefined) && a !== b;
  });
}

export async function writeProjectTargetsAtomically(filePath: string, targets: ProjectTargetRecord[], parentConfirmations: ProjectParentConfirmation[] = []): Promise<void> {
  const parent = path.dirname(filePath);
  await fs.mkdir(parent, { recursive: true });
  const temp = path.join(parent, `.${path.basename(filePath)}.${process.pid}.tmp`);
  const payload: ProjectTargetsFileV1 = { schemaVersion: 1, targets, ...(parentConfirmations.length > 0 ? { parent_confirmations: parentConfirmations } : {}) };
  await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.rename(temp, filePath);
}

export async function materializeApprovedTargets(filePath: string, discovery: ProjectDiscoveryResult, approvedDigests: Iterable<string>): Promise<ProjectTargetRecord[]> {
  const approved = new Set(approvedDigests);
  const existingResult = await loadProjectTargetsState(filePath);
  if (existingResult.state === "INVALID") throw new Error("PROJECT_TARGETS_INVALID");
  const existing = existingResult.targets;
  const existingByPath = new Map((existing?.targets ?? []).map(target => [target.canonical_path_digest, target]));
  const existingTargets = existing?.targets ?? [];
  const existingParentConfirmations = existing?.parent_confirmations ?? [];
  const parentConfirmed = existingParentConfirmations.some(confirmation => confirmation.selected_parent === discovery.parent);
  const usedAliases = new Set(existingTargets.flatMap(target => target.alias ? [aliasCollisionKey(target.alias)] : []));
  const discoveredDigests = new Set(discovery.targets.map(target => target.canonical_path_digest));
  const consumedMoves = new Set<string>();
  const materialized: ProjectTargetRecord[] = discovery.targets.map(target => {
    const previous = existingByPath.get(target.canonical_path_digest);
    if (previous) {
      if (samePathIdentityConflict(previous, target)) {
        // A path can be replaced in-place. Never transfer ACTIVE authority or
        // the old alias across a strong identity change.
        return {
          ...target,
          status: target.kind === "repository" || target.kind === "evidence" || target.kind === "directory" ? "PENDING" : "REJECTED",
          reason: "IDENTITY_CONFLICT",
        };
      }
      // A fresh filesystem classification is authoritative for this path;
      // stale metadata must not keep a target active after it becomes
      // excluded. Evidence may be active only when explicitly approved.
      if (target.kind !== previous.kind) {
        const activeKind = target.kind === "repository" || target.kind === "evidence" || target.kind === "directory";
        return {
          ...target,
          status: (activeKind ? "PENDING" : "REJECTED") as ProjectTargetStatus,
          ...(activeKind && previous.alias ? { alias: previous.alias } : {}),
          ...(activeKind ? { reason: "ROOT_TYPE_CHANGED" } : {}),
        };
      }
      if ((target.kind === "repository" || target.kind === "evidence" || target.kind === "directory") && approved.has(target.canonical_path_digest) && previous.status !== "ACTIVE") {
        const alias = previous.alias ?? allocateStableAlias(target.display_name, target.canonical_path, usedAliases, target.identity?.remote);
        usedAliases.add(aliasCollisionKey(alias));
        return { ...previous, ...target, alias, status: "ACTIVE" as const };
      }
      return {
        ...target,
        status: previous.status,
        ...(target.kind !== "excluded" && previous.alias ? { alias: previous.alias } : {}),
      };
    }
    const moved = existingTargets.find(candidate => !discoveredDigests.has(candidate.canonical_path_digest)
      && (candidate.kind === "repository" || candidate.kind === "evidence" || candidate.kind === "directory")
      && strongIdentityMatches(candidate, target));
    if (moved) {
      consumedMoves.add(moved.canonical_path_digest);
      const alias = moved.alias ?? allocateStableAlias(target.display_name, target.canonical_path, usedAliases, target.identity?.remote);
      usedAliases.add(aliasCollisionKey(alias));
      return {
        ...target,
        alias,
        status: moved.status === "ACTIVE" && approved.has(target.canonical_path_digest) ? "ACTIVE" : "PENDING",
        reason: "MOVED_EXISTING_TARGET",
      };
    }
    if (target.kind === "excluded") return { ...target, status: "REJECTED" as const };
    // Identity-dedup fences are not bypassed by a generic target approval.
    // A second checkout requires the explicit mutation command's
    // --confirm-identity-duplicate path; discovery approval alone must keep
    // SAME_* duplicates pending.
    if (typeof target.reason === "string" && /^SAME_(?:FILESYSTEM_IDENTITY|REPO_WORKTREE|LOGICAL_REPO)$/u.test(target.reason)) {
      return { ...target, status: "PENDING" as const };
    }
    if (!approved.has(target.canonical_path_digest)) return { ...target, status: "PENDING" as const };
    const alias = allocateStableAlias(target.display_name, target.canonical_path, usedAliases, target.identity?.remote);
    usedAliases.add(aliasCollisionKey(alias));
    return { ...target, alias, status: "ACTIVE" as const };
  });
  for (const target of existingTargets) {
    if (!discoveredDigests.has(target.canonical_path_digest) && !consumedMoves.has(target.canonical_path_digest)) {
      // Preserve advisory history, but an old moved target can never remain an
      // ACTIVE root after its alias has been transferred.
      materialized.push(consumedMoves.has(target.canonical_path_digest) ? { ...target, status: "PENDING" } : target);
    }
  }
  if (materialized.length > MAX_DISCOVERY_TARGETS) throw new Error("PROJECT_TARGETS_LIMIT");
  const confirmationAccepted = discovery.targets.some(target => (target.kind === "repository" || target.kind === "evidence" || target.kind === "directory") && approved.has(target.canonical_path_digest));
  const parentConfirmations = confirmationAccepted && !parentConfirmed
    ? [...existingParentConfirmations, { selected_parent: discovery.parent, generation: (existingParentConfirmations.reduce((max, confirmation) => Math.max(max, confirmation.generation), 0) + 1), confirmed_at: new Date().toISOString() }]
    : existingParentConfirmations;
  await writeProjectTargetsAtomically(filePath, materialized, parentConfirmations);
  return materialized;
}

export function projectTargetToRoot(target: ProjectTargetRecord): RootConfig | undefined {
  if ((target.kind !== "repository" && target.kind !== "evidence" && target.kind !== "directory") || target.status !== "ACTIVE" || !target.alias) return undefined;
  return { alias: target.alias, path: target.canonical_path, rootLabel: target.alias.replaceAll("-", "_").toUpperCase() };
}
