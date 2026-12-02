import type { Dirent, Stats } from "node:fs";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Minimatch } from "minimatch";
import type { AuthoritativeGoalRepoBindingReadback, ControlAuthoritySnapshot, ControlAuthoritySnapshotV2, EngineeringIntentBootstrapContext } from "@planloop/shared-contracts";
import type { AppConfig } from "./config.js";
import { loadDeviceRepoMappings } from "./deviceRepoMappings.js";
import { computeMappingFingerprint, loadLocalRootApprovals } from "./localRootApprovals.js";
import {
  resolveSearchEngineOnce,
  type SearchEngine,
} from "./searchEngine.js";
import type { ErrorEnvelope, WarningEnvelope } from "./types.js";
import type { WorkspaceRepoDiscoveryExchange } from "./workspaceRepoDiscoveryVerifier.js";
import { loadProjectTargetsState, type ProjectTargetsFileV1, type ProjectTargetsState } from "./projectDiscovery.js";
import { observeReadAnchors, type ReadObservationAnchors } from "./orchestrator/readonlyGitObservation.js";

export const DENY_PATTERNS = [
  ".env",
  ".env.*",
  ".npmrc",
  ".netrc",
  ".pypirc",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "id_rsa*",
  "id_ed25519*",
  ".aws",
  ".aws/**",
  ".ssh",
  ".ssh/**",
  "cloudflared/tunnel-token.txt",
  "**/cloudflared/tunnel-token.txt",
  "cloudflared/credentials.json",
  "**/cloudflared/credentials.json",
  ".mcp-runtime/cloudflared-token.txt",
  "**/.mcp-runtime/cloudflared-token.txt",
  ".git",
  ".git/**",
  "node_modules",
  "node_modules/**",
  "dist",
  "dist/**",
  "build",
  "build/**",
  ".next",
  ".next/**",
];

export function ripgrepDenyGlobArgs(): string[] {
  return DENY_PATTERNS.flatMap(pattern => ["--glob", `!${pattern}`]);
}

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: false });
const VALIDATING_TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const ORIGINAL_READ_FILE = fs.readFile;

export class PolicyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PolicyContext {
  config: AppConfig;
  serverMode: "readonly" | "controlled_readonly";
  rootPath: string;
  rootRealPath: string;
  rootExists: boolean;
  rootIsDirectory: boolean;
  rootRealpathResolved: boolean;
  denyPatternCount: number;
  denyMatchers: Minimatch[];
  roots: RootPolicyContext[];
  rootByAlias: Map<string, RootPolicyContext>;
  searchEngine: SearchEngine;
  authority?: ControlAuthoritySnapshot;
  /** Immutable Cloud-authoritative V2 policy carried by the formal runtime. */
  capabilityPolicyV2?: ControlAuthoritySnapshotV2;
  /** Request-scoped capability carrier; never persisted or rendered. */
  capabilityToken?: string;
  authoritativeGoalReadback?: AuthoritativeGoalRepoBindingReadback;
  /** Request-scoped Cloud PM bootstrap; never persisted into local policy state. */
  authoritativePmBootstrap?: EngineeringIntentBootstrapContext;
  repositoryAlias?: string;
  discoveryExchange?: WorkspaceRepoDiscoveryExchange;
  projectTargets?: ProjectTargetsFileV1;
  projectTargetsState: ProjectTargetsState;
}

export interface RootPolicyContext {
  alias: string;
  rootLabel: string;
  rootPath: string;
  rootRealPath: string;
}

export interface ToolState {
  warnings: WarningEnvelope[];
  errors: ErrorEnvelope[];
  truncated: boolean;
}

export interface ResolvedPath {
  alias: string;
  rootLabel: string;
  absolutePath: string;
  realPath: string;
  relativePath: string;
  stat: Stats;
}

export interface ReadTextFileResult {
  content: string;
  byteLength: number;
  fullSourceContentDigest: string;
  digestBasis: "COMPLETE_SOURCE_BYTES";
  /** Time spent hashing the exact descriptor-backed buffer (benchmark only). */
  hashDurationMs: number;
  readObservation: ReadObservationAnchors;
}

