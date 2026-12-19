import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CodebaseMemoryStructuralGraphProvider,
  type CodebaseMemoryClientSession,
  type CodebaseMemoryGitObservation,
  type CodebaseMemoryStructuralGraphProviderOptions,
} from "../src/semantic/codebaseMemoryStructuralGraphProvider.js";

const projectId = "PlanLoop8787ComputeOptimization41b";
const sourcePath = "packages/shared-contracts/src/structuralGraphProvider.ts";
const generation = "2026-12-18T14:24:27Z";
const head = "41b0419f41b4f61f11e827fa43364d187e281960";

function gitSnapshot(rootPath: string, overrides: Partial<CodebaseMemoryGitObservation> = {}): CodebaseMemoryGitObservation {
  return {
    rootPath,
    head,
    branch: "codex/8787-compute-optimization",
    statusDigest: createHash("sha256").update("").digest("hex"),
    statusDigestScope: "EXACT_SOURCE_PATH_SET",
    coherence: "COHERENT",
    worktreeIdentityStatus: "PROVEN",
    worktreePathDigest: createHash("sha256").update(rootPath, "utf8").digest("hex"),
    observedSourcePaths: [sourcePath],
    ...overrides,
  };
}

function fakeSession(
  rootPath: string,
  options: { headSha?: string; indexedAt?: string; searchRows?: unknown[][]; searchFile?: string; omitWorktreeRoot?: boolean; parsePartialCount?: number; recordedAt?: string; coverageVersion?: number; refreshDuringSearch?: boolean } = {},
): CodebaseMemoryClientSession & { calls: string[]; statusArgs: Array<Record<string, unknown>>; metadata: { recordedAt: string; coverageVersion: number } } {
  const calls: string[] = [];
  const statusArgs: Array<Record<string, unknown>> = [];
  const indexedAt = options.indexedAt ?? generation;
  const headSha = options.headSha ?? head;
  const metadata = { recordedAt: options.recordedAt ?? indexedAt, coverageVersion: options.coverageVersion ?? 9 };
  return {
    serverName: "codebase-memory-mcp",
    serverVersion: "0.12.1",
    calls,
    statusArgs,
    metadata,
    async listTools() { return ["index_status", "check_index_coverage", "search_graph"]; },
    async callTool(name, args) {
      calls.push(name);
      if (name === "index_status") {
        statusArgs.push(args);
        return { structuredContent: {
          project: projectId,
          status: "ready",
          root_path: rootPath,
          indexed_at: indexedAt,
          git: { is_git: true, is_worktree: true, root_exists: true, ...(options.omitWorktreeRoot ? {} : { worktree_root: rootPath }), canonical_root: "/repo/main", git_dir: "/repo/main/.git/worktrees/candidate", git_common_dir: "/repo/main/.git", branch: "codex/8787-compute-optimization", head_sha: headSha },
          not_indexed: { files_count: 0, dirs_count: 0 },
          parse_unusable: { count: 0 },
          parse_partial: { count: options.parsePartialCount ?? 0 },
        } };
      }
      if (name === "check_index_coverage") {
        const requested = Array.isArray(args.paths) ? args.paths as string[] : [];
        return { structuredContent: {
          project: projectId,
          signal: "best_effort",
          metadata: { generation: indexedAt, recorded_at: metadata.recordedAt, coverage_version: metadata.coverageVersion, index_mode: "moderate", recording_status: "complete", hash_records_complete: true, generation_matches: true },
          paths: requested.map(requested_path => ({ requested_path, path: requested_path, status: "no_recorded_issue", freshness: "metadata_match" })),
        } };
      }
      if (name === "search_graph") {
        if (options.refreshDuringSearch) metadata.recordedAt = `${metadata.recordedAt}-refreshed`;
        return { structuredContent: { cols: ["qn", "label", "file", "lines", "rank"], rows: options.searchRows ?? [["a.b.Provider", "Interface", options.searchFile ?? sourcePath, "1-4", 1]], truncated: false, has_more: false } };
      }
      return { isError: true, content: [{ type: "text", text: `unsupported ${name}` }] };
    },
    async close() {},
  };
}

