import * as z from "zod";
import { createHash } from "node:crypto";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { engineeringEvidenceApplicabilityDigest, reconcileEngineeringRealityGovernance, type AuthoritativeGoalRepoBindingReadback, type EngineeringEvidenceApplicabilityResult, type EngineeringIntentBootstrapContext, type EngineeringRealityGovernanceRuntimeInput, type FormalRuntimeObservation } from "@planloop/shared-contracts";
import type { StructuralGraphResult, StructuralGraphSymbol, StructuralGraphUnavailableReason } from "@planloop/shared-contracts";
import type { ControlPlaneClient, McpTraceContext } from "../controlPlaneClient.js";
import type { PolicyContext, RootPolicyContext } from "../policy.js";
import { normalizeRelativePath, PolicyError, readTextFile, requireRepositoryAlias, resolveScopedPath, scopePathForRepositoryAlias } from "../policy.js";
import { observeReadonlyGitSourceScope } from "../orchestrator/readonlyGitObservation.js";
import { CodebaseMemoryProviderError, withCodebaseMemoryStructuralGraphProvider, type CodebaseMemoryGitObservation, type CodebaseMemoryStructuralGraphProviderOptions } from "../semantic/codebaseMemoryStructuralGraphProvider.js";
import {
  LocalArtifactSemanticProvider,
  type EvidenceState,
} from "../semantic/localArtifactSemanticProvider.js";
import { projectEngineeringContextMatrix, type EngineeringContextContinuationObservation, type EngineeringContextEvidenceApplicabilityObservation } from "../semantic/engineeringContextMatrixProjection.js";
import { projectEngineeringGoalStateDelivery } from "../semantic/engineeringGoalStateDeliveryProjection.js";
import { PM_INTERACTIVE_SURFACE_URI } from "../apps/pmInteractiveSurface.js";
import { readGoogleAccountBinding, type GoogleAccountAuthorizationProjection } from "../googleAccountBinding.js";

function materialGateObservation(
  readback: AuthoritativeGoalRepoBindingReadback | null | undefined,
  bootstrap?: EngineeringIntentBootstrapContext,
) {
  if (readback?.goal.planloopDisposition === "BLOCKED_MATERIAL") return { status: "BLOCKED" as const, authoritative: true as const };
  // A request-correlated, Cloud-authoritative PM bootstrap explicitly carries
  // the unresolved material-decision list.  An empty validated list is a
  // positive NONE attestation; a non-empty list is a material gate.
  const materialDecisions = bootstrap?.unresolved?.materialDecisions;
  if (bootstrap?.provenance?.intent === "CLOUD_AUTHORITATIVE" && Array.isArray(materialDecisions)) {
    return materialDecisions.length > 0
      ? { status: "BLOCKED" as const, authoritative: true as const }
      : { status: "NONE" as const, authoritative: true as const };
  }
  return undefined;
}