/**
 * A bounded projection may inspect a source larger than the normal whole-file
 * limit, while retaining a separate hard cap on the bytes buffered per read.
 * This is deliberately not a config override and is only used by tools whose
 * request/output is already bounded.
 */
export const MAX_BOUNDED_READ_SOURCE_BYTES = 1024 * 1024;

export interface ReadTextFileOptions {
  allowBoundedLargeFile?: boolean;
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

export function createToolState(): ToolState {
  return {
    warnings: [],
    errors: [],
    truncated: false,
  };
}

export async function createPolicyContext(
  config: AppConfig,
  searchEngine?: SearchEngine,
): Promise<PolicyContext> {
  const resolvedSearchEngine = searchEngine ?? (await resolveSearchEngineOnce());
  const roots: RootPolicyContext[] = [];
  for (const configuredRoot of config.roots) {
    const rootPath = path.resolve(configuredRoot.path);
    let rootStat: Stats;

    try {
      rootStat = await fs.stat(rootPath);
    } catch {
      throw new Error(
        `Configured root does not exist or is not accessible: ${rootPath}`,
      );
    }

    if (!rootStat.isDirectory()) {
      throw new Error(`Configured root is not a directory: ${rootPath}`);
    }

    const rootRealPath = await fs.realpath(rootPath);
    roots.push({
      alias: configuredRoot.alias,
      rootLabel: configuredRoot.rootLabel,
      rootPath,
      rootRealPath,
    });
  }

  const primaryRoot = roots[0];
  const rootByAlias = new Map(roots.map(rootContext => [rootContext.alias, rootContext]));
  const projectTargetsResult = await loadProjectTargetsState(
    config.projectTargetsFile,
    { expectedRootPaths: roots.map(root => root.rootRealPath) },
  );

  return {
    config,
    serverMode: config.controlledMode ? "controlled_readonly" : "readonly",
    rootPath: primaryRoot.rootPath,
    rootRealPath: primaryRoot.rootRealPath,
    rootExists: true,
    rootIsDirectory: true,
    rootRealpathResolved: true,
    denyPatternCount: DENY_PATTERNS.length,
    roots,
    rootByAlias,
    searchEngine: resolvedSearchEngine,
    repositoryAlias: undefined,
    discoveryExchange: undefined,
    projectTargets: projectTargetsResult.targets,
    projectTargetsState: projectTargetsResult.state,
    denyMatchers: DENY_PATTERNS.map(
      pattern =>
        new Minimatch(pattern, {
          dot: true,
          nocase: false,
          matchBase: true,
        }),
    ),
  };
}

export async function createControlledPolicyContext(
  config: AppConfig,
  authority: ControlAuthoritySnapshot,
  searchEngine?: SearchEngine,
): Promise<PolicyContext> {
  if (!config.controlledMode) {
    throw new PolicyError("CONTROLLED_MODE_REQUIRED", "Controlled mode is not enabled.");
  }
  if (!config.deviceRepoMappingsFile) {
    throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "No device repository mapping is configured.");
  }
  if (!config.localRootApprovalsFile) {
    throw new PolicyError("REPOSITORY_MAPPING_UNAVAILABLE", "Local repository approval authority is unavailable.");
  }
  if (Date.parse(authority.expiresAt) <= Date.now()) {
    throw new PolicyError("CAPABILITY_EXPIRED", "Readonly capability has expired.");
  }

  const loaded = await loadDeviceRepoMappings(config.deviceRepoMappingsFile);
  if (!loaded.ok) {
    throw new PolicyError("REPOSITORY_MAPPING_UNAVAILABLE", "Bound repository mapping could not be loaded.");
  }

