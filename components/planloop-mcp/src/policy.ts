import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Minimatch } from "minimatch";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import type { AppConfig } from "./config.js";
import { loadDeviceRepoMappings } from "./deviceRepoMappings.js";
import type { ErrorEnvelope, WarningEnvelope } from "./types.js";

const DENY_PATTERNS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "id_rsa",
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

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: false });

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
  authority?: ControlAuthoritySnapshot;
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

export function createToolState(): ToolState {
  return {
    warnings: [],
    errors: [],
    truncated: false,
  };
}

export async function createPolicyContext(config: AppConfig): Promise<PolicyContext> {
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
): Promise<PolicyContext> {
  if (!config.controlledMode) {
    throw new PolicyError("CONTROLLED_MODE_REQUIRED", "Controlled mode is not enabled.");
  }
  if (!config.deviceRepoMappingsFile) {
    throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "No device repository mapping is configured.");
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
  if (matches.length !== 1 || activeMatches.length !== 1) {
    throw new PolicyError("REPOSITORY_MAPPING_AMBIGUOUS", "Authorized repository mapping is not unique and active.");
  }

  const mapping = activeMatches[0];
  const scopedConfig: AppConfig = {
    ...config,
    root: mapping.absolutePath,
    rootLabel: "BOUND_REPOSITORY",
    roots: [{ alias: "bound", path: mapping.absolutePath, rootLabel: "BOUND_REPOSITORY" }],
    explicitConfiguredRoots: [{ alias: "bound", path: mapping.absolutePath, rootLabel: "BOUND_REPOSITORY" }],
    activeStartupRoots: [{ alias: "bound", path: mapping.absolutePath, rootLabel: "BOUND_REPOSITORY" }],
    controlledMode: true,
  };
  const context = await createPolicyContext(scopedConfig);
  return { ...context, serverMode: "controlled_readonly", authority };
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
): Promise<{ content: string; byteLength: number }> {
  if (resolved.stat.size > context.config.maxFileBytes) {
    throw new PolicyError(
      "file_too_large",
      `File exceeds max size of ${context.config.maxFileBytes} bytes.`,
    );
  }

  const buffer = await fs.readFile(resolved.realPath);
  if (isBinaryBuffer(buffer)) {
    throw new PolicyError("binary_file", "Binary files are not allowed.");
  }

  return {
    content: TEXT_DECODER.decode(buffer),
    byteLength: buffer.byteLength,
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

  let suspicious = 0;
  for (const value of sample) {
    const isTab = value === 9;
    const isLineBreak = value === 10 || value === 13;
    const isPrintable = value >= 32 && value <= 126;
    if (!isTab && !isLineBreak && !isPrintable) {
      suspicious += 1;
    }
  }

  return sample.length > 0 && suspicious / sample.length > 0.1;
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