const emptyInputSchema = z.object({
  repository_alias: z.string().optional(),
}).strict();
const structuralGraphQuerySchema = z.object({
  query: z.string().trim().min(1).max(512),
  source_paths: z.array(z.string().min(1).max(512)).min(1).max(20),
  limit: z.number().int().min(1).max(20).optional(),
}).strict();
const contextInputSchema = z.object({
  repository_alias: z.string().optional(),
  intent_id: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u).optional(),
  workspace_id: z.string().uuid().optional(),
  query: z.string().trim().min(1).max(512).optional().describe("Optional advisory Codebase Memory symbol query; pair with source_paths."),
  source_paths: z.array(z.string().min(1).max(512)).min(1).max(20).optional().describe("Exact repository-relative source files for the advisory Codebase Memory query."),
  limit: z.number().int().min(1).max(20).optional(),
  structural_graph_query: structuralGraphQuerySchema.optional().describe("Backward-compatible nested form of the scoped advisory Codebase Memory query."),
});
type StructuralGraphQueryInput = z.infer<typeof structuralGraphQuerySchema>;
const limitInputSchema = z.object({
  repository_alias: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();
const runInputSchema = z.object({
  repository_alias: z.string().optional(),
  run_id: z.string().min(1).max(80),
}).strict();
const sourceChangeInputSchema = z.object({
  repository_alias: z.string().optional(),
  baseline_head: z.string().min(1).max(256).optional(),
  comparison_ref: z.string().min(1).max(256).optional(),
}).strict();
const errorSchema = z.object({ code: z.string(), message: z.string() });
const envelopeSchema = z.object({
  tool: z.string(),
  root_label: z.string(),
  path_scope: z.string(),
  source: z.literal("local_artifact_only"),
  authority: z.literal("NOT_PROVEN"),
  truncated: z.boolean(),
  warnings: z.array(errorSchema),
  errors: z.array(errorSchema),
  data: z.unknown(),
});

type SemanticToolName =
  | "planloop_context_get"
  | "planloop_runs_list"
  | "planloop_run_get"
  | "planloop_review_packet_get"
  | "planloop_goal_state_get"
  | "planloop_project_state_get"
  | "planloop_implementation_gap_get"
  | "planloop_source_change_summary_get";

interface SemanticEnvelope {
  [key: string]: unknown;
  tool: SemanticToolName;
  root_label: string;
  path_scope: string;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
  truncated: boolean;
  warnings: Array<{ code: string; message: string }>;
  errors: Array<{ code: string; message: string }>;
  data: unknown;
}

function response(output: SemanticEnvelope, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
    structuredContent: output,
    ...(isError ? { isError: true } : {}),
  };
}

function errorEnvelope(error: unknown): { code: string; message: string } {
  if (error instanceof PolicyError) return { code: error.code, message: "The semantic request was rejected by the local readonly policy." };
  return {
    code: "SEMANTIC_PROVIDER_ERROR",
    message: "Semantic projection is unavailable.",
  };
}

const CODEBASE_MEMORY_CANDIDATE_ROOT_RELATIVE = "8787-compute-optimization/PlanLoop";
const CODEBASE_MEMORY_CANDIDATE_PROJECT_ID = "PlanLoop8787ComputeOptimization41b";

function unavailableStructuralGraph(reason: StructuralGraphUnavailableReason, retryable = false): StructuralGraphResult<readonly StructuralGraphSymbol[]> {
  return {
    state: "UNAVAILABLE",
    provider: { providerId: "codebase-memory-mcp", providerVersion: "UNKNOWN" },
    projectId: CODEBASE_MEMORY_CANDIDATE_PROJECT_ID,
    generationId: null,
    reason,
    retryable,
    advisoryOnly: true,
  };
}

async function codebaseMemoryAdvisory(
  context: PolicyContext,
  input: StructuralGraphQueryInput,
  dependencies: PlanloopSemanticRuntimeDependencies,
): Promise<{ source: "codebase-memory-mcp-local-index"; advisory_only: true; result: StructuralGraphResult<readonly StructuralGraphSymbol[]> }> {
  try {
    const worktreesRoot = context.rootByAlias.get("worktrees");
    if (!worktreesRoot) {
      return { source: "codebase-memory-mcp-local-index", advisory_only: true, result: unavailableStructuralGraph("LIVE_REPOSITORY_EVIDENCE_UNAVAILABLE", true) };
    }
    const candidateScopedPath = scopePathForRepositoryAlias(context, "worktrees", CODEBASE_MEMORY_CANDIDATE_ROOT_RELATIVE);
    const candidateRoot = await resolveScopedPath(context, candidateScopedPath);
    const expectedCandidateRoot = path.resolve(worktreesRoot.rootRealPath, CODEBASE_MEMORY_CANDIDATE_ROOT_RELATIVE);
    if (!candidateRoot.stat.isDirectory() || candidateRoot.realPath !== expectedCandidateRoot) {
      return { source: "codebase-memory-mcp-local-index", advisory_only: true, result: unavailableStructuralGraph("PROJECT_BINDING_AMBIGUOUS", false) };
    }
    const sourcePaths = [...new Set(input.source_paths.map(normalizeRelativePath))];
    if (sourcePaths.length === 0 || sourcePaths.length > 20 || sourcePaths.some(sourcePath => sourcePath === "." || /[\u0000\r\n]/u.test(sourcePath))) {
      return { source: "codebase-memory-mcp-local-index", advisory_only: true, result: unavailableStructuralGraph("PROVIDER_SCOPE_VIOLATION", false) };
    }
    const resolvedSources = new Map<string, Awaited<ReturnType<typeof resolveScopedPath>>>();
    for (const sourcePath of sourcePaths) {
      const rawScopedPath = scopePathForRepositoryAlias(context, "worktrees", `${CODEBASE_MEMORY_CANDIDATE_ROOT_RELATIVE}/${sourcePath}`);
      const resolved = await resolveScopedPath(context, rawScopedPath);
      const relative = path.relative(candidateRoot.realPath, resolved.realPath);
      if (!resolved.stat.isFile() || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return { source: "codebase-memory-mcp-local-index", advisory_only: true, result: unavailableStructuralGraph("PROVIDER_SCOPE_VIOLATION", false) };
      }
      resolvedSources.set(sourcePath, resolved);
    }

    const graphQuery = await withCodebaseMemoryStructuralGraphProvider({
          ...(dependencies.codebaseMemoryProviderTestOverrides ?? {}),
          rootPath: candidateRoot.realPath,
          projectId: CODEBASE_MEMORY_CANDIDATE_PROJECT_ID,
          sourcePaths,
          resolveSource: async sourcePath => {
            const resolved = resolvedSources.get(sourcePath);
            if (!resolved) throw new PolicyError("PROVIDER_SCOPE_VIOLATION", "The graph source is outside the selected worktree.");
            return resolved;
          },
          readSource: async resolved => {
            const value = await readTextFile(context, resolved, { deferReadObservation: true });
            return { byteLength: value.byteLength, fullSourceContentDigest: value.fullSourceContentDigest };
          },
          isDeniedPath: relativePath => context.denyMatchers.some(matcher => matcher.match(relativePath)),
          observeGit: async (rootPath, sourcePaths): Promise<CodebaseMemoryGitObservation> => {
            const observed = await observeReadonlyGitSourceScope({ rootPath, sourcePaths });
            return {
              rootPath: observed.rootPath,
              head: observed.head,
              branch: observed.branch,
              statusDigest: observed.statusDigest,
              statusDigestScope: observed.statusDigestScope,
              coherence: observed.observationCoherence,
              worktreeIdentityStatus: observed.worktreeIdentity.status,
              worktreePathDigest: observed.worktreeIdentity.pathDigest,
              observedSourcePaths: observed.observedSourcePaths,
            gitPhaseTimings: observed.gitPhaseTimings.map(phase => ({
              phase: phase.phase,
              primaryOutcome: phase.primaryOutcome,
              semanticOutcome: phase.semanticOutcome,
              timeoutTriggered: phase.timeoutTriggered,
            })),
            };
          },
        }, provider => provider.searchSymbols({
          projectId: CODEBASE_MEMORY_CANDIDATE_PROJECT_ID,
          query: input.query,
          sourcePaths,
          limit: input.limit ?? 10,
        }));
    return { source: "codebase-memory-mcp-local-index", advisory_only: true, result: graphQuery };
  } catch (error) {
    const reason: StructuralGraphUnavailableReason = error instanceof PolicyError
      ? "PROVIDER_SCOPE_VIOLATION"
      : error instanceof CodebaseMemoryProviderError ? error.reason : "PROVIDER_UNAVAILABLE";
    const diagnosticCode = error instanceof CodebaseMemoryProviderError ? error.diagnosticCode : error instanceof PolicyError ? undefined : "CODEBASE_MEMORY_UNEXPECTED_ERROR";
    const diagnosticPhase = error instanceof CodebaseMemoryProviderError ? error.diagnosticPhase : undefined;
    return {
      source: "codebase-memory-mcp-local-index",
      advisory_only: true,
      result: {
        ...unavailableStructuralGraph(reason, error instanceof CodebaseMemoryProviderError ? error.retryable : true),
        ...(diagnosticCode ? { diagnosticCode } : {}),
        ...(diagnosticPhase ? { diagnosticPhase } : {}),
      },
    };
  }
}

function providerFor(
  context: PolicyContext,
  root: RootPolicyContext,
  authoritativeGoalReadback: AuthoritativeGoalRepoBindingReadback | null | undefined = context.authoritativeGoalReadback,
): LocalArtifactSemanticProvider {
  return new LocalArtifactSemanticProvider({
    // Git/source observations cover the PlanLoop repository. Local semantic
    // artifacts belong to the nested MCP component and must not be looked up
    // relative to the repository root.
    repositoryRoot: root.rootRealPath,
    artifactRoot: path.join(root.rootRealPath, "components", "planloop-mcp"),
    ...(authoritativeGoalReadback ? { authoritativeGoalReadback } : {}),
    rootLabel: root.rootLabel,
    maxOutputBytes: context.config.maxStructuredContentBytes,
    maxItems: Math.min(context.config.maxSearchResults, 100),
  });
}

function correlatedGoalReadback(
  bootstrap: EngineeringIntentBootstrapContext,
  workspaceId: string,
  readback: AuthoritativeGoalRepoBindingReadback | undefined,
  authority?: PolicyContext["authority"],
): AuthoritativeGoalRepoBindingReadback | undefined {
  if (!readback || readback.authority !== "CLOUD_AUTHORITATIVE" || readback.source !== "cloud_control_plane") return undefined;
  if (!bootstrap || !bootstrap.goal || bootstrap.goal.authority !== "CLOUD_AUTHORITATIVE" || typeof bootstrap.goal.id !== "string" || bootstrap.goal.id.length === 0) return undefined;
  if (readback.binding.workspaceId !== workspaceId || readback.goal.goalId !== bootstrap.goal.id) return undefined;
  if (readback.goal.workspaceId !== workspaceId || readback.binding.goalId !== readback.goal.goalId || readback.binding.goalVersionId !== readback.goalVersion.goalVersionId) return undefined;
  if (authority && (readback.binding.workspaceId !== authority.workspaceId || readback.binding.repositoryId !== authority.repositoryId || readback.binding.sessionId !== authority.sessionId || (typeof authority.authorityRevision === "number" && readback.binding.authorityRevision !== authority.authorityRevision))) return undefined;
  return readback;
}

function continuationObservation(
  bootstrap: EngineeringIntentBootstrapContext,
  requestedWorkspaceId: string,
  expectedSessionId: string,
  requestedIntentId: string,
  expectedGoalId: string,
  readback: Record<string, unknown> | undefined,
  authorityRepositoryId: string | undefined,
): EngineeringContextContinuationObservation | undefined {
  if (!readback || readback.authority !== "CLOUD_AUTHORITATIVE" || readback.source !== "CLOUD_CONTROL_PLANE") return undefined;
  const identity = readback.identity;
  const goal = readback.goal;
  const repository = readback.repository;
  const reconciliation = readback.reconciliation;
  if (!identity || typeof identity !== "object" || Array.isArray(identity) || !goal || typeof goal !== "object" || Array.isArray(goal) || !repository || typeof repository !== "object" || Array.isArray(repository) || !reconciliation || typeof reconciliation !== "object" || Array.isArray(reconciliation)) return undefined;
  const identityRecord = identity as Record<string, unknown>;
  const goalRecord = goal as Record<string, unknown>;
  const repositoryRecord = repository as Record<string, unknown>;
  const reconciliationRecord = reconciliation as Record<string, unknown>;
  if (identityRecord.workspaceId !== requestedWorkspaceId || identityRecord.sessionId !== expectedSessionId || bootstrap.intent.id !== requestedIntentId || goalRecord.intentId !== requestedIntentId || goalRecord.goalId !== expectedGoalId) return undefined;
  if (!authorityRepositoryId || repositoryRecord.repositoryId !== authorityRepositoryId) return undefined;
  if (typeof goalRecord.goalId !== "string" || goalRecord.goalId.length === 0) return undefined;
  if (typeof reconciliationRecord.decision !== "string" || !["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED"].includes(reconciliationRecord.decision)) return undefined;
  if (typeof readback.observedAt !== "string" || typeof readback.contentDigest !== "string") return undefined;
  return {
    state: reconciliationRecord.decision as EngineeringContextContinuationObservation["state"],
    provenance: {
      sourceReference: "cloud_engineering_work_status_readback",
      sourceRevision: typeof identityRecord.authorityRevision === "number" ? identityRecord.authorityRevision : null,
      observedAt: readback.observedAt,
      payloadDigest: readback.contentDigest,
    },
  };
}

/**
 * Extract only the already-evaluated evidence applicability result from a
 * request-correlated work-status readback. The full identity checks remain in
 * continuationObservation; this helper additionally validates the evidence
 * shape and both digests so payload content alone can never become
 * applicability.
 */
function evidenceApplicabilityObservation(
  readback: Record<string, unknown> | undefined,
  continuation: EngineeringContextContinuationObservation | undefined,
): EngineeringContextEvidenceApplicabilityObservation | undefined {
  if (!readback || !continuation) return undefined;
  if (typeof readback.observedAt !== "string" || !Number.isFinite(Date.parse(readback.observedAt))) return undefined;
  if (typeof readback.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(readback.contentDigest)) return undefined;
  const { contentDigest: readbackDigest, ...readbackWithoutDigest } = readback;
  const expectedReadbackDigest = createHash("sha256").update(JSON.stringify(readbackWithoutDigest)).digest("hex");
  if (expectedReadbackDigest !== readbackDigest.toLowerCase()) return undefined;
  const evidence = readback.evidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return undefined;
  const value = evidence as Record<string, unknown>;
  if (!( ["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"] as readonly unknown[]).includes(value.applicability)) return undefined;
  if (!Array.isArray(value.reasons) || value.reasons.some(reason => typeof reason !== "string")) return undefined;
  if (typeof value.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(value.contentDigest)) return undefined;
  const result = {
    applicability: value.applicability,
    reasons: value.reasons,
    contentDigest: value.contentDigest.toLowerCase(),
  } as EngineeringEvidenceApplicabilityResult;
  try {
    if (engineeringEvidenceApplicabilityDigest(result) !== result.contentDigest) return undefined;
  } catch {
    return undefined;
  }
  const identity = readback.identity;
  const identityRecord = identity && typeof identity === "object" && !Array.isArray(identity)
    ? identity as Record<string, unknown>
    : undefined;
  const sourceRevision = identityRecord && typeof identityRecord.authorityRevision === "number" && Number.isInteger(identityRecord.authorityRevision) && identityRecord.authorityRevision > 0
    ? identityRecord.authorityRevision
    : null;
  return { result, sourceRevision, observedAt: readback.observedAt };
}

function resolvePlanloopSemanticRoot(context: PolicyContext, alias: string | undefined): RootPolicyContext {
  const normalized = requireRepositoryAlias(context, alias);
  const planloopRoot = context.rootByAlias.get("planloop") ?? (
    context.serverMode === "controlled_readonly" && context.repositoryAlias === "planloop" && context.roots.length === 1
      ? context.roots[0]
      : undefined
  );
  if (!planloopRoot || (planloopRoot.rootLabel !== "PLANLOOP" && planloopRoot.rootLabel !== "BOUND_REPOSITORY")) {
    throw new PolicyError("REPOSITORY_CONTEXT_REQUIRED", "Semantic tools require the canonical PlanLoop root.");
  }
  if (context.roots.length > 1 && normalized === undefined) {
    throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "An explicit PlanLoop repository alias is required for a multi-root request.");
  }
  if (normalized !== undefined && normalized !== "planloop") {
    throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "Semantic tools are restricted to the configured PlanLoop root.");
  }
  return planloopRoot;
}