  const matches = loaded.mappings.filter(mapping =>
    mapping.deviceId === authority.deviceId &&
    mapping.workspaceId === authority.workspaceId &&
    mapping.logicalRepoId === authority.repositoryId,
  );
  const activeMatches = matches.filter(mapping => {
    const summary = loaded.summaries.find(candidate => candidate.alias === mapping.alias);
    return mapping.status === "ACTIVE" && summary?.status === "ACTIVE";
  });
  if (matches.length === 0) {
    throw new PolicyError("REPOSITORY_CONTEXT_REQUIRED", "No local mapping matches the authorized repository.");
  }
  if (matches.length > 1) {
    throw new PolicyError("REPOSITORY_MAPPING_AMBIGUOUS", "Authorized repository mapping is not unique and active.");
  }
  if (activeMatches.length !== 1) {
    throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "Authorized repository mapping is inactive or unavailable.");
  }

  const mapping = activeMatches[0];
  const approvals = await loadLocalRootApprovals(config.localRootApprovalsFile);
  if (!approvals.ok) {
    throw new PolicyError("REPOSITORY_MAPPING_UNAVAILABLE", "Local repository approval authority could not be loaded.");
  }
  const matchingApprovals = approvals.approvals.filter(approval =>
    approval.deviceId === mapping.deviceId &&
    approval.workspaceId === mapping.workspaceId &&
    approval.logicalRepoId === mapping.logicalRepoId &&
    approval.alias === mapping.alias,
  );
  const approval = matchingApprovals[0];
  if (
    matchingApprovals.length !== 1 ||
    approval?.approvalStatus !== "APPROVED" ||
    (approval.expiresAt !== undefined && Date.parse(approval.expiresAt) <= Date.now()) ||
    approval.mappingUpdatedAt !== new Date(mapping.updatedAt).toISOString() ||
    approval.mappingFingerprint !== computeMappingFingerprint(mapping)
  ) {
    throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "Local repository approval is missing, stale, or rejected.");
  }
  let canonicalMappingPath: string;
  let mappingStat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    canonicalMappingPath = await fs.realpath(mapping.absolutePath);
    mappingStat = await fs.stat(canonicalMappingPath, { bigint: true }) as never;
  } catch {
    throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "Repository filesystem identity could not be verified.");
  }
  const actualPathHash = createHash("sha256").update(canonicalMappingPath, "utf8").digest("hex");
  if (
    mapping.alias !== authority.canonicalAlias ||
    mapping.canonicalRepoPathHash !== authority.canonicalRepoPathHash ||
    mapping.canonicalRepoPathHash !== actualPathHash ||
    mapping.locationRevision !== authority.locationRevision ||
    mapping.registryRevision !== authority.registryRevision ||
    mapping.filesystemDeviceId === undefined ||
    mapping.filesystemInode === undefined ||
    (mappingStat as unknown as { dev: bigint }).dev.toString() !== mapping.filesystemDeviceId ||
    (mappingStat as unknown as { ino: bigint }).ino.toString() !== mapping.filesystemInode
  ) {
    throw new PolicyError("REPOSITORY_AUTHORITY_MISMATCH", "Repository filesystem authority is stale or mismatched.");
  }
  const scopedConfig: AppConfig = {
    ...config,
    root: canonicalMappingPath,
    rootLabel: "BOUND_REPOSITORY",
    roots: [{ alias: "bound", path: canonicalMappingPath, rootLabel: "BOUND_REPOSITORY" }],
    explicitConfiguredRoots: [{ alias: "bound", path: canonicalMappingPath, rootLabel: "BOUND_REPOSITORY" }],
    activeStartupRoots: [{ alias: "bound", path: canonicalMappingPath, rootLabel: "BOUND_REPOSITORY" }],
    controlledMode: true,
  };
  const context = await createPolicyContext(scopedConfig, searchEngine);
  if (context.roots.length !== 1 || context.roots[0]?.rootLabel !== "BOUND_REPOSITORY") {
    throw new PolicyError("REPOSITORY_CONTEXT_REQUIRED", "A single explicitly bound repository root is required.");
  }
  return {
    ...context,
    serverMode: "controlled_readonly",
    authority,
    repositoryAlias: mapping.alias,
    capabilityPolicyV2: config.capabilityPolicyV2,
  };
}

export function requireRepositoryAlias(
  context: PolicyContext,
  requestedAlias: string | undefined,
): string | undefined {
  if (requestedAlias !== undefined) {
    const normalized = requestedAlias.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized)) {
      throw new PolicyError("REPOSITORY_ALIAS_INVALID", "repository_alias is invalid.");
    }
    if (context.repositoryAlias !== undefined && normalized !== context.repositoryAlias.toLowerCase()) {
      throw new PolicyError("REPOSITORY_ALIAS_MISMATCH", "repository_alias does not match the bound repository.");
    }
    return normalized;
  }

  if (context.serverMode === "controlled_readonly") {
    throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "Each filesystem tool call must include repository_alias.");
  }

  return undefined;
}

