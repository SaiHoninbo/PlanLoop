import { describe, expect, it } from "vitest";
import {
  STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION,
  type StructuralGraphDiagnosticCode,
  type StructuralGraphGeneration,
  type StructuralGraphProvider,
  type StructuralGraphResult,
  type StructuralGraphSymbol,
  type StructuralGraphUnavailableReason,
} from "../src/index.js";

const identity = { providerId: "fake-structural-graph", providerVersion: "1" } as const;
const generation: StructuralGraphGeneration = {
  generationId: "generation-1",
  sourceFingerprint: "a".repeat(64),
  sourceFingerprintAlgorithm: "SHA256_PATH_CONTENT_V1",
  sourceFingerprintScope: "PROJECT_INDEXED_SOURCE_SET",
  sourceRevision: "90cfd677300f91fbbfb3841cbfffc6c597e5af0a",
  generatedAt: "2026-09-28T00:00:00.000Z",
  freshness: "FRESH",
};
const source = { sourceId: "source-1", sourcePath: "src/service.ts", sourceRevision: generation.sourceRevision, sourceFingerprint: generation.sourceFingerprint, indexedAt: generation.generatedAt };
const symbol: StructuralGraphSymbol = {
  symbolId: "symbol-1",
  name: "runService",
  qualifiedName: "src.service.runService",
  kind: "FUNCTION",
  location: { sourceId: source.sourceId, sourcePath: source.sourcePath, startLine: 10, startColumn: 1, endLine: 18, endColumn: 1 },
};
const otherSymbol: StructuralGraphSymbol = { ...symbol, symbolId: "symbol-2", name: "loadContext", qualifiedName: "src.context.loadContext" };

function fakeProvider(options: { available?: boolean; generation?: StructuralGraphGeneration; unavailableReason?: StructuralGraphUnavailableReason } = {}): StructuralGraphProvider {
  const activeGeneration = options.generation ?? generation;
  const indexedSources = [source];
  const coverage = { completeness: "COMPLETE" as const, indexedSourceCount: 1, excludedSourceCount: 0, parseUnusableSourceCount: 0, parsePartialSourceCount: 0 };
  const snapshot = { project: { provider: identity, providerProjectId: "project-1", sourceIdentity: "repo:https://example.test/planloop" }, generation: activeGeneration, indexedSources, coverage };
  const result = <T>(projectId: string, value: T, requestedGenerationId?: string): StructuralGraphResult<T> => {
    if (options.available === false) return { state: "UNAVAILABLE", provider: identity, projectId, generationId: requestedGenerationId ?? null, reason: options.unavailableReason ?? "PROVIDER_UNAVAILABLE", retryable: true, advisoryOnly: true };
    if (requestedGenerationId && requestedGenerationId !== activeGeneration.generationId) return { state: "UNAVAILABLE", provider: identity, projectId, generationId: requestedGenerationId, reason: "GENERATION_MISMATCH", retryable: false, advisoryOnly: true };
    return { state: "AVAILABLE", provider: identity, projectId, generation: activeGeneration, indexedSources, coverage, advisoryOnly: true, value };
  };
  return {
    contractVersion: STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION,
    identity,
    getProjectSnapshot: async (projectId, generationId) => result(projectId, snapshot, generationId),
    searchSymbols: async ({ projectId, query, generationId }) => result(projectId, query.includes("run") ? [symbol] : [], generationId),
    findDefinition: async ({ projectId, symbolId, generationId }) => result(projectId, symbolId === symbol.symbolId ? symbol.location : null, generationId),
    findReferences: async ({ projectId, symbolId, generationId }) => result(projectId, symbolId === symbol.symbolId ? [symbol.location] : [], generationId),
    findCallers: async ({ projectId, symbolId, generationId }) => result(projectId, symbolId === symbol.symbolId ? [otherSymbol] : [], generationId),
    findCallees: async ({ projectId, symbolId, generationId }) => result(projectId, symbolId === symbol.symbolId ? [otherSymbol] : [], generationId),
    findDependencyPath: async ({ projectId, fromSymbolId, toSymbolId, generationId }) => result(projectId, fromSymbolId === symbol.symbolId && toSymbolId === otherSymbol.symbolId ? [symbol, otherSymbol] : null, generationId),
    analyzeImpact: async ({ projectId, symbolId, generationId }) => result(projectId, symbolId === symbol.symbolId ? [otherSymbol] : [], generationId),
  };
}