function success(
  tool: SemanticToolName,
  rootLabel: string,
  data: unknown,
): SemanticEnvelope {
  return {
    tool,
    root_label: rootLabel,
    path_scope: "semantic",
    source: "local_artifact_only",
    authority: "NOT_PROVEN",
    truncated: false,
    warnings: [],
    errors: [],
    data,
  };
}

function failure(
  tool: SemanticToolName,
  rootLabel: string,
  error: unknown,
): SemanticEnvelope {
  return {
    tool,
    root_label: rootLabel,
    path_scope: "semantic",
    source: "local_artifact_only",
    authority: "NOT_PROVEN",
    truncated: false,
    warnings: [],
    errors: [errorEnvelope(error)],
    data: null,
  };
}

function clampData(value: unknown, budget: number, depth = 0): { value: unknown; truncated: boolean } {
  if (budget <= 0) return { value: null, truncated: true };
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") <= budget) return { value, truncated: false };
    let clipped = value;
    while (clipped.length > 0 && Buffer.byteLength(clipped, "utf8") > Math.max(0, budget - 3)) {
      clipped = clipped.slice(0, Math.max(0, clipped.length - 64));
    }
    return { value: `${clipped}…`, truncated: true };
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return { value, truncated: false };
  if (depth > 5) return { value: "[bounded]", truncated: true };
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    let truncated = false;
    for (const item of value) {
      const candidate = clampData(item, Math.max(64, Math.floor(budget / Math.max(1, result.length + 1))), depth + 1);
      const next = [...result, candidate.value];
      if (Buffer.byteLength(JSON.stringify(next), "utf8") > budget) {
        truncated = true;
        break;
      }
      result.push(candidate.value);
      truncated ||= candidate.truncated;
    }
    return { value: result, truncated };
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    let truncated = false;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const candidate = clampData(item, Math.max(64, Math.floor(budget / Math.max(1, Object.keys(result).length + 1))), depth + 1);
      const next = { ...result, [key]: candidate.value };
      if (Buffer.byteLength(JSON.stringify(next), "utf8") > budget) {
        truncated = true;
        break;
      }
      result[key] = candidate.value;
      truncated ||= candidate.truncated;
    }
    return { value: result, truncated };
  }
  return { value: "[bounded]", truncated: true };
}