/**
 * Anchor an explicit repository alias to a multi-root scoped path. This only
 * selects the configured root; containment, traversal, symlink, and deny
 * checks remain owned by resolveScopedPath.
 */
export function scopePathForRepositoryAlias(
  context: PolicyContext,
  requestedAlias: string | undefined,
  rawPath: string,
): string {
  const normalized = normalizeRelativePath(rawPath);
  if (!isMultiRoot(context) || requestedAlias === undefined) {
    return normalized;
  }

  const alias = requestedAlias.trim().toLowerCase();
  if (!context.rootByAlias.has(alias)) {
    throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "repository_alias does not match a configured repository.");
  }
  const [firstSegment] = normalized === "." ? ["."] : normalized.split("/");
  if (firstSegment !== "." && context.rootByAlias.has(firstSegment)) {
    if (firstSegment !== alias) {
      throw new PolicyError("REPOSITORY_ALIAS_MISMATCH", "repository_alias does not match the path root alias.");
    }
    return normalized;
  }

  return normalized === "." ? alias : `${alias}/${normalized}`;
}

export function normalizeRelativePath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === ".") {
    return ".";
  }

  if (path.isAbsolute(trimmed)) {
    throw new PolicyError("absolute_path", "Absolute paths are not allowed.");
  }

  const normalized = path.posix.normalize(trimmed.replaceAll("\\", "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new PolicyError("path_traversal", "Path escapes the allowed root.");
  }

  return normalized;
}

function ensureInsideRoot(rootRealPath: string, candidateRealPath: string): void {
  const relative = path.relative(rootRealPath, candidateRealPath);
  if (relative === "" || relative === ".") {
    return;
  }

  if (relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new PolicyError(
      "symlink_escape",
      "Resolved path escapes the allowed root.",
    );
  }
}

function isDenied(relativePath: string, denyMatchers: Minimatch[]): boolean {
  const target = relativePath.replaceAll(path.sep, "/");
  return denyMatchers.some(matcher => matcher.match(target));
}

export async function resolvePath(
  context: PolicyContext,
  rawPath: string,
): Promise<ResolvedPath> {
  const rootContext = context.roots[0];
  return resolvePathWithinRoot(context, rootContext, rawPath);
}

export function isMultiRoot(context: PolicyContext): boolean {
  return context.serverMode !== "controlled_readonly" && context.roots.length > 1;
}

export function formatScopedPath(
  context: PolicyContext,
  alias: string,
  relativePath: string,
): string {
  if (!isMultiRoot(context)) {
    return relativePath;
  }

  if (relativePath === "." || relativePath === "") {
    return alias;
  }

  return `${alias}/${relativePath}`;
}

export function parseScopedPath(
  context: PolicyContext,
  rawPath: string,
): { root: RootPolicyContext; relativePath: string; virtualRoot: boolean } {
  const trimmed = rawPath.trim();
  if (trimmed === "" || trimmed === ".") {
    return {
      root: context.roots[0],
      relativePath: ".",
      virtualRoot: isMultiRoot(context),
    };
  }

  const normalized = normalizeRelativePath(rawPath);
  if (!isMultiRoot(context)) {
    return {
      root: context.roots[0],
      relativePath: normalized,
      virtualRoot: false,
    };
  }

  const [firstSegment, ...restSegments] = normalized.split("/");
  const matchedRoot = context.rootByAlias.get(firstSegment);

  if (matchedRoot) {
    return {
      root: matchedRoot,
      relativePath: restSegments.length === 0 ? "." : restSegments.join("/"),
      virtualRoot: false,
    };
  }

  if (restSegments.length === 0) {
    throw new PolicyError(
      "missing_root_alias",
      "Multi-root paths must start with a configured root alias.",
    );
  }

  throw new PolicyError(
    "unknown_root_alias",
    `Unknown root alias: ${firstSegment}`,
  );
}

