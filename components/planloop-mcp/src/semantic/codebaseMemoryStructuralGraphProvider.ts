import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION } from "@planloop/shared-contracts";
import type {
  StructuralGraphDependencyPathQuery,
  StructuralGraphCoverage,
  StructuralGraphDiagnosticCode,
  StructuralGraphDiagnosticPhase,
  StructuralGraphGeneration,
  StructuralGraphIndexedSource,
  StructuralGraphImpactQuery,
  StructuralGraphLocation,
  StructuralGraphProjectIdentity,
  StructuralGraphProjectSnapshot,
  StructuralGraphProvider,
  StructuralGraphProviderIdentity,
  StructuralGraphResult,
  StructuralGraphSymbol,
  StructuralGraphSymbolKind,
  StructuralGraphSymbolLookup,
  StructuralGraphSymbolSearch,
  StructuralGraphUnavailableReason,
} from "@planloop/shared-contracts";
import type { ReadTextFileResult, ResolvedPath } from "../policy.js";

const CODEBASE_MEMORY_EXECUTABLE_NAME = "codebase-memory-mcp";
const DEFAULT_CODEBASE_MEMORY_PROJECT_ID = "PlanLoop8787ComputeOptimization41b";
const MAX_SOURCE_PATHS = 20;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

type JsonRecord = Record<string, unknown>;
type FileHashRow = { rel_path: string; sha256: string; size: number };

export interface CodebaseMemoryStructuralGraphQuery {
  query: string;
  sourcePaths: readonly string[];
  limit?: number;
}

export interface CodebaseMemoryStructuralGraphProviderOptions {
  rootPath: string;
  projectId?: string;
  cacheDirectory?: string;
  executablePath?: string;
  sourcePaths: readonly string[];
  resolveSource: (relativePath: string) => Promise<ResolvedPath>;
  readSource: (resolved: ResolvedPath) => Promise<Pick<ReadTextFileResult, "byteLength" | "fullSourceContentDigest">>;
  isDeniedPath: (relativePath: string) => boolean;
  observeGit?: (rootPath: string, sourcePaths: readonly string[]) => Promise<CodebaseMemoryGitObservation>;
  clientFactory?: (input: { executablePath: string; rootPath: string; cacheDirectory: string }) => Promise<CodebaseMemoryClientSession>;
  indexReader?: (input: { cacheDirectory: string; projectId: string; sourcePaths: readonly string[] }) => Promise<CodebaseIndexReadback>;
}

export interface CodebaseMemoryGitObservation {
  rootPath: string;
  head: string | null;
  branch: string | null;
  statusDigest: string | null;
  statusDigestScope: "EXACT_SOURCE_PATH_SET" | "UNAVAILABLE";
  coherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  worktreeIdentityStatus: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  worktreePathDigest: string | null;
  observedSourcePaths: readonly string[];
  gitPhaseTimings?: readonly {
    phase: StructuralGraphDiagnosticPhase;
    primaryOutcome: string;
    semanticOutcome: string;
    timeoutTriggered: boolean;
  }[];
}

interface ResolvedCodebaseMemoryStructuralGraphProviderOptions extends Omit<CodebaseMemoryStructuralGraphProviderOptions, "projectId" | "cacheDirectory"> {
  projectId: string;
  cacheDirectory: string;
}

export interface CodebaseMemoryClientSession {
  readonly serverName: string;
  readonly serverVersion: string;
  listTools(): Promise<readonly string[]>;
  callTool(name: string, args: JsonRecord): Promise<unknown>;
  close(): Promise<void>;
}

export interface CodebaseIndexReadback {
  generation: string;
  recordedAt: string;
  coverageVersion: number;
  indexMode: string;
  recordingStatus: string;
  hashRecordsComplete: boolean;
  fileHashes: readonly FileHashRow[];
}

interface ProviderStatus {
  project: string;
  status: string;
  rootPath: string;
  indexedAt: string;
  git: {
    isGit: boolean;
    isWorktree: boolean;
    worktreeRoot: string;
    canonicalRoot: string;
    branch: string;
    headSha: string;
  };
  excludedSourceCount: number;
  parseUnusableSourceCount: number;
  parsePartialSourceCount: number;
}

interface VerifiedSnapshot {
  project: StructuralGraphProjectIdentity;
  generation: StructuralGraphGeneration;
  indexedSources: readonly StructuralGraphIndexedSource[];
  coverage: StructuralGraphCoverage;
  status: ProviderStatus;
}

interface ScopedIndexState {
  status: ProviderStatus;
  db: CodebaseIndexReadback;
  resolvedSources: Map<string, ResolvedPath>;
}

