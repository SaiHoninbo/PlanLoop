/** Provider-neutral, read-only advisory contract for indexed source structure. */
export const STRUCTURAL_GRAPH_PROVIDER_CONTRACT_VERSION = 1 as const;

export type StructuralGraphFreshness = "FRESH" | "STALE" | "UNKNOWN";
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
  sourceRevision: string | null;
  generatedAt: string;
  freshness: StructuralGraphFreshness;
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
}

export type StructuralGraphUnavailableReason =
  | "PROVIDER_UNAVAILABLE"
  | "PROJECT_NOT_INDEXED"
  | "GENERATION_UNAVAILABLE"
  | "GENERATION_MISMATCH"
  | "QUERY_UNAVAILABLE";

export type StructuralGraphResult<T> =
  | {
      state: "AVAILABLE";
      provider: StructuralGraphProviderIdentity;
      projectId: string;
      generation: StructuralGraphGeneration;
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
      advisoryOnly: true;
    };

export interface StructuralGraphQueryBase {
  projectId: string;
  generationId?: string;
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