async function fixture(options: { denied?: boolean; indexedHash?: string; searchFile?: string; parsePartialCount?: number; refreshDuringSearch?: boolean; indexMetadataMismatch?: boolean; gitObservation?: Partial<CodebaseMemoryGitObservation> } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cbm-structural-"));
  const absolute = path.join(root, sourcePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  const source = "export interface Provider { value: string }\n";
  await fs.writeFile(absolute, source, "utf8");
  const stat = await fs.stat(absolute);
  const digest = createHash("sha256").update(source).digest("hex");
  const session = fakeSession(root, { searchFile: options.searchFile ?? sourcePath, parsePartialCount: options.parsePartialCount, refreshDuringSearch: options.refreshDuringSearch });
  const providerOptions: CodebaseMemoryStructuralGraphProviderOptions = {
    rootPath: root,
    projectId,
    cacheDirectory: root,
    executablePath: path.join(root, "not-used-codebase-memory-mcp"),
    sourcePaths: [sourcePath],
    resolveSource: async relative => ({ alias: "candidate", rootLabel: "WORKTREES", absolutePath: absolute, realPath: absolute, relativePath: relative, stat }),
    readSource: async () => ({ fullSourceContentDigest: digest, byteLength: Buffer.byteLength(source) }),
    isDeniedPath: relative => options.denied === true && relative.endsWith(".ts"),
    observeGit: async () => gitSnapshot(root, options.gitObservation),
    clientFactory: undefined,
    indexReader: async ({ sourcePaths }) => ({
      generation,
      recordedAt: session.metadata.recordedAt,
      coverageVersion: session.metadata.coverageVersion,
      indexMode: "moderate",
      recordingStatus: options.indexMetadataMismatch ? "incomplete" : "complete",
      hashRecordsComplete: true,
      fileHashes: sourcePaths.map(rel_path => ({ rel_path, sha256: options.indexedHash ?? digest, size: Buffer.byteLength(source) })),
    }),
  };
  return { root, source, digest, stat, session, provider: new CodebaseMemoryStructuralGraphProvider(session, providerOptions) };
}

test("scoped symbol search returns a live-hash-bound advisory result", async () => {
  const value = await fixture();
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath], limit: 5 });
    assert.equal(result.state, "AVAILABLE");
    if (result.state !== "AVAILABLE") return;
    assert.equal(result.advisoryOnly, true);
    assert.equal(result.generation.sourceFingerprintScope, "QUERY_RESULT_SOURCE_SET");
    assert.equal(result.generation.sourceFingerprintAlgorithm, "SHA256_PATH_CONTENT_V1");
    assert.equal(result.indexedSources[0]?.sourcePath, sourcePath);
    assert.equal(result.value[0]?.qualifiedName, "a.b.Provider");
    assert.equal(JSON.stringify(result).includes(value.source), false);
    assert.ok(value.session.statusArgs.length >= 2);
    assert.ok(value.session.statusArgs.every(args => args.verbose === true && args.diagnostics === "none"));
    assert.deepEqual(value.session.calls, ["index_status", "check_index_coverage", "search_graph", "index_status", "check_index_coverage"]);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("a provider file hash mismatch fails closed", async () => {
  const value = await fixture({ indexedHash: "0".repeat(64) });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath] });
    assert.deepEqual(result, {
      state: "UNAVAILABLE",
      provider: { providerId: "codebase-memory-mcp", providerVersion: "0.12.1" },
      projectId,
      generationId: null,
      reason: "INDEX_SOURCE_PROVENANCE_UNPROVEN",
      retryable: true,
      diagnosticCode: "CODEBASE_MEMORY_LIVE_SOURCE_HASH_MISMATCH",
      advisoryOnly: true,
    });
    assert.equal(value.session.calls.includes("search_graph"), false);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("a denied source path never reaches the provider query", async () => {
  const value = await fixture({ denied: true });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath] });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "PROVIDER_SCOPE_VIOLATION");
    assert.equal(value.session.calls.includes("search_graph"), false);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("identifies the timed-out live Git phase without exposing local paths", async () => {
  const value = await fixture({ gitObservation: {
    coherence: "PARTIAL",
    statusDigest: null,
    statusDigestScope: "UNAVAILABLE",
    gitPhaseTimings: [{ phase: "source_status", primaryOutcome: "TIMED_OUT", semanticOutcome: "TIMED_OUT", timeoutTriggered: true }],
  } });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath] });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE");
    assert.equal(result.diagnosticCode, "CODEBASE_MEMORY_GIT_STATUS_SCAN_TIMEOUT");
    assert.equal(result.diagnosticPhase, "source_status");
    assert.equal(JSON.stringify(result).includes(value.root), false);
    assert.equal(value.session.calls.includes("search_graph"), false);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("missing explicit worktree identity metadata fails closed", async () => {
  const value = await fixture();
  const session = fakeSession(value.root, { omitWorktreeRoot: true });
  const provider = new CodebaseMemoryStructuralGraphProvider(session, {
    rootPath: value.root,
    projectId,
    cacheDirectory: value.root,
    executablePath: path.join(value.root, "not-used-codebase-memory-mcp"),
    sourcePaths: [sourcePath],
    resolveSource: async relative => ({ alias: "candidate", rootLabel: "WORKTREES", absolutePath: path.join(value.root, relative), realPath: path.join(value.root, relative), relativePath: relative, stat: value.stat }),
    readSource: async () => ({ fullSourceContentDigest: value.digest, byteLength: Buffer.byteLength(value.source) }),
    isDeniedPath: () => false,
    observeGit: async () => gitSnapshot(value.root),
    indexReader: async ({ sourcePaths }) => ({
      generation,
      recordedAt: generation,
      coverageVersion: 9,
      indexMode: "moderate",
      recordingStatus: "complete",
      hashRecordsComplete: true,
      fileHashes: sourcePaths.map(rel_path => ({ rel_path, sha256: value.digest, size: Buffer.byteLength(value.source) })),
    }),
  });
  try {
    const result = await provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath] });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "PROVIDER_METADATA_GAP");
    assert.equal(result.diagnosticCode, "CODEBASE_MEMORY_STATUS_METADATA_INCOMPLETE");
    assert.equal(session.calls.includes("search_graph"), false);
  } finally {
    await provider.close();
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("reports the index metadata mismatch stage without exposing local paths", async () => {
  const value = await fixture({ indexMetadataMismatch: true });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath] });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "PROVIDER_METADATA_GAP");
    assert.equal(result.diagnosticCode, "CODEBASE_MEMORY_INDEX_METADATA_MISMATCH");
    assert.equal(JSON.stringify(result).includes(value.root), false);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("a different project ID is rejected without querying Codebase Memory", async () => {
  const value = await fixture();
  try {
    const result = await value.provider.searchSymbols({ projectId: "PlanLoop", query: "Provider", sourcePaths: [sourcePath] });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "PROJECT_BINDING_AMBIGUOUS");
    assert.deepEqual(value.session.calls, []);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("recoverable parser errors keep graph coverage partial", async () => {
  const value = await fixture({ parsePartialCount: 1 });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath], limit: 5 });
    assert.equal(result.state, "AVAILABLE");
    if (result.state !== "AVAILABLE") return;
    assert.equal(result.coverage.completeness, "PARTIAL");
    assert.equal(result.coverage.parsePartialSourceCount, 1);
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});

test("a coverage record refreshed during graph search is rejected as a generation change", async () => {
  const value = await fixture({ refreshDuringSearch: true });
  try {
    const result = await value.provider.searchSymbols({ projectId, query: "Provider", sourcePaths: [sourcePath], limit: 5 });
    assert.equal(result.state, "UNAVAILABLE");
    if (result.state !== "UNAVAILABLE") return;
    assert.equal(result.reason, "INDEX_GENERATION_CHANGED_DURING_QUERY");
  } finally {
    await value.provider.close();
    await fs.rm(value.root, { recursive: true, force: true });
  }
});