export class CodebaseMemoryProviderError extends Error {
  constructor(
    readonly reason: StructuralGraphUnavailableReason,
    readonly retryable: boolean,
    message: string,
    readonly diagnosticCode?: StructuralGraphDiagnosticCode,
    readonly diagnosticPhase?: StructuralGraphDiagnosticPhase,
  ) {
    super(message);
    this.name = "CodebaseMemoryProviderError";
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseTextObject(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory returned an invalid structured response.", "CODEBASE_MEMORY_RESPONSE_NOT_OBJECT");
  if (value.isError === true) throw new CodebaseMemoryProviderError("PROVIDER_UNAVAILABLE", true, "Codebase Memory rejected the readonly request.");
  if (isRecord(value.structuredContent)) return value.structuredContent;
  const blocks = Array.isArray(value.content) ? value.content : [];
  for (const block of blocks) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
    try {
      const parsed: unknown = JSON.parse(block.text);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Keep scanning bounded text blocks; some MCP hosts add a human summary.
    }
  }
  throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory did not return machine-readable metadata.", "CODEBASE_MEMORY_RESPONSE_NOT_JSON");
}

function parseIndexStatus(value: JsonRecord): ProviderStatus {
  const git = isRecord(value.git) ? value.git : null;
  const notIndexed = isRecord(value.not_indexed) ? value.not_indexed : null;
  const parseUnusable = isRecord(value.parse_unusable) ? value.parse_unusable : null;
  const parsePartial = isRecord(value.parse_partial) ? value.parse_partial : null;
  const worktreeRoot = git ? readString(git.worktree_root) : null;
  const canonicalRoot = git ? readString(git.canonical_root) : null;
  const excludedFileCount = readNumber(notIndexed?.files_count);
  const excludedDirectoryCount = readNumber(notIndexed?.dirs_count);
  const parseUnusableSourceCount = readNumber(parseUnusable?.count);
  const parsePartialSourceCount = readNumber(parsePartial?.count);
  const result: ProviderStatus = {
    project: readString(value.project) ?? "",
    status: readString(value.status) ?? "unknown",
    rootPath: readString(value.root_path) ?? "",
    indexedAt: readString(value.indexed_at) ?? "",
    git: {
      isGit: git?.is_git === true,
      isWorktree: git?.is_worktree === true,
      worktreeRoot: worktreeRoot ?? "",
      canonicalRoot: canonicalRoot ?? "",
      branch: git ? readString(git.branch) ?? "" : "",
      headSha: git ? readString(git.head_sha) ?? "" : "",
    },
    excludedSourceCount: (excludedFileCount ?? 0) + (excludedDirectoryCount ?? 0),
    parseUnusableSourceCount: parseUnusableSourceCount ?? 0,
    parsePartialSourceCount: parsePartialSourceCount ?? 0,
  };
  const hasRepositoryBinding = result.git.isWorktree ? result.git.worktreeRoot.length > 0 : result.git.canonicalRoot.length > 0;
  if (!result.project || !result.rootPath || !result.indexedAt || !result.git.isGit || !hasRepositoryBinding || !result.git.branch || !result.git.headSha || excludedFileCount === null || excludedDirectoryCount === null || parseUnusableSourceCount === null || parsePartialSourceCount === null) {
    throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory status is missing project, worktree, branch, or HEAD identity.", "CODEBASE_MEMORY_STATUS_METADATA_INCOMPLETE");
  }
  return result;
}

function parseCoverageMetadata(value: JsonRecord, projectId: string): { generation: string; recordedAt: string; coverageVersion: number; complete: boolean } {
  const metadata = isRecord(value.metadata) ? value.metadata : null;
  if (value.project !== projectId || !metadata) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory coverage metadata is not bound to the requested project.", "CODEBASE_MEMORY_COVERAGE_BINDING_MISSING");
  const generation = readString(metadata.generation);
  const recordedAt = readString(metadata.recorded_at);
  const coverageVersion = readNumber(metadata.coverage_version);
  const complete = metadata.hash_records_complete === true && metadata.recording_status === "complete" && metadata.generation_matches === true;
  if (!generation || !recordedAt || coverageVersion === null) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory did not expose complete index generation metadata.", "CODEBASE_MEMORY_COVERAGE_GENERATION_METADATA_MISSING");
  return { generation, recordedAt, coverageVersion, complete };
}

function sha256Fingerprint(rows: readonly { relPath: string; sha256: string; size: number }[]): string {
  const hash = createHash("sha256");
  hash.update("planloop-structural-graph-sha256-path-content-v1\n");
  for (const row of [...rows].sort((left, right) => left.relPath < right.relPath ? -1 : left.relPath > right.relPath ? 1 : 0)) {
    hash.update(row.relPath, "utf8");
    hash.update("\0");
    hash.update(row.sha256, "ascii");
    hash.update("\0");
    hash.update(String(row.size), "ascii");
    hash.update("\n");
  }
  return hash.digest("hex");
}

function generationId(input: { provider: StructuralGraphProviderIdentity; projectId: string; indexedAt: string; coverageRecordedAt: string; coverageVersion: number; sourceRevision: string; sourceFingerprint: string; scope: "PROJECT_INDEXED_SOURCE_SET" | "QUERY_RESULT_SOURCE_SET" }): string {
  return createHash("sha256")
    .update([input.provider.providerId, input.provider.providerVersion, input.projectId, input.indexedAt, input.coverageRecordedAt, String(input.coverageVersion), input.sourceRevision, input.scope, input.sourceFingerprint].join("\0"))
    .digest("hex");
}

function symbolKind(label: string): StructuralGraphSymbolKind {
  const normalized = label.toUpperCase();
  if (normalized === "MODULE" || normalized === "NAMESPACE" || normalized === "CLASS" || normalized === "INTERFACE" || normalized === "FUNCTION" || normalized === "METHOD" || normalized === "VARIABLE" || normalized === "TYPE") return normalized;
  if (normalized === "FIELD" || normalized === "PROPERTY") return "PROPERTY";
  return "UNKNOWN";
}

function parseSearchRows(value: JsonRecord): Array<{ qn: string; label: string; file: string; startLine: number; endLine: number | null }> {
  const cols = Array.isArray(value.cols) ? value.cols.filter((item): item is string => typeof item === "string") : [];
  const rows = Array.isArray(value.rows) ? value.rows : [];
  const indices = { qn: cols.indexOf("qn"), label: cols.indexOf("label"), file: cols.indexOf("file"), lines: cols.indexOf("lines") };
  if (Object.values(indices).some(index => index < 0)) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory search result is missing source locations.", "CODEBASE_MEMORY_QUERY_RESULT_METADATA_MISSING");
  const parsed: Array<{ qn: string; label: string; file: string; startLine: number; endLine: number | null }> = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const qn = readString(row[indices.qn]);
    const label = readString(row[indices.label]);
    const file = readString(row[indices.file]);
    const lines = readString(row[indices.lines]);
    if (!qn || !label || !file || !lines) continue;
    const range = /^(\d+)(?:-(\d+))?$/u.exec(lines);
    if (!range) continue;
    const startLine = Number(range[1]);
    const endLine = range[2] ? Number(range[2]) : null;
    if (!Number.isSafeInteger(startLine) || startLine < 1 || (endLine !== null && (!Number.isSafeInteger(endLine) || endLine < startLine))) continue;
    parsed.push({ qn, label, file: file.replaceAll("\\", "/"), startLine, endLine });
  }
  return parsed;
}