function boundedData(provider: LocalArtifactSemanticProvider, data: unknown): { data: unknown; truncated: boolean } {
  const budget = Math.max(256, provider.maxOutputBytes - 1_024);
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, "utf8") <= budget) return { data, truncated: false };
  const clipped = clampData(data, budget);
  return { data: clipped.value, truncated: clipped.truncated };
}

async function invoke(
  context: PolicyContext,
  tool: SemanticToolName,
  alias: string | undefined,
  operation: (provider: LocalArtifactSemanticProvider) => Promise<unknown>,
) {
  let rootLabel = context.config.rootLabel;
  try {
    const root = resolvePlanloopSemanticRoot(context, alias);
    rootLabel = root.rootLabel;
    const provider = providerFor(context, root);
    const bounded = boundedData(provider, await operation(provider));
    return response({ ...success(tool, root.rootLabel, bounded.data), truncated: bounded.truncated, warnings: bounded.truncated ? [{ code: "truncated_output", message: "Semantic output was bounded to the configured limit." }] : [] });
  } catch (error) {
    return response(failure(tool, rootLabel, error), true);
  }
}

export interface PlanloopSemanticRuntimeDependencies {
  readonly controlPlaneClient?: ControlPlaneClient;
  readonly capabilityToken?: string;
  readonly traceContext?: McpTraceContext;
  /** Adapter-level stdio/hash fixtures for tests; provider scope and freshness checks still run. */
  readonly codebaseMemoryProviderTestOverrides?: Pick<CodebaseMemoryStructuralGraphProviderOptions, "cacheDirectory" | "executablePath" | "clientFactory" | "indexReader">;
  /** Optional bounded claim/lifecycle readbacks; absent inputs remain NOT_PROVEN. */
  readonly engineeringRealityGovernance?: EngineeringRealityGovernanceRuntimeInput;
  /** Optional authoritative runtime observations; omitted facts stay fail-closed. */
  readonly mcpRuntime?: {
    readonly formal?: FormalRuntimeObservation;
    readonly legacyDiagnostic?: FormalRuntimeObservation;
  };
}