export async function resolveScopedPath(
  context: PolicyContext,
  rawPath: string,
): Promise<ResolvedPath> {
  const scope = parseScopedPath(context, rawPath);
  if (scope.virtualRoot) {
    const stat = await fs.stat(scope.root.rootRealPath);
    return {
      alias: scope.root.alias,
      rootLabel: scope.root.rootLabel,
      absolutePath: scope.root.rootPath,
      realPath: scope.root.rootRealPath,
      relativePath: ".",
      stat,
    };
  }

  return resolvePathWithinRoot(context, scope.root, scope.relativePath);
}

async function resolvePathWithinRoot(
  context: PolicyContext,
  rootContext: RootPolicyContext,
  rawPath: string,
): Promise<ResolvedPath> {
  const normalized = normalizeRelativePath(rawPath);
  const absolutePath =
    normalized === "."
      ? rootContext.rootPath
      : path.resolve(rootContext.rootPath, normalized);

  const relativeToRoot = path.relative(rootContext.rootPath, absolutePath);
  if (
    relativeToRoot === ".." ||
    relativeToRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToRoot)
  ) {
    throw new PolicyError("path_traversal", "Path escapes the allowed root.");
  }

  if (normalized !== "." && isDenied(normalized, context.denyMatchers)) {
    throw new PolicyError("deny_pattern", `Access denied for path: ${normalized}`);
  }

  let stat: Stats;
  let realPath: string;

  try {
    realPath = await fs.realpath(absolutePath);
    stat = await fs.stat(realPath);
  } catch (error) {
    throw new PolicyError("not_found", `Path not found: ${normalized}`);
  }

  ensureInsideRoot(rootContext.rootRealPath, realPath);
  const realRelativePath = path.relative(rootContext.rootRealPath, realPath).replaceAll(path.sep, "/") || ".";
  if (realRelativePath !== "." && isDenied(realRelativePath, context.denyMatchers)) {
    throw new PolicyError("deny_pattern", `Access denied for path: ${normalized}`);
  }

  return {
    alias: rootContext.alias,
    rootLabel: rootContext.rootLabel,
    absolutePath,
    realPath,
    relativePath: normalized,
    stat,
  };
}

export async function readTextFile(
  context: PolicyContext,
  resolved: ResolvedPath,
  options: ReadTextFileOptions = {},
): Promise<ReadTextFileResult> {
  const sourceByteLimit = options.allowBoundedLargeFile
    ? Math.max(context.config.maxFileBytes, MAX_BOUNDED_READ_SOURCE_BYTES)
    : context.config.maxFileBytes;
  if (resolved.stat.size > sourceByteLimit) {
    throw new PolicyError(
      "file_too_large",
      `File exceeds max size of ${sourceByteLimit} bytes.`,
    );
  }

  let buffer: Buffer | undefined;
  let readObservation: ReadObservationAnchors | undefined;
  let lastError: unknown;

  // The production path reads through one descriptor and compares fstat
  // before/after the read.  Keeping the original function reference lets the
  // existing disappearance-race fixture replace fs.readFile without making
  // the normal path give up same-FD coherence.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(resolved.realPath, "r");
      const before = await handle.stat({ bigint: true });
      if (!before.isFile()) throw new PolicyError("not_file", "Target path is not a regular file.");
      if (before.size > BigInt(sourceByteLimit)) {
        throw new PolicyError("file_too_large", `File exceeds max size of ${sourceByteLimit} bytes.`);
      }
      // The path was resolved before the descriptor was opened.  Reject a
      // same-size replacement at that boundary so a stable read of a new
      // inode cannot be mistaken for the previously authorized path.
      if (
        String(before.dev) !== String(resolved.stat.dev) ||
        String(before.ino) !== String(resolved.stat.ino)
      ) {
        if (attempt === 0) continue;
        throw new PolicyError("read_observation_drift", "File identity changed before the bounded read window.");
      }
      // The policy resolution stat is the batch scheduler's byte reservation
      // anchor.  A size change before the descriptor read is observation drift
      // rather than permission to exceed the bounded in-flight budget.
      if (before.size !== BigInt(resolved.stat.size)) {
        if (attempt === 0) continue;
        throw new PolicyError("read_observation_drift", "File size changed before the bounded read window.");
      }
      const candidate = fs.readFile === ORIGINAL_READ_FILE
        ? await handle.readFile()
        : await fs.readFile(resolved.realPath);
      const after = await handle.stat({ bigint: true });
      const identity = (stat: typeof before): string => [
        String(stat.dev), String(stat.ino), String(stat.size),
        String(stat.mtimeNs ?? stat.mtimeMs), String(stat.ctimeNs ?? stat.ctimeMs),
      ].join(":");
      if (identity(before) !== identity(after)) {
        if (attempt === 0) continue;
        throw new PolicyError("read_observation_drift", "File changed during the bounded read window.");
      }
      if (isBinaryBuffer(candidate)) {
        throw new PolicyError("binary_file", "Binary files are not allowed.");
      }
      buffer = candidate;
      const observationRoot = context.rootByAlias.get(resolved.alias)?.rootRealPath ?? context.rootRealPath;
      readObservation = await observeReadAnchors(observationRoot);
      break;
    } catch (error) {
      lastError = error;
      if (error instanceof PolicyError && error.code === "read_observation_drift") throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
        throw new PolicyError("not_found", "Path is no longer available.");
      }
      if (error instanceof PolicyError) throw error;
      if (attempt === 1) throw new PolicyError("read_failed", "Path could not be read.");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  if (!buffer || !readObservation) {
    if (lastError instanceof PolicyError) throw lastError;
    throw new PolicyError("read_failed", "Path could not be read.");
  }

  const hashStartedAt = performance.now();
  const fullSourceContentDigest = createHash("sha256").update(buffer).digest("hex");
  const hashDurationMs = performance.now() - hashStartedAt;
  return {
    content: TEXT_DECODER.decode(buffer),
    byteLength: buffer.byteLength,
    fullSourceContentDigest,
    digestBasis: "COMPLETE_SOURCE_BYTES",
    hashDurationMs,
    readObservation,
  };
}