function unavailable<T>(identity: StructuralGraphProviderIdentity, projectId: string, reason: StructuralGraphUnavailableReason, generationIdValue: string | null = null, retryable = true, diagnosticCode?: StructuralGraphDiagnosticCode, diagnosticPhase?: StructuralGraphDiagnosticPhase): StructuralGraphResult<T> {
  return { state: "UNAVAILABLE", provider: identity, projectId, generationId: generationIdValue, reason, retryable, ...(diagnosticCode ? { diagnosticCode } : {}), ...(diagnosticPhase ? { diagnosticPhase } : {}), advisoryOnly: true };
}

async function defaultClientFactory(input: { executablePath: string; rootPath: string; cacheDirectory: string }): Promise<CodebaseMemoryClientSession> {
  const client = new Client({ name: "planloop-8787-codebase-memory-adapter", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: input.executablePath,
    args: [],
    env: {
      HOME: os.homedir(),
      PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
      CBM_ALLOWED_ROOT: input.rootPath,
      CBM_CACHE_DIR: input.cacheDirectory,
    },
    stderr: "ignore",
  });
  await client.connect(transport);
  const server = client.getServerVersion();
  if (!server?.name.toLowerCase().includes("codebase-memory") || !server.version) {
    await client.close().catch(() => undefined);
    throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", false, "The stdio provider did not identify itself as Codebase Memory.", "CODEBASE_MEMORY_PROVIDER_IDENTITY_MISSING");
  }
  return {
    serverName: server.name,
    serverVersion: server.version,
    async listTools() {
      const result = await client.listTools();
      return result.tools.map(tool => tool.name);
    },
    async callTool(name, args) {
      return client.callTool({ name, arguments: args });
    },
    close: () => client.close(),
  };
}