function defaultMcpRuntimeObservation(context: PolicyContext): {
  formal: FormalRuntimeObservation;
  legacyDiagnostic: FormalRuntimeObservation;
} {
  const isManaged = context.config.port === 8888;
  return {
    formal: isManaged
      ? {
          port: 8888,
          present: true,
          health: "PASS",
          managedRuntime: context.config.controlledMode,
          pluginAuthMode: context.config.pluginMcpOAuth ? "human_bearer" : undefined,
          oauthIssuer: context.config.pluginMcpOAuth?.oauthIssuer,
        }
      : { port: 8888, present: false, health: "NOT_PROVEN" },
    legacyDiagnostic: context.config.port === 8787
      ? {
          port: 8787,
          present: true,
          health: "PASS",
          pluginAuthMode: context.config.localAuthMode ?? "NONE",
        }
      : { port: 8787, present: false, health: "NOT_PROVEN" },
  };
}

function engineeringRealityGovernanceProjection(
  input: EngineeringRealityGovernanceRuntimeInput | undefined,
) {
  return reconcileEngineeringRealityGovernance(input ?? {});
}

export function registerPlanloopSemanticTools(server: McpServer, context: PolicyContext, dependencies: PlanloopSemanticRuntimeDependencies = {}): void {
  server.registerTool(
    "planloop_context_get",
    {
      description: "Get bounded local PlanLoop semantic context or a request-scoped Cloud PM bootstrap. For a read-only Codebase Memory advisory, pass top-level query and source_paths; the nested structural_graph_query form remains compatible. Cloud PM data never grants execution permission.",
      inputSchema: contextInputSchema,
      outputSchema: envelopeSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ repository_alias, intent_id, workspace_id, structural_graph_query, query, source_paths, limit }) => {
      const topLevelQueryProvided = query !== undefined || source_paths !== undefined || limit !== undefined;
      if (topLevelQueryProvided && (query === undefined || source_paths === undefined || structural_graph_query !== undefined)) {
        return response(failure("planloop_context_get", context.config.rootLabel, new PolicyError("INVALID_ARGUMENT", "Provide query and source_paths together, using either the top-level or nested query form.")), true);
      }
      const resolvedStructuralGraphQuery = structural_graph_query ?? (topLevelQueryProvided
        ? { query: query!, source_paths: source_paths!, ...(limit !== undefined ? { limit } : {}) }
        : undefined);
      if (intent_id !== undefined || workspace_id !== undefined) {
        let rootLabel = context.config.rootLabel;
        if (!intent_id || !workspace_id || !context.authoritativePmBootstrap || context.authoritativePmBootstrap.intent.id !== intent_id) {
          return response(failure("planloop_context_get", rootLabel, new PolicyError("PM_BOOTSTRAP_UNAVAILABLE", "The request-scoped Cloud PM bootstrap is unavailable.")), true);
        }
        const codebaseMemoryAdvisoryResult = resolvedStructuralGraphQuery
          ? await codebaseMemoryAdvisory(context, resolvedStructuralGraphQuery, dependencies)
          : undefined;

        // The explicit PM bootstrap is request-scoped Cloud context.  Compose
        // it with a local matrix, but deliberately omit any ambient
        // authoritative Goal readback so an unrelated Goal cannot be mixed
        // into this request's identity.
        let engineeringContextMatrix: unknown = null;
        let engineeringGoalStateDelivery: unknown = null;
        let boundedCodebaseMemoryAdvisory: unknown = codebaseMemoryAdvisoryResult;
        let matrixTruncated = false;
        let matrixWarning: { code: string; message: string } | null = null;
        try {
          const root = resolvePlanloopSemanticRoot(context, repository_alias);
          rootLabel = root.rootLabel;
          const correlatedReadback = correlatedGoalReadback(
            context.authoritativePmBootstrap,
            workspace_id,
            context.authoritativeGoalReadback,
            context.authority,
          );
          // `null` is an intentional suppression sentinel: an uncorrelated
          // request must not fall back to an ambient Goal readback through a
          // default parameter.
          const provider = providerFor(context, root, correlatedReadback ?? null);
          let continuation: EngineeringContextContinuationObservation | undefined;
          // Request-scoped calls must explicitly mark evidence as
          // non-consumable until a fully correlated, digest-validated status
          // readback is available. This prevents a correlated Goal readback
          // from making local evidence appear reusable on fetch failure.
          let evidenceApplicability: EngineeringContextEvidenceApplicabilityObservation | null = null;
          if (correlatedReadback && dependencies.controlPlaneClient?.getEngineeringWorkStatus && dependencies.capabilityToken && context.authority?.sessionId && context.authority.workspaceId === workspace_id) {
            try {
              const statusReadback = await dependencies.controlPlaneClient.getEngineeringWorkStatus(dependencies.capabilityToken, {
                workspaceId: workspace_id,
                sessionId: context.authority.sessionId,
                intentId: intent_id,
                ...(context.authority.deviceId ? { deviceId: context.authority.deviceId } : {}),
              }, dependencies.traceContext);
              continuation = continuationObservation(
                context.authoritativePmBootstrap,
                workspace_id,
                context.authority.sessionId,
                intent_id,
                correlatedReadback.goal.goalId,
                statusReadback,
                context.authority.repositoryId,
              );
              evidenceApplicability = evidenceApplicabilityObservation(statusReadback, continuation) ?? null;
            } catch {
              continuation = undefined;
              evidenceApplicability = null;
            }
          }
          const matrix = await projectEngineeringContextMatrix(provider, {
            runtime: { mcpReachable: true, localEngineeringServiceAvailable: true },
            ...(continuation ? { continuation } : {}),
            evidenceApplicability,
            // Only the explicitly correlated PM request may consume a Goal /
            // repository binding readback. The projection remains readonly
            // and conservative without a bound-worktree attestation.
            goalWorktreeBinding: {
              readback: correlatedReadback ?? null,
              repositoryId: context.authority?.repositoryId ?? null,
              provenance: "COMPOSED",
            },
          });
          const delivery = projectEngineeringGoalStateDelivery(matrix, {
            materialGate: materialGateObservation(correlatedReadback, context.authoritativePmBootstrap),
            engineeringRealityGovernance: engineeringRealityGovernanceProjection(dependencies.engineeringRealityGovernance),
            mcpRuntime: dependencies.mcpRuntime ?? defaultMcpRuntimeObservation(context),
          });
          const bounded = boundedData(provider, {
            engineering_context_matrix: matrix,
            engineering_goal_state_delivery: delivery,
            ...(codebaseMemoryAdvisoryResult ? { codebase_memory_advisory: codebaseMemoryAdvisoryResult } : {}),
          });
          const boundedProjection = bounded.data as { engineering_context_matrix?: unknown; engineering_goal_state_delivery?: unknown; codebase_memory_advisory?: unknown } | null;
          engineeringContextMatrix = boundedProjection?.engineering_context_matrix ?? null;
          engineeringGoalStateDelivery = boundedProjection?.engineering_goal_state_delivery ?? null;
          boundedCodebaseMemoryAdvisory = boundedProjection?.codebase_memory_advisory;
          matrixTruncated = bounded.truncated;
        } catch {
          // A local projection problem must not erase an otherwise valid
          // request-scoped Cloud PM bootstrap.  Keep the matrix explicitly
          // null and report the local limitation without changing authority.
          matrixWarning = {
            code: "local_engineering_context_unavailable",
            message: "The local Engineering Context Matrix is unavailable for this request; the nested Cloud PM bootstrap remains available.",
          };
          if (codebaseMemoryAdvisoryResult) {
            const bounded = clampData(codebaseMemoryAdvisoryResult, Math.max(256, context.config.maxStructuredContentBytes - 1_024));
            boundedCodebaseMemoryAdvisory = bounded.value;
            matrixTruncated ||= bounded.truncated;
          }
        }

        const warnings = [
          {
            code: "cloud_pm_context_nested",
            message: "Cloud PM bootstrap is authoritative only inside the nested cloud_pm_context field; the MCP tool remains readonly and non-authoritative for execution.",
          },
          ...(matrixWarning ? [matrixWarning] : []),
          ...(codebaseMemoryAdvisoryResult?.result.state === "UNAVAILABLE" ? [{ code: codebaseMemoryAdvisoryResult.result.reason, message: "The local Codebase Memory graph is unavailable for this scoped request; continue with live readonly file tools." }] : []),
          ...(matrixTruncated ? [{ code: "truncated_output", message: "Semantic output was bounded to the configured limit." }] : []),
        ];
        return response({
          ...success("planloop_context_get", rootLabel, {
            local_context: null,
            engineering_context_matrix: engineeringContextMatrix,
            engineering_goal_state_delivery: engineeringGoalStateDelivery,
            cloud_pm_context: context.authoritativePmBootstrap,
            ...(boundedCodebaseMemoryAdvisory ? { codebase_memory_advisory: boundedCodebaseMemoryAdvisory } : {}),
          }),
          root_label: rootLabel,
          truncated: matrixTruncated,
          warnings,
        });
      }
      return invoke(context, "planloop_context_get", repository_alias, async provider => {
        // Keep the delivery projection derived from the same Matrix value so
        // consumers cannot observe two independently sampled realities.
        const matrix = await projectEngineeringContextMatrix(provider, {
          runtime: { mcpReachable: true, localEngineeringServiceAvailable: true },
        });
        const googleAccountAuthorization: GoogleAccountAuthorizationProjection = await readGoogleAccountBinding(
          context.config.googleAccountBindingFile,
          context.authority?.workspaceId,
        );
        return {
          ...(await provider.context()),
          engineering_context_matrix: matrix,
          engineering_goal_state_delivery: projectEngineeringGoalStateDelivery(matrix, {
            materialGate: materialGateObservation(context.authoritativeGoalReadback),
            engineeringRealityGovernance: engineeringRealityGovernanceProjection(dependencies.engineeringRealityGovernance),
            mcpRuntime: dependencies.mcpRuntime ?? defaultMcpRuntimeObservation(context),
          }),
          google_account_authorization: googleAccountAuthorization,
          ...(resolvedStructuralGraphQuery ? { codebase_memory_advisory: await codebaseMemoryAdvisory(context, resolvedStructuralGraphQuery, dependencies) } : {}),
        };
      });
    },
  );

  server.registerTool(
    "planloop_runs_list",
    {
      description: "List bounded summaries of existing local PlanLoop orchestrator runs.",
      inputSchema: limitInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, limit }) => invoke(context, "planloop_runs_list", repository_alias, provider => provider.runsList(limit)),
  );

  server.registerTool(
    "planloop_run_get",
    {
      description: "Get one bounded local PlanLoop run summary and redacted boundary detail.",
      inputSchema: runInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, run_id }) => invoke(context, "planloop_run_get", repository_alias, async provider => {
      const result = await provider.runGet(run_id);
      if (!result) throw new PolicyError("RUN_NOT_FOUND", "The requested run artifact is unavailable.");
      return result;
    }),
  );

  server.registerTool(
    "planloop_review_packet_get",
    {
      description: "Get a bounded local PlanLoop review packet projection without authorizing execution or acceptance.",
      inputSchema: runInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, run_id }) => invoke(context, "planloop_review_packet_get", repository_alias, async provider => {
      const result = await provider.reviewPacketGet(run_id);
      if (!result) throw new PolicyError("REVIEW_PACKET_NOT_FOUND", "The requested review packet is unavailable.");
      return result;
    }),
  );

  server.registerTool(
    "planloop_goal_state_get",
    {
      description: "Project local artifacts into a fail-closed Goal state; it never synthesizes a Cloud Goal or binding.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias }) => invoke(context, "planloop_goal_state_get", repository_alias, provider => provider.goalState()),
  );

  server.registerTool(
    "planloop_project_state_get",
    {
      description: "Get bounded project state derived from local PlanLoop artifacts only.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
      _meta: {
        ui: { resourceUri: PM_INTERACTIVE_SURFACE_URI },
        "openai/outputTemplate": PM_INTERACTIVE_SURFACE_URI,
      },
    },
    async ({ repository_alias }) => invoke(context, "planloop_project_state_get", repository_alias, provider => provider.projectState()),
  );

  server.registerTool(
    "planloop_implementation_gap_get",
    {
      description: "Report an evidence-backed contract-to-runtime implementation gap map without inferring failure.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias }) => invoke(context, "planloop_implementation_gap_get", repository_alias, provider => provider.implementationGap()),
  );

  server.registerTool(
    "planloop_source_change_summary_get",
    {
      description: "Compare local repository state only when an explicit baseline and comparison ref are supplied.",
      inputSchema: sourceChangeInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, baseline_head, comparison_ref }) => invoke(
      context,
      "planloop_source_change_summary_get",
      repository_alias,
      provider => provider.sourceChangeSummary({ baselineHead: baseline_head, comparisonRef: comparison_ref }),
    ),
  );
}

export const semanticToolNames: readonly SemanticToolName[] = [
  "planloop_context_get",
  "planloop_runs_list",
  "planloop_run_get",
  "planloop_review_packet_get",
  "planloop_goal_state_get",
  "planloop_project_state_get",
  "planloop_implementation_gap_get",
  "planloop_source_change_summary_get",
];

export type { EvidenceState };
