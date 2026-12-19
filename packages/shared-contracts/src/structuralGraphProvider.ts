/** Provider-neutral, read-only advisory contract for indexed source structure. */
export const STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION = 2 as const;

export type StructuralGraphFreshness = "FRESH" | "STALE" | "UNKNOWN";
export type StructuralGraphFingerprintAlgorithm = "SHA256_PATH_CONTENT_V1";
export type StructuralGraphFingerprintScope = "PROJECT_INDEXED_SOURCE_SET" | "QUERY_RESULT_SOURCE_SET";
export type StructuralGraphSymbolKind = "MODULE" | "NAMESPACE" | "CLASS" | "INTERFACE" | "FUNCTION" | "METHOD" | "PROPERTY" | "VARIABLE" | "TYPE" | "UNKNOWN";

export interface StructuralGraphProviderIdentity {
  providerId: string;
  providerVersion: string;
}

export interface StructuralGraphProjectIdentity {
  provider: StructuralGraphProviderIdentity;
  /** Stable identity supplied by the provider adapter, opaque to PlanLoop. */
  providerProjectId: string;
  /** Canonical repository/source identity, not a provider database key. */
  sourceIdentity: string;
}

export interface StructuralGraphIndexedSource {
  sourceId: string;
  sourcePath: string;
  sourceRevision: string | null;
  sourceFingerprint: string;
  indexedAt: string;
}

export interface StructuralGraphGeneration {
  generationId: string;
  sourceFingerprint: string;
  sourceFingerprintAlgorithm: StructuralGraphFingerprintAlgorithm;
  sourceFingerprintScope: StructuralGraphFingerprintScope;
  sourceRevision: string | null;
  generatedAt: string;
  /** Provider coverage record time/version used to distinguish refreshed records when indexed_at is stable. */
  coverageRecordedAt?: string;
  freshness: StructuralGraphFreshness;
}

export interface StructuralGraphCoverage {
  completeness: "COMPLETE" | "PARTIAL" | "UNKNOWN";
  indexedSourceCount: number;
  excludedSourceCount: number;
  parseUnusableSourceCount: number;
  /** Sources that parsed with recoverable errors; graph constructs may be missing. */
  parsePartialSourceCount?: number;
}

export interface StructuralGraphLocation {
  sourceId: string;
  sourcePath: string;
  startLine: number;
  startColumn: number | null;
  endLine: number | null;
  endColumn: number | null;
}

export interface StructuralGraphSymbol {
  symbolId: string;
  name: string;
  qualifiedName: string | null;
  kind: StructuralGraphSymbolKind;
  location: StructuralGraphLocation;
}

export interface StructuralGraphProjectSnapshot {
  project: StructuralGraphProjectIdentity;
  generation: StructuralGraphGeneration;
  indexedSources: readonly StructuralGraphIndexedSource[];
  coverage: StructuralGraphCoverage;
}

export type StructuralGraphUnavailableReason =
  | "PROVIDER_UNAVAILABLE"
  | "PROJECT_NOT_INDEXED"
  | "GENERATION_UNAVAILABLE"
  | "GENERATION_MISMATCH"
  | "QUERY_UNAVAILABLE"
  | "PROVIDER_METADATA_GAP"
  | "PROVIDER_SCOPE_VIOLATION"
  | "LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE"
  | "INDEX_SOURCE_PROVENANCE_UNPROVEN"
  | "INDEX_GENERATION_CHANGED_DURING_QUERY"
  | "PROJECT_BINDING_AMBIGUOUS";