async function readIndexDb(input: { cacheDirectory: string; projectId: string; sourcePaths: readonly string[] }): Promise<CodebaseIndexReadback> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u.test(input.projectId)) throw new CodebaseMemoryProviderError("PROJECT_BINDING_AMBIGUOUS", false, "The provider project identifier is not a safe local index key.");
  const cacheRoot = await fs.realpath(input.cacheDirectory).catch(() => null);
  if (!cacheRoot) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The Codebase Memory cache root is unavailable.", "CODEBASE_MEMORY_CACHE_ROOT_UNAVAILABLE");
  const databasePath = path.join(cacheRoot, `${input.projectId}.db`);
  const resolvedDatabasePath = await fs.realpath(databasePath).catch(() => null);
  if (!resolvedDatabasePath || path.dirname(resolvedDatabasePath) !== cacheRoot) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The exact Codebase Memory project database is unavailable inside its configured cache.", "CODEBASE_MEMORY_PROJECT_DATABASE_UNAVAILABLE");
  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", false, "This Node runtime does not provide readonly SQLite metadata access.", "CODEBASE_MEMORY_NODE_SQLITE_UNAVAILABLE");
  }
  let database: InstanceType<typeof DatabaseSync>;
  try {
    database = new DatabaseSync(resolvedDatabasePath, { readOnly: true, timeout: 1000 });
  } catch {
    throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The exact Codebase Memory project database could not be opened read-only.", "CODEBASE_MEMORY_INDEX_DATABASE_OPEN_FAILED");
  }
  try {
    const coverageColumns = database.prepare("PRAGMA table_info(index_coverage_meta)").all() as Array<{ name?: unknown }>;
    const fileColumns = database.prepare("PRAGMA table_info(file_hashes)").all() as Array<{ name?: unknown }>;
    const hasCoverageColumns = new Set(coverageColumns.map(row => row.name).filter((name): name is string => typeof name === "string"));
    const hasFileColumns = new Set(fileColumns.map(row => row.name).filter((name): name is string => typeof name === "string"));
    if (!["project", "generation", "recorded_at", "coverage_version", "recording_status", "hash_records_complete"].every(name => hasCoverageColumns.has(name)) || !["project", "rel_path", "sha256", "size"].every(name => hasFileColumns.has(name))) {
      throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", false, "The Codebase Memory index schema does not expose the verified hash and generation fields.", "CODEBASE_MEMORY_INDEX_SCHEMA_INCOMPLETE");
    }
    const meta = database.prepare("SELECT generation, recorded_at, coverage_version, index_mode, recording_status, hash_records_complete FROM index_coverage_meta WHERE project = ?").get(input.projectId) as { generation?: unknown; recorded_at?: unknown; coverage_version?: unknown; index_mode?: unknown; recording_status?: unknown; hash_records_complete?: unknown } | undefined;
    const generation = readString(meta?.generation);
    const recordedAt = readString(meta?.recorded_at);
    const coverageVersion = readNumber(meta?.coverage_version);
    const indexMode = readString(meta?.index_mode);
    const recordingStatus = readString(meta?.recording_status);
    if (!generation || !recordedAt || coverageVersion === null || !indexMode || !recordingStatus) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The Codebase Memory project has no complete generation record.", "CODEBASE_MEMORY_INDEX_GENERATION_RECORD_INCOMPLETE");
    // Do not select mtime_ns: Codebase Memory stores it as a 64-bit integer,
    // which can exceed JavaScript's safe Number range. Content hashes and
    // byte sizes are sufficient for the adapter's source fingerprint.
    const statement = database.prepare("SELECT rel_path, sha256, size FROM file_hashes WHERE project = ? AND rel_path = ?");
    const fileHashes: FileHashRow[] = [];
    for (const sourcePath of new Set(input.sourcePaths)) {
      const row = statement.get(input.projectId, sourcePath) as { rel_path?: unknown; sha256?: unknown; size?: unknown } | undefined;
      if (!row || row.rel_path !== sourcePath || typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(row.sha256) || typeof row.size !== "number" || row.size < 0) {
        throw new CodebaseMemoryProviderError("PROJECT_NOT_INDEXED", false, "A requested source path is not present in this exact Codebase Memory index.");
      }
      fileHashes.push({ rel_path: row.rel_path, sha256: row.sha256, size: row.size });
    }
    return { generation, recordedAt, coverageVersion, indexMode, recordingStatus, hashRecordsComplete: meta?.hash_records_complete === 1 || meta?.hash_records_complete === true, fileHashes };
  } finally {
    database.close();
  }
}

function coverageFromStatus(status: ProviderStatus, sourceCount: number, wasTruncated = false): StructuralGraphCoverage {
  const excludedSourceCount = status.excludedSourceCount;
  const parseUnusableSourceCount = status.parseUnusableSourceCount;
  const parsePartialSourceCount = status.parsePartialSourceCount;
  return {
    completeness: excludedSourceCount === 0 && parseUnusableSourceCount === 0 && parsePartialSourceCount === 0 && !wasTruncated ? "COMPLETE" : "PARTIAL",
    indexedSourceCount: sourceCount,
    excludedSourceCount,
    parseUnusableSourceCount,
    parsePartialSourceCount,
  };
}

export class CodebaseMemoryStructuralGraphProvider implements StructuralGraphProvider {
  readonly contractVersion = STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION;
  readonly identity: StructuralGraphProviderIdentity;

  constructor(
    private readonly session: CodebaseMemoryClientSession,
    private readonly options: ResolvedCodebaseMemoryStructuralGraphProviderOptions,
  ) {
    this.identity = { providerId: session.serverName, providerVersion: session.serverVersion };
  }

  async close(): Promise<void> {
    await this.session.close();
  }

  private async callJsonTool(name: string, args: JsonRecord): Promise<JsonRecord> {
    return parseTextObject(await this.session.callTool(name, args));
  }

  private async readStatus(): Promise<ProviderStatus> {
    const value = await this.callJsonTool("index_status", { project: this.options.projectId, diagnostics: "none", verbose: true, format: "json" });
    const status = parseIndexStatus(value);
    if (status.project !== this.options.projectId || status.rootPath !== this.options.rootPath) throw new CodebaseMemoryProviderError("PROJECT_NOT_INDEXED", false, "Codebase Memory is bound to a different repository or worktree.");
    if (status.git.isWorktree && status.git.worktreeRoot !== this.options.rootPath) throw new CodebaseMemoryProviderError("PROJECT_NOT_INDEXED", false, "Codebase Memory worktree identity does not match the authorized root.");
    if (!status.git.isWorktree && status.git.canonicalRoot !== this.options.rootPath) throw new CodebaseMemoryProviderError("PROJECT_NOT_INDEXED", false, "Codebase Memory repository identity does not match the authorized root.");
    if (status.status !== "ready") throw new CodebaseMemoryProviderError("GENERATION_UNAVAILABLE", true, "The Codebase Memory index is not ready.");
    return status;
  }