describe("provider-neutral structural graph contract", () => {
  it("allows safe stage diagnostics on unavailable advisory results", () => {
    const diagnosticCode: StructuralGraphDiagnosticCode = "CODEBASE_MEMORY_INDEX_METADATA_MISMATCH";
    const result: StructuralGraphResult<readonly StructuralGraphSymbol[]> = {
      state: "UNAVAILABLE",
      provider: identity,
      projectId: "planloop",
      generationId: null,
      reason: "PROVIDER_METADATA_GAP",
      retryable: true,
      diagnosticCode,
      advisoryOnly: true,
    };

    expect(result.diagnosticCode).toBe("CODEBASE_MEMORY_INDEX_METADATA_MISMATCH");
  });

  it("pins project, indexed source fingerprint, and generation identity", async () => {
    const provider = fakeProvider();
    const result = await provider.getProjectSnapshot("planloop", "generation-1");

    expect(result).toMatchObject({
      state: "AVAILABLE",
      provider: identity,
      generation: { generationId: "generation-1", sourceFingerprint: "a".repeat(64), freshness: "FRESH" },
      advisoryOnly: true,
      value: { project: { sourceIdentity: "repo:https://example.test/planloop" }, indexedSources: [{ sourcePath: "src/service.ts", sourceFingerprint: "a".repeat(64) }] },
      indexedSources: [{ sourcePath: "src/service.ts", sourceFingerprint: "a".repeat(64) }],
      coverage: { completeness: "COMPLETE", indexedSourceCount: 1, parsePartialSourceCount: 0 },
    });
  });

  it("supports all required lookup capabilities through the same advisory envelope", async () => {
    const provider = fakeProvider();
    const results = await Promise.all([
      provider.searchSymbols({ projectId: "planloop", query: "runService", generationId: "generation-1" }),
      provider.findDefinition({ projectId: "planloop", symbolId: "symbol-1", generationId: "generation-1" }),
      provider.findReferences({ projectId: "planloop", symbolId: "symbol-1", generationId: "generation-1" }),
      provider.findCallers({ projectId: "planloop", symbolId: "symbol-1", generationId: "generation-1" }),
      provider.findCallees({ projectId: "planloop", symbolId: "symbol-1", generationId: "generation-1" }),
      provider.findDependencyPath({ projectId: "planloop", fromSymbolId: "symbol-1", toSymbolId: "symbol-2", generationId: "generation-1" }),
      provider.analyzeImpact({ projectId: "planloop", symbolId: "symbol-1", generationId: "generation-1" }),
    ]);

    expect(results.every((result) => result.state === "AVAILABLE" && result.advisoryOnly)).toBe(true);
    expect(Object.keys(provider).sort()).toEqual([
      "analyzeImpact", "contractVersion", "findCallees", "findCallers", "findDefinition", "findDependencyPath", "findReferences", "getProjectSnapshot", "identity", "searchSymbols",
    ]);
  });

  it("does not silently serve a mismatched or unavailable generation", async () => {
    expect(await fakeProvider().searchSymbols({ projectId: "planloop", query: "run", generationId: "old-generation" }))
      .toMatchObject({ state: "UNAVAILABLE", reason: "GENERATION_MISMATCH", retryable: false, advisoryOnly: true });
    expect(await fakeProvider({ available: false }).getProjectSnapshot("planloop"))
      .toMatchObject({ state: "UNAVAILABLE", reason: "PROVIDER_UNAVAILABLE", retryable: true, advisoryOnly: true });
    expect(await fakeProvider({ available: false, unavailableReason: "PROVIDER_METADATA_GAP" }).getProjectSnapshot("planloop"))
      .toMatchObject({ state: "UNAVAILABLE", reason: "PROVIDER_METADATA_GAP", retryable: true, advisoryOnly: true });
  });
});