export function truncateText(
  input: string,
  maxBytes: number,
  state: ToolState,
): string {
  const rawBytes = Buffer.byteLength(input, "utf8");
  if (rawBytes <= maxBytes) {
    return input;
  }

  state.truncated = true;
  state.warnings.push({
    code: "truncated_output",
    message: `Output truncated to ${maxBytes} bytes.`,
  });

  let current = input;
  while (Buffer.byteLength(current, "utf8") > maxBytes) {
    current = current.slice(0, Math.max(0, current.length - 128));
  }

  return `${current}\n...[truncated]`;
}

export function isBinaryBuffer(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024));
  if (sample.includes(0)) {
    return true;
  }

  let decoded: string;
  try {
    decoded = VALIDATING_TEXT_DECODER.decode(sample);
  } catch {
    return true;
  }

  let suspicious = 0;
  for (const character of decoded) {
    const codePoint = character.codePointAt(0) ?? 0;
    const isTab = codePoint === 9;
    const isLineBreak = codePoint === 10 || codePoint === 13;
    const isPrintable = codePoint >= 32 && codePoint !== 127;
    if (!isTab && !isLineBreak && !isPrintable) {
      suspicious += 1;
    }
  }

  return decoded.length > 0 && suspicious / decoded.length > 0.1;
}

export async function safeReaddir(
  context: PolicyContext,
  resolved: ResolvedPath,
): Promise<Dirent[]> {
  if (!resolved.stat.isDirectory()) {
    throw new PolicyError("not_directory", "Target path is not a directory.");
  }

  return fs.readdir(resolved.realPath, {
    withFileTypes: true,
    encoding: "utf8",
  });
}

export function toErrorEnvelope(error: unknown): ErrorEnvelope {
  if (error instanceof PolicyError) {
    return { code: error.code, message: error.message };
  }

  if (error instanceof Error) {
    return { code: "internal_error", message: error.message };
  }

  return { code: "internal_error", message: "Unknown error" };
}

export function relativeFromRoot(context: PolicyContext, absolutePath: string): string {
  const relative = path.relative(context.rootPath, absolutePath);
  return relative === "" ? "." : relative.replaceAll(path.sep, "/");
}

export function isDeniedRelativePath(
  context: PolicyContext,
  relativePath: string,
): boolean {
  return isDenied(relativePath, context.denyMatchers);
}