  private async readScopedIndexState(sourcePaths: readonly string[]): Promise<ScopedIndexState> {
    if (sourcePaths.length === 0 || sourcePaths.length > MAX_SOURCE_PATHS || sourcePaths.some(sourcePath => sourcePath.includes("\\") || path.posix.isAbsolute(sourcePath) || sourcePath.split("/").some(segment => segment === ".." || segment === "." || segment === ""))) {
      throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "Structural graph queries require a bounded set of repository-relative source paths.");
    }
    const resolvedSources = new Map<string, ResolvedPath>();
    for (const sourcePath of sourcePaths) {
      if (this.options.isDeniedPath(sourcePath)) throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "The requested graph source scope intersects a path denied by the local readonly policy.");
      const resolved = await this.options.resolveSource(sourcePath);
      if (resolved.realPath !== path.resolve(this.options.rootPath, sourcePath)) throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "A requested graph source is not the exact authorized file path.");
      resolvedSources.set(sourcePath, resolved);
    }
    const statusBefore = await this.readStatus();
    const coverageValue = await this.callJsonTool("check_index_coverage", { project: this.options.projectId, paths: sourcePaths, diagnostics: "summary", format: "json", path_limit: sourcePaths.length });
    const coverageMetadata = parseCoverageMetadata(coverageValue, this.options.projectId);
    if (!coverageMetadata.complete) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory cannot prove complete hash coverage for this index generation.", "CODEBASE_MEMORY_COVERAGE_HASH_FLAGS_INCOMPLETE");
    const pathRows = Array.isArray(coverageValue.paths) ? coverageValue.paths : [];
    for (const sourcePath of sourcePaths) {
      const row = pathRows.find((item: unknown) => isRecord(item) && (item.requested_path === sourcePath || item.path === sourcePath));
      if (!isRecord(row) || row.status === "excluded" || row.freshness === "not_tracked") throw new CodebaseMemoryProviderError("PROJECT_NOT_INDEXED", false, "A requested source path is excluded from the Codebase Memory index.");
    }
    if (coverageMetadata.generation !== statusBefore.indexedAt) throw new CodebaseMemoryProviderError("INDEX_GENERATION_CHANGED_DURING_QUERY", true, "Codebase Memory status and coverage metadata refer to different index generations.");

    const db = await (this.options.indexReader ?? readIndexDb)({ cacheDirectory: this.options.cacheDirectory, projectId: this.options.projectId, sourcePaths });
    if (!db.hashRecordsComplete || db.recordingStatus !== "complete" || db.generation !== coverageMetadata.generation || db.generation !== statusBefore.indexedAt || db.recordedAt !== coverageMetadata.recordedAt || db.coverageVersion !== coverageMetadata.coverageVersion) {
      throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "Codebase Memory index hashes are incomplete or bound to a different generation.", "CODEBASE_MEMORY_INDEX_METADATA_MISMATCH");
    }
    return { status: statusBefore, db, resolvedSources };
  }

  private async verifyLiveSourceFiles(state: ScopedIndexState): Promise<{ indexedSources: StructuralGraphIndexedSource[]; fingerprintRows: Array<{ relPath: string; sha256: string; size: number }> }> {
    const indexedSources: StructuralGraphIndexedSource[] = [];
    const fingerprintRows: Array<{ relPath: string; sha256: string; size: number }> = [];
    let totalBytes = 0;
    for (const row of state.db.fileHashes) {
      const relPath = row.rel_path;
      if (path.posix.isAbsolute(relPath) || relPath.split("/").some(segment => segment === ".." || segment === "")) throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "The Codebase Memory index contains an invalid relative source path.");
      if (this.options.isDeniedPath(relPath)) throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "The requested graph source scope intersects a path denied by the local readonly policy.");
      totalBytes += row.size;
      if (totalBytes > MAX_SOURCE_BYTES) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The requested graph source scope exceeds the bounded verification budget.");
      const resolved = state.resolvedSources.get(relPath);
      if (!resolved || resolved.realPath !== path.resolve(this.options.rootPath, relPath)) throw new CodebaseMemoryProviderError("PROVIDER_SCOPE_VIOLATION", false, "A Codebase Memory source path is outside the exact authorized worktree.");
      const live = await this.options.readSource(resolved);
      if (live.fullSourceContentDigest.toLowerCase() !== row.sha256 || live.byteLength !== row.size) throw new CodebaseMemoryProviderError("INDEX_SOURCE_PROVENANCE_UNPROVEN", true, "A live source digest differs from the Codebase Memory index.", "CODEBASE_MEMORY_LIVE_SOURCE_HASH_MISMATCH");
      fingerprintRows.push({ relPath, sha256: row.sha256, size: row.size });
      const sourceId = createHash("sha256").update(`${this.options.projectId}\0${relPath}`).digest("hex").slice(0, 32);
      indexedSources.push({ sourceId, sourcePath: relPath, sourceRevision: state.status.git.headSha, sourceFingerprint: row.sha256, indexedAt: state.db.recordedAt });
    }
    if (fingerprintRows.length !== state.resolvedSources.size) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The provider did not return a hash record for every requested source path.", "CODEBASE_MEMORY_HASH_COVERAGE_INCOMPLETE");
    return { indexedSources, fingerprintRows };
  }

  private async verifyScopedGeneration(sourcePaths: readonly string[]): Promise<VerifiedSnapshot> {
    const scopedState = await this.readScopedIndexState(sourcePaths);
    const statusBefore = scopedState.status;
    const db = scopedState.db;

    const gitBefore = await this.options.observeGit?.(this.options.rootPath, sourcePaths);
    const currentHead = gitBefore?.head ?? null;
    const currentBranch = gitBefore?.branch ?? null;
    const expectedWorktreePathDigest = createHash("sha256").update(this.options.rootPath, "utf8").digest("hex");
    if (!gitBefore) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The authorized live Git observer is unavailable.", "CODEBASE_MEMORY_GIT_OBSERVER_MISSING");
    if (gitBefore.rootPath !== this.options.rootPath) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The authorized live Git observer returned a different worktree root.", "CODEBASE_MEMORY_GIT_ROOT_PATH_MISMATCH");
    if (gitBefore.worktreeIdentityStatus !== "PROVEN") throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The authorized live Git observer could not prove the worktree identity.", "CODEBASE_MEMORY_GIT_WORKTREE_IDENTITY_UNPROVEN");
    if (gitBefore.worktreePathDigest !== expectedWorktreePathDigest) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The authorized live Git observer path digest does not match the bound worktree.", "CODEBASE_MEMORY_GIT_WORKTREE_PATH_DIGEST_MISMATCH");
    const failedPhase = gitBefore.gitPhaseTimings?.find(phase => phase.timeoutTriggered || phase.primaryOutcome !== "SUCCESS" || phase.semanticOutcome !== "RESOLVED");
    if (failedPhase) {
      const diagnosticCode: StructuralGraphDiagnosticCode = failedPhase.timeoutTriggered
        ? failedPhase.phase === "source_status" ? "CODEBASE_MEMORY_GIT_STATUS_SCAN_TIMEOUT"
          : failedPhase.phase === "source_index_paths" ? "CODEBASE_MEMORY_GIT_INDEX_SCAN_TIMEOUT"
            : "CODEBASE_MEMORY_GIT_IDENTITY_PROBE_TIMEOUT"
        : "CODEBASE_MEMORY_GIT_PHASE_FAILED";
      throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "A required scoped Git observation phase did not complete.", diagnosticCode, failedPhase.phase);
    }
    if (gitBefore.statusDigestScope !== "EXACT_SOURCE_PATH_SET" || !gitBefore.statusDigest) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The live Git observer did not produce an exact source-scope status digest.", "CODEBASE_MEMORY_GIT_STATUS_DIGEST_INCOMPLETE");
    if (currentHead === null || currentBranch === null) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The live Git observer did not provide both HEAD and branch identity.", "CODEBASE_MEMORY_GIT_HEAD_BRANCH_MISSING");
    const observedSourcePaths = new Set(gitBefore.observedSourcePaths);
    if (sourcePaths.some(sourcePath => !observedSourcePaths.has(sourcePath))) throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The authorized local Git observer did not report every requested source path.", "CODEBASE_MEMORY_GIT_SOURCE_PATH_UNOBSERVED");
    if (gitBefore.coherence !== "COHERENT") throw new CodebaseMemoryProviderError("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true, "The live Git observer did not produce a coherent worktree snapshot.", "CODEBASE_MEMORY_GIT_OBSERVATION_INCOHERENT");
    if (currentHead !== statusBefore.git.headSha || currentBranch !== statusBefore.git.branch) throw new CodebaseMemoryProviderError("INDEX_SOURCE_PROVENANCE_UNPROVEN", true, "The Codebase Memory index commit or branch differs from the live worktree.", "CODEBASE_MEMORY_INDEX_HEAD_BRANCH_MISMATCH");

    const { indexedSources, fingerprintRows } = await this.verifyLiveSourceFiles(scopedState);
    const sourceFingerprint = sha256Fingerprint(fingerprintRows);
    const generationValue: StructuralGraphGeneration = {
      generationId: generationId({ provider: this.identity, projectId: this.options.projectId, indexedAt: db.generation, coverageRecordedAt: db.recordedAt, coverageVersion: db.coverageVersion, sourceRevision: currentHead, sourceFingerprint, scope: "QUERY_RESULT_SOURCE_SET" }),
      sourceFingerprint,
      sourceFingerprintAlgorithm: "SHA256_PATH_CONTENT_V1",
      sourceFingerprintScope: "QUERY_RESULT_SOURCE_SET",
      sourceRevision: currentHead,
      generatedAt: db.generation,
      coverageRecordedAt: db.recordedAt,
      freshness: "FRESH",
    };
    const project: StructuralGraphProjectIdentity = {
      provider: this.identity,
      providerProjectId: this.options.projectId,
      sourceIdentity: this.options.rootPath,
    };
    const coverage = coverageFromStatus(statusBefore, fingerprintRows.length);

    return { project, status: statusBefore, generation: generationValue, indexedSources, coverage };
  }

  private unavailable<T>(projectId: string, reason: StructuralGraphUnavailableReason, generationIdValue: string | null = null, retryable = true, diagnosticCode?: StructuralGraphDiagnosticCode, diagnosticPhase?: StructuralGraphDiagnosticPhase): StructuralGraphResult<T> {
    return unavailable<T>(this.identity, projectId, reason, generationIdValue, retryable, diagnosticCode, diagnosticPhase);
  }

  async getProjectSnapshot(projectId: string, generationIdValue?: string): Promise<StructuralGraphResult<StructuralGraphProjectSnapshot>> {
    if (projectId !== this.options.projectId) return this.unavailable(projectId, "PROJECT_BINDING_AMBIGUOUS", null, false);
    try {
      const snapshot = await this.verifyScopedGeneration(this.options.sourcePaths);
      if (generationIdValue && generationIdValue !== snapshot.generation.generationId) return this.unavailable(projectId, "GENERATION_MISMATCH", generationIdValue, false);
      const value: StructuralGraphProjectSnapshot = {
        project: { provider: this.identity, providerProjectId: projectId, sourceIdentity: this.options.rootPath },
        generation: snapshot.generation,
        indexedSources: snapshot.indexedSources,
        coverage: snapshot.coverage,
      };
      return { state: "AVAILABLE", provider: this.identity, projectId, generation: snapshot.generation, indexedSources: snapshot.indexedSources, coverage: snapshot.coverage, advisoryOnly: true, value };
    } catch (error) {
      if (error instanceof CodebaseMemoryProviderError) return this.unavailable(projectId, error.reason, null, error.retryable, error.diagnosticCode, error.diagnosticPhase);
      return this.unavailable(projectId, "PROVIDER_UNAVAILABLE", null, true, "CODEBASE_MEMORY_UNEXPECTED_ERROR");
    }
  }

  async searchSymbols(input: StructuralGraphSymbolSearch): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>> {
    if (input.projectId !== this.options.projectId) return this.unavailable(input.projectId, "PROJECT_BINDING_AMBIGUOUS", null, false);
    if (!input.sourcePaths?.length || input.sourcePaths.length > MAX_SOURCE_PATHS) return this.unavailable(input.projectId, "PROVIDER_METADATA_GAP", null, false, "CODEBASE_MEMORY_QUERY_SCOPE_INVALID");
    const configuredPaths = new Set(this.options.sourcePaths);
    if (input.sourcePaths.some(sourcePath => !configuredPaths.has(sourcePath))) return this.unavailable(input.projectId, "PROVIDER_SCOPE_VIOLATION", null, false);
    try {
      const preQuerySnapshot = await this.verifyScopedGeneration(input.sourcePaths);
      const resultRows: Array<{ qn: string; label: string; file: string; startLine: number; endLine: number | null }> = [];
      let wasTruncated = false;
      for (const sourcePath of input.sourcePaths) {
        const value = await this.callJsonTool("search_graph", { project: input.projectId, query: input.query.slice(0, 512), file_pattern: sourcePath, limit: Math.max(1, Math.min(input.limit ?? 10, 20)), format: "json" });
        resultRows.push(...parseSearchRows(value).filter(row => row.file === sourcePath));
        wasTruncated ||= value.truncated === true || value.has_more === true;
      }
      const postSnapshot = await this.verifyScopedGeneration(input.sourcePaths);
      if (postSnapshot.generation.generationId !== preQuerySnapshot.generation.generationId || postSnapshot.status.git.headSha !== preQuerySnapshot.status.git.headSha || postSnapshot.status.git.branch !== preQuerySnapshot.status.git.branch || postSnapshot.status.git.worktreeRoot !== this.options.rootPath) {
        return this.unavailable(input.projectId, "INDEX_GENERATION_CHANGED_DURING_QUERY", null, true);
      }
      if (input.generationId && input.generationId !== postSnapshot.generation.generationId) return this.unavailable(input.projectId, "GENERATION_MISMATCH", input.generationId, false);
      const sourceIds = new Map(postSnapshot.indexedSources.map(source => [source.sourcePath, source.sourceId]));
      const symbols = resultRows.slice(0, 50).map(row => ({
        symbolId: row.qn,
        name: row.qn.split(".").at(-1) ?? row.qn,
        qualifiedName: row.qn,
        kind: symbolKind(row.label),
        location: { sourceId: sourceIds.get(row.file) ?? "", sourcePath: row.file, startLine: row.startLine, startColumn: null, endLine: row.endLine, endColumn: null },
      })).filter(symbol => symbol.location.sourceId.length > 0);
      const coverage = coverageFromStatus(postSnapshot.status, postSnapshot.indexedSources.length, wasTruncated || resultRows.length > 50);
      return { state: "AVAILABLE", provider: this.identity, projectId: input.projectId, generation: postSnapshot.generation, indexedSources: postSnapshot.indexedSources, coverage, advisoryOnly: true, value: symbols };
    } catch (error) {
      if (error instanceof CodebaseMemoryProviderError) return this.unavailable(input.projectId, error.reason, null, error.retryable, error.diagnosticCode, error.diagnosticPhase);
      return this.unavailable(input.projectId, "PROVIDER_UNAVAILABLE", null, true, "CODEBASE_MEMORY_UNEXPECTED_ERROR");
    }
  }

  async findDefinition(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<StructuralGraphLocation | null>> {
    const results = await this.searchSymbols({ ...input, query: input.symbolId });
    if (results.state === "UNAVAILABLE") return results;
    const exact = results.value.find(symbol => symbol.qualifiedName === input.symbolId);
    return { ...results, value: exact?.location ?? null };
  }

  async findReferences(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphLocation[]>> {
    return this.unavailable(input.projectId, "QUERY_UNAVAILABLE", input.generationId ?? null, false);
  }

  async findCallers(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>> {
    return this.unavailable(input.projectId, "QUERY_UNAVAILABLE", input.generationId ?? null, false);
  }

  async findCallees(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>> {
    return this.unavailable(input.projectId, "QUERY_UNAVAILABLE", input.generationId ?? null, false);
  }

  async findDependencyPath(input: StructuralGraphDependencyPathQuery): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[] | null>> {
    return this.unavailable(input.projectId, "QUERY_UNAVAILABLE", input.generationId ?? null, false);
  }

  async analyzeImpact(input: StructuralGraphImpactQuery): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>> {
    return this.unavailable(input.projectId, "QUERY_UNAVAILABLE", input.generationId ?? null, false);
  }

}

export async function withCodebaseMemoryStructuralGraphProvider<T>(
  options: CodebaseMemoryStructuralGraphProviderOptions,
  use: (provider: CodebaseMemoryStructuralGraphProvider) => Promise<T>,
): Promise<T> {
  const projectId = options.projectId ?? DEFAULT_CODEBASE_MEMORY_PROJECT_ID;
  const executablePath = options.executablePath ?? path.join(os.homedir(), ".local", "bin", CODEBASE_MEMORY_EXECUTABLE_NAME);
  const cacheDirectory = options.cacheDirectory ?? process.env.CBM_CACHE_DIR ?? path.join(os.homedir(), ".cache", "codebase-memory-mcp");
  const resolvedRoot = await fs.realpath(options.rootPath);
  const resolvedExecutable = options.clientFactory ? executablePath : await fs.realpath(executablePath).catch(() => null);
  if (!resolvedExecutable || (!options.clientFactory && path.basename(resolvedExecutable) !== CODEBASE_MEMORY_EXECUTABLE_NAME)) throw new CodebaseMemoryProviderError("PROVIDER_UNAVAILABLE", true, "The installed Codebase Memory stdio executable is unavailable.", "CODEBASE_MEMORY_EXECUTABLE_UNAVAILABLE");
  if (!options.clientFactory) {
    try {
      await fs.access(resolvedExecutable, fsConstants.X_OK);
    } catch {
      throw new CodebaseMemoryProviderError("PROVIDER_UNAVAILABLE", true, "The installed Codebase Memory stdio executable is not accessible.", "CODEBASE_MEMORY_EXECUTABLE_UNAVAILABLE");
    }
  }
  const resolvedCache = await fs.realpath(cacheDirectory).catch(() => null);
  if (!resolvedCache) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", true, "The configured Codebase Memory index cache is unavailable.", "CODEBASE_MEMORY_CACHE_ROOT_UNAVAILABLE");
  let session: CodebaseMemoryClientSession;
  try {
    session = options.clientFactory
      ? await options.clientFactory({ executablePath: resolvedExecutable, rootPath: resolvedRoot, cacheDirectory: resolvedCache })
      : await defaultClientFactory({ executablePath: resolvedExecutable, rootPath: resolvedRoot, cacheDirectory: resolvedCache });
  } catch {
    throw new CodebaseMemoryProviderError("PROVIDER_UNAVAILABLE", true, "The Codebase Memory readonly session could not be initialized.", "CODEBASE_MEMORY_SESSION_INITIALIZATION_FAILED");
  }
  try {
    let tools: readonly string[];
    try {
      tools = await session.listTools();
    } catch {
      throw new CodebaseMemoryProviderError("PROVIDER_UNAVAILABLE", true, "The Codebase Memory readonly tool surface could not be discovered.", "CODEBASE_MEMORY_TOOL_DISCOVERY_FAILED");
    }
    if (!["index_status", "check_index_coverage", "search_graph"].every(tool => tools.includes(tool))) throw new CodebaseMemoryProviderError("PROVIDER_METADATA_GAP", false, "The installed Codebase Memory provider is missing a required readonly tool.", "CODEBASE_MEMORY_REQUIRED_TOOL_MISSING");
    const resolvedOptions: ResolvedCodebaseMemoryStructuralGraphProviderOptions = { ...options, projectId, cacheDirectory: resolvedCache, rootPath: resolvedRoot };
    return await use(new CodebaseMemoryStructuralGraphProvider(session, resolvedOptions));
  } finally {
    await session.close().catch(() => undefined);
  }
}