/** Safe, non-sensitive stage codes for diagnosing unavailable advisory results. */
export type StructuralGraphDiagnosticCode =
  | "CODEBASE_MEMORY_RESPONSE_NOT_OBJECT"
  | "CODEBASE_MEMORY_RESPONSE_NOT_JSON"
  | "CODEBASE_MEMORY_STATUS_METADATA_INCOMPLETE"
  | "CODEBASE_MEMORY_COVERAGE_BINDING_MISSING"
  | "CODEBASE_MEMORY_COVERAGE_GENERATION_METADATA_MISSING"
  | "CODEBASE_MEMORY_COVERAGE_HASH_FLAGS_INCOMPLETE"
  | "CODEBASE_MEMORY_QUERY_RESULT_METADATA_MISSING"
  | "CODEBASE_MEMORY_PROVIDER_IDENTITY_MISSING"
  | "CODEBASE_MEMORY_CACHE_ROOT_UNAVAILABLE"
  | "CODEBASE_MEMORY_PROJECT_DATABASE_UNAVAILABLE"
  | "CODEBASE_MEMORY_NODE_SQLITE_UNAVAILABLE"
  | "CODEBASE_MEMORY_INDEX_SCHEMA_INCOMPLETE"
  | "CODEBASE_MEMORY_INDEX_GENERATION_RECORD_INCOMPLETE"
  | "CODEBASE_MEMORY_INDEX_DATABASE_OPEN_FAILED"
  | "CODEBASE_MEMORY_INDEX_METADATA_MISMATCH"
  | "CODEBASE_MEMORY_HASH_COVERAGE_INCOMPLETE"
  | "CODEBASE_MEMORY_QUERY_SCOPE_INVALID"
  | "CODEBASE_MEMORY_EXECUTABLE_UNAVAILABLE"
  | "CODEBASE_MEMORY_SESSION_INITIALIZATION_FAILED"
  | "CODEBASE_MEMORY_TOOL_DISCOVERY_FAILED"
  | "CODEBASE_MEMORY_REQUIRED_TOOL_MISSING"
  | "CODEBASE_MEMORY_UNEXPECTED_ERROR"
  | "CODEBASE_MEMORY_GIT_OBSERVER_MISSING"
  | "CODEBASE_MEMORY_GIT_ROOT_PATH_MISMATCH"
  | "CODEBASE_MEMORY_GIT_WORKTREE_PATH_DIGEST_MISMATCH"
  | "CODEBASE_MEMORY_GIT_WORKTREE_IDENTITY_UNPROVEN"
  | "CODEBASE_MEMORY_GIT_STATUS_DIGEST_INCOMPLETE"
  | "CODEBASE_MEMORY_GIT_HEAD_BRANCH_MISSING"
  | "CODEBASE_MEMORY_GIT_OBSERVATION_INCOHERENT"
  | "CODEBASE_MEMORY_GIT_STATUS_SCAN_TIMEOUT"
  | "CODEBASE_MEMORY_GIT_INDEX_SCAN_TIMEOUT"
  | "CODEBASE_MEMORY_GIT_IDENTITY_PROBE_TIMEOUT"
  | "CODEBASE_MEMORY_GIT_PHASE_FAILED"
  | "CODEBASE_MEMORY_GIT_SOURCE_PATH_UNOBSERVED"
  | "CODEBASE_MEMORY_INDEX_HEAD_BRANCH_MISMATCH"
  | "CODEBASE_MEMORY_LIVE_SOURCE_HASH_MISMATCH";

export type StructuralGraphDiagnosticPhase =
  | "git_worktree_check"
  | "git_top_level"
  | "branch"
  | "head_before"
  | "head_after"
  | "comparison_ref_before"
  | "comparison_ref_after"
  | "commit_relationship"
  | "source_status"
  | "source_index_paths";

export type StructuralGraphResult<T> =
  | {
      state: "AVAILABLE";
      provider: StructuralGraphProviderIdentity;
      projectId: string;
      generation: StructuralGraphGeneration;
      indexedSources: readonly StructuralGraphIndexedSource[];
      coverage: StructuralGraphCoverage;
      advisoryOnly: true;
      value: T;
    }
  | {
      state: "UNAVAILABLE";
      provider: StructuralGraphProviderIdentity;
      projectId: string;
      generationId: string | null;
      reason: StructuralGraphUnavailableReason;
      retryable: boolean;
      diagnosticCode?: StructuralGraphDiagnosticCode;
      diagnosticPhase?: StructuralGraphDiagnosticPhase;
      advisoryOnly: true;
    };

export interface StructuralGraphQueryBase {
  projectId: string;
  generationId?: string;
  /** Exact repository-relative source files used to scope this query. */
  sourcePaths?: readonly string[];
}

export interface StructuralGraphSymbolSearch extends StructuralGraphQueryBase {
  query: string;
  limit?: number;
}

export interface StructuralGraphSymbolLookup extends StructuralGraphQueryBase {
  symbolId: string;
}

export interface StructuralGraphDependencyPathQuery extends StructuralGraphQueryBase {
  fromSymbolId: string;
  toSymbolId: string;
  maxDepth?: number;
}

export interface StructuralGraphImpactQuery extends StructuralGraphQueryBase {
  symbolId: string;
  maxDepth?: number;
}

/**
 * This contract exposes only PlanLoop's graph advisory capabilities. It has
 * no write, admission, verification, or governance method by design.
 */
export interface StructuralGraphProvider {
  readonly contractVersion: typeof STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION;
  readonly identity: StructuralGraphProviderIdentity;
  getProjectSnapshot(projectId: string, generationId?: string): Promise<StructuralGraphResult<StructuralGraphProjectSnapshot>>;
  searchSymbols(input: StructuralGraphSymbolSearch): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>>;
  findDefinition(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<StructuralGraphLocation | null>>;
  findReferences(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphLocation[]>>;
  findCallers(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>>;
  findCallees(input: StructuralGraphSymbolLookup): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>>;
  findDependencyPath(input: StructuralGraphDependencyPathQuery): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[] | null>>;
  analyzeImpact(input: StructuralGraphImpactQuery): Promise<StructuralGraphResult<readonly StructuralGraphSymbol[]>>;
}
