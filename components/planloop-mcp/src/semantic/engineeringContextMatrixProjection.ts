import {
  buildEngineeringContextMatrix,
  engineeringEvidenceApplicabilityDigest,
  projectGoalWorktreeBinding,
  type AuthoritativeGoalRepoBindingReadback,
  type GoalWorktreeBindingProjection,
  type GoalWorktreeBindingFreshness,
  type GoalWorktreeBindingProvenance,
  type WorktreeIdentityProjection,
  type EngineeringEvidenceApplicabilityResult,
  type EngineeringContextAuthoritySummary,
  type EngineeringContextDimension,
  type EngineeringContextEvidenceSummary,
  type EngineeringContextEnvironmentBinding,
  type EngineeringContextLifecyclePhase,
  type EngineeringContextMatrix,
  type EngineeringContextRepositoryReality,
  type EngineeringContextRuntimeDetails,
  type EngineeringContextRuntimeCapability,
  type EngineeringContextSourceProvenance,
  type EngineeringContextContinuationState,
  type EngineeringContextVisibility,
  type EngineeringContextWorkIdentity,
} from "@planloop/shared-contracts";
import type { CommandProjection, ReadonlyGitSnapshot } from "../orchestrator/readonlyGitObservation.js";
import { observeReadonlyGit } from "../orchestrator/readonlyGitObservation.js";
import type { LocalArtifactSemanticProvider } from "./localArtifactSemanticProvider.js";

const LOCAL_GIT_SOURCE = "local_readonly_git_observation";
const LOCAL_GAP_SOURCE = "local_artifact_implementation_gap";
const CLOUD_GOAL_SOURCE = "request_scoped_cloud_goal_readback";
const LOCAL_RUNTIME_SOURCE = "local_readonly_mcp_runtime";

export interface EngineeringContextRuntimeObservation {
  readonly mcpReachable?: boolean;
  readonly desktopInstalled?: boolean | null;
  readonly desktopRunning?: boolean | null;
  readonly providerChatBound?: boolean | null;
  readonly localEngineeringServiceAvailable?: boolean | null;
}

export interface EngineeringContextContinuationObservation {
  readonly state: EngineeringContextContinuationState;
  readonly provenance: EngineeringContextSourceProvenance;
}

/**
 * A request-correlated, already validated work-status evidence result. The
 * matrix only consumes this projection; it never treats the evidence result
 * as execution or Goal authority.
 */
export interface EngineeringContextEvidenceApplicabilityObservation {
  readonly result: Pick<EngineeringEvidenceApplicabilityResult, "applicability" | "reasons" | "contentDigest">;
  readonly sourceRevision?: string | number | null;
  readonly observedAt?: string | null;
}

/** Request-scoped, independently correlated Goal/repository/worktree evidence. */
export interface EngineeringContextGoalWorktreeBindingObservation {
  readonly readback?: AuthoritativeGoalRepoBindingReadback | null;
  /** Repository identity supplied by the already-authorized request context. */
  readonly repositoryId?: string | null;
  /** Independent attestation of the Goal-bound worktree identity, when present. */
  readonly boundWorktreeIdentity?: WorktreeIdentityProjection | null;
  readonly freshness?: GoalWorktreeBindingFreshness;
  readonly provenance?: GoalWorktreeBindingProvenance;
}

function scalar(result: CommandProjection): string | null {
  if (!result.semanticOutputUsable) return null;
  const value = result.stdout.toString("utf8").trim();
  if (!value || value.includes("\0") || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return value;
}

function safeHead(result: CommandProjection | undefined): string | null {
  const value = result ? scalar(result) : null;
  return value && /^[0-9a-f]{40}$/u.test(value) ? value : null;
}

function safeBranch(result: CommandProjection | undefined): string | null {
  const value = result ? scalar(result) : null;
  if (!value || value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/u.test(value)) return null;
  return /^[A-Za-z0-9._/-]{1,256}$/u.test(value) ? value : null;
}

function safeHeadValue(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{40}$/u.test(value.trim()) ? value.trim().toLowerCase() : null;
}

function safeBranchValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/u.test(trimmed)) return null;
  return /^[A-Za-z0-9._/-]{1,256}$/u.test(trimmed) ? trimmed : null;
}

function safeToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f\u007f]/u.test(trimmed)) return undefined;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/u.test(trimmed)) return undefined;
  return trimmed;
}

function provenance(
  sourceReference: string,
  sourceRevision: string | number | null,
  observedAt: string | null = null,
  payloadDigest: string | null = null,
): EngineeringContextSourceProvenance {
  return { sourceReference, sourceRevision, observedAt, payloadDigest };
}

function dimension<T>(
  status: EngineeringContextDimension<T>["status"],
  value: T | null,
  source: EngineeringContextSourceProvenance | null,
): EngineeringContextDimension<T> {
  return { status, value, provenance: source };
}

function notProven<T>(): EngineeringContextDimension<T> {
  return { status: "NOT_PROVEN", value: null, provenance: null };
}

function gitFacts(snapshot: ReadonlyGitSnapshot | null): {
  branch: string | null;
  head: string | null;
  fresh: boolean;
  source: EngineeringContextSourceProvenance | null;
} {
  if (!snapshot) return { branch: null, head: null, fresh: false, source: null };
  const branch = safeBranch(snapshot.branch);
  const head = safeHead(snapshot.headBefore);
  const fresh = snapshot.completeness === "COMPLETE"
    && snapshot.headStability === "STABLE"
    && snapshot.comparisonRefStability === "STABLE"
    && head !== null;
  return {
    branch,
    head,
    fresh,
    source: head ? provenance(LOCAL_GIT_SOURCE, head) : null,
  };
}

function visibilityDimension(snapshot: ReadonlyGitSnapshot | null, facts: ReturnType<typeof gitFacts>): EngineeringContextDimension<EngineeringContextVisibility> {
  if (facts.fresh && facts.source) return dimension("PROVEN", "FRESH_READ", facts.source);
  if (snapshot && (facts.branch || facts.head)) return dimension("PARTIAL", "PARTIAL_READ", facts.source ?? provenance(LOCAL_GIT_SOURCE, null));
  return dimension("UNAVAILABLE", "UNAVAILABLE", null);
}

function environmentDimension(facts: ReturnType<typeof gitFacts>): EngineeringContextDimension<EngineeringContextEnvironmentBinding> {
  if (!facts.branch && !facts.head) return notProven<EngineeringContextEnvironmentBinding>();
  const value: EngineeringContextEnvironmentBinding = {
    ...(facts.branch ? { branch: facts.branch } : {}),
    ...(facts.head ? { head: facts.head } : {}),
  };
  return dimension("PARTIAL", value, facts.source ?? provenance(LOCAL_GIT_SOURCE, null));
}

function workIdentityDimension(goal: Awaited<ReturnType<LocalArtifactSemanticProvider["goalState"]>>): EngineeringContextDimension<EngineeringContextWorkIdentity> {
  const readback = goal.authoritative_readback;
  if (goal.state !== "PROVEN" || !readback) return notProven<EngineeringContextWorkIdentity>();
  const goalId = safeToken(readback.goal_id);
  const goalVersionId = safeToken(readback.goal_version_id);
  const repositoryBindingId = safeToken(readback.binding_id);
  if (!goalId || !goalVersionId || !repositoryBindingId) return notProven<EngineeringContextWorkIdentity>();
  return dimension("PROVEN", { goalId, goalVersionId, repositoryBindingId }, provenance(
    CLOUD_GOAL_SOURCE,
    readback.authority_revision,
    readback.bound_at,
  ));
}

function lifecyclePhaseDimension(goal: Awaited<ReturnType<LocalArtifactSemanticProvider["goalState"]>>): EngineeringContextDimension<EngineeringContextLifecyclePhase> {
  const readback = goal.authoritative_readback;
  if (goal.state !== "PROVEN" || !readback || readback.provider_state === null) return notProven<EngineeringContextLifecyclePhase>();

  const source = provenance(CLOUD_GOAL_SOURCE, readback.authority_revision, readback.bound_at);
  if (readback.provider_state === "ACTIVE") return dimension("PROVEN", "EXECUTION", source);
  if (readback.provider_state === "COMPLETE") return dimension("PROVEN", "CLOSEOUT", source);
  if (readback.provider_state === "BLOCKED" && readback.planloop_disposition === "BLOCKED_MATERIAL") {
    return dimension("PROVEN", "CLOSEOUT", source);
  }
  return notProven<EngineeringContextLifecyclePhase>();
}

function authorityDimension(): EngineeringContextDimension<EngineeringContextAuthoritySummary> {
  return dimension("NOT_PROVEN", {
    pm: "NOT_PROVEN",
    goal: "NOT_PROVEN",
    writer: "NOT_PROVEN",
    reviewer: "NOT_PROVEN",
    runtime: "NOT_PROVEN",
    observedExecutionAuthorization: "NOT_PROVEN",
  }, null);
}

function validEvidenceApplicability(
  observation: EngineeringContextEvidenceApplicabilityObservation,
): boolean {
  const result = observation.result;
  if (!result || typeof result !== "object") return false;
  if (!["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"].includes(result.applicability)) return false;
  if (!Array.isArray(result.reasons) || result.reasons.some(reason => typeof reason !== "string")) return false;
  if (typeof result.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(result.contentDigest)) return false;
  try {
    return engineeringEvidenceApplicabilityDigest(result as EngineeringEvidenceApplicabilityResult) === result.contentDigest.toLowerCase();
  } catch {
    return false;
  }
}

function evidenceDimension(
  snapshot: ReadonlyGitSnapshot | null,
  facts: ReturnType<typeof gitFacts>,
  goal: Awaited<ReturnType<LocalArtifactSemanticProvider["goalState"]>>,
  gap: Awaited<ReturnType<LocalArtifactSemanticProvider["implementationGap"]>>,
  evidenceApplicability: EngineeringContextEvidenceApplicabilityObservation | null | undefined,
): EngineeringContextDimension<EngineeringContextEvidenceSummary> {
  const provenStages = gap.chain.filter(stage => stage.state === "PROVEN").length;
  const coverage: EngineeringContextEvidenceSummary["coverage"] = gap.chain.length > 0 && provenStages === gap.chain.length
    ? "COMPLETE"
    : provenStages > 0 ? "PARTIAL" : "NOT_PROVEN";
  const localValue: EngineeringContextEvidenceSummary = {
    provenance: goal.state === "PROVEN" ? "PROVEN" : facts.source ? "PARTIAL" : "NOT_PROVEN",
    freshness: facts.fresh ? "FRESH" : snapshot ? "NOT_PROVEN" : "NOT_PROVEN",
    coverage,
    applicability: goal.state === "PROVEN" ? "PROVEN" : "NOT_PROVEN",
    verification: "NOT_PROVEN",
    runtimeExecution: "NOT_PROVEN",
  };
  const localSource = facts.source ?? (provenStages > 0 ? provenance(LOCAL_GAP_SOURCE, null) : null);

  // An omitted option is the legacy local-only projection. A null option is
  // an explicit request-scoped readback failure/mismatch and must not fall
  // back to local Goal state to manufacture applicability.
  if (evidenceApplicability === undefined) return dimension("PARTIAL", localValue, localSource);
  if (evidenceApplicability === null || !validEvidenceApplicability(evidenceApplicability)) {
    return dimension("PARTIAL", {
      ...localValue,
      freshness: "NOT_PROVEN",
      applicability: "NOT_PROVEN",
    }, localSource);
  }

  const result = evidenceApplicability.result;
  const evidenceSource = provenance(
    "cloud_engineering_work_status_evidence",
    evidenceApplicability.sourceRevision ?? null,
    evidenceApplicability.observedAt ?? null,
    result.contentDigest,
  );
  const reusable = result.applicability === "REUSABLE" && facts.fresh;
  const stale = result.applicability === "STALE";
  return dimension("PARTIAL", {
    ...localValue,
    provenance: reusable ? "PROVEN" : stale ? "PARTIAL" : localValue.provenance,
    freshness: reusable ? "FRESH" : stale ? "STALE" : "NOT_PROVEN",
    applicability: reusable ? "PROVEN" : "NOT_PROVEN",
  }, evidenceSource);
}

function runtimeDimension(
  observation: EngineeringContextRuntimeObservation | undefined,
  facts: ReturnType<typeof gitFacts>,
): EngineeringContextDimension<EngineeringContextRuntimeCapability> & { details?: EngineeringContextRuntimeDetails } {
  if (!observation || observation.mcpReachable === undefined) {
    return dimension("NOT_PROVEN", "NOT_PROVEN", null);
  }
  const source = provenance(LOCAL_RUNTIME_SOURCE, facts.head);
  const details = {
    desktopInstalled: observation.desktopInstalled ?? null,
    desktopRunning: observation.desktopRunning ?? null,
    mcpReachable: observation.mcpReachable,
    providerChatBound: observation.providerChatBound ?? null,
    localEngineeringServiceAvailable: observation.localEngineeringServiceAvailable ?? null,
  };
  return {
    ...dimension("PROVEN", observation.mcpReachable ? "RESTRICTED" : "DISCONNECTED", source),
    details,
  };
}

function mapGoalWorktreeBindingStatus(projection: GoalWorktreeBindingProjection): EngineeringContextRepositoryReality["goalWorktreeBinding"] {
  if (projection.status === "PROVEN") return "PROVEN";
  if (projection.status === "PARTIAL") return "PARTIAL";
  return "NOT_PROVEN";
}

function goalWorktreeBindingProjection(
  snapshot: ReadonlyGitSnapshot | null,
  facts: ReturnType<typeof gitFacts>,
  goal: Awaited<ReturnType<LocalArtifactSemanticProvider["goalState"]>>,
  observation: EngineeringContextGoalWorktreeBindingObservation | null | undefined,
): GoalWorktreeBindingProjection | null {
  if (observation === undefined) return null;
  if (observation === null) {
    return projectGoalWorktreeBinding({ observedWorktreeIdentity: snapshot?.worktreeIdentity ?? { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null }, freshness: "NOT_PROVEN", provenance: "COMPOSED" });
  }
  const readback = observation.readback ?? null;
  const localReadback = goal.authoritative_readback;
  const observedWorktreeIdentity = snapshot?.worktreeIdentity ?? { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null };
  if (!readback || goal.state !== "PROVEN" || !localReadback || readback.authority !== "CLOUD_AUTHORITATIVE" || readback.source !== "cloud_control_plane") {
    return projectGoalWorktreeBinding({ observedWorktreeIdentity, freshness: "NOT_PROVEN", provenance: observation.provenance ?? "COMPOSED" });
  }

  const goalId = safeToken(readback.goal.goalId) ?? null;
  const localGoalId = safeToken(localReadback.goal_id) ?? null;
  const goalVersionId = safeToken(readback.goalVersion.goalVersionId) ?? null;
  const localGoalVersionId = safeToken(localReadback.goal_version_id) ?? null;
  const bindingId = safeToken(readback.binding.bindingId) ?? null;
  const localBindingId = safeToken(localReadback.binding_id) ?? null;
  const repositoryId = safeToken(readback.binding.repositoryId) ?? null;
  const localRepositoryId = safeToken(localReadback.repository_id) ?? null;
  const requestedRepositoryId = safeToken(observation.repositoryId) ?? null;
  const boundGoalId = safeToken(readback.binding.goalId) ?? null;
  const boundRepositoryId = safeToken(readback.binding.repositoryId) ?? null;
  const branch = facts.branch;
  const boundBranch = safeBranchValue(readback.binding.branch);
  const inheritedHead = safeHeadValue(readback.binding.inheritedHead);
  const branchMatches = branch !== null && boundBranch !== null && branch === boundBranch;
  const headMatches = facts.head !== null && inheritedHead !== null && facts.head.toLowerCase() === inheritedHead;
  const identityMatches = goalId !== null && localGoalId !== null && goalId === localGoalId
    && goalVersionId !== null && localGoalVersionId !== null && goalVersionId === localGoalVersionId
    && bindingId !== null && bindingId === localBindingId && repositoryId !== null && repositoryId === localRepositoryId && requestedRepositoryId !== null
    && repositoryId === requestedRepositoryId && boundGoalId === goalId && boundRepositoryId === requestedRepositoryId;
  const freshObservation = Boolean(snapshot && facts.fresh && snapshot.observationCoherence === "COHERENT" && observedWorktreeIdentity.status === "PROVEN" && branchMatches && headMatches);
  return projectGoalWorktreeBinding({
    goalId,
    repositoryId,
    bindingId,
    boundGoalId: identityMatches ? boundGoalId : null,
    boundRepositoryId: identityMatches ? boundRepositoryId : null,
    boundWorktreeIdentity: freshObservation ? observation.boundWorktreeIdentity ?? null : null,
    observedWorktreeIdentity,
    freshness: freshObservation && identityMatches ? (observation.freshness ?? "FRESH") : "NOT_PROVEN",
    provenance: observation.provenance ?? "COMPOSED",
  });
}

function repositoryRealityDimension(
  snapshot: ReadonlyGitSnapshot | null,
  facts: ReturnType<typeof gitFacts>,
  goal: Awaited<ReturnType<LocalArtifactSemanticProvider["goalState"]>>,
  bindingObservation: EngineeringContextGoalWorktreeBindingObservation | null | undefined,
): EngineeringContextRepositoryReality {
  if (!snapshot) {
    return { observationCoherence: "NOT_PROVEN", worktreeIdentity: "NOT_PROVEN", goalWorktreeBinding: "NOT_PROVEN" };
  }

  const observationCoherence = snapshot.completeness !== "COMPLETE"
    ? "NOT_PROVEN"
    : facts.fresh && snapshot.observationCoherence === "COHERENT"
      ? "COHERENT"
      : "PARTIAL";
  const worktreeIdentity = snapshot.worktreeIdentity?.status === "PROVEN"
    ? "PROVEN"
    : snapshot.worktreeIdentity
      ? "PARTIAL"
      : "NOT_PROVEN";

  const binding = goalWorktreeBindingProjection(snapshot, facts, goal, bindingObservation);
  return { observationCoherence, worktreeIdentity, goalWorktreeBinding: binding ? mapGoalWorktreeBindingStatus(binding) : "NOT_PROVEN" };
}

/**
 * Compose a bounded local engineering-context projection from existing
 * read-only observations. This layer never grants execution, PM, writer, or
 * continuation authority and never exposes the provider's absolute paths.
 */
export async function projectEngineeringContextMatrix(
  provider: LocalArtifactSemanticProvider,
  options: {
    readonly runtime?: EngineeringContextRuntimeObservation;
    readonly continuation?: EngineeringContextContinuationObservation;
    /** undefined = local-only; null = explicit non-consuming readback failure. */
    readonly evidenceApplicability?: EngineeringContextEvidenceApplicabilityObservation | null;
    /** undefined = local-only; null = explicit uncorrelated binding failure. */
    readonly goalWorktreeBinding?: EngineeringContextGoalWorktreeBindingObservation | null;
  } = {},
): Promise<EngineeringContextMatrix> {
  const snapshot = await observeReadonlyGit({ rootPath: provider.repositoryRoot, comparisonRef: "HEAD" }).catch(() => null);
  const [goal, gap] = await Promise.all([provider.goalState(), provider.implementationGap()]);
  const facts = gitFacts(snapshot);
  return buildEngineeringContextMatrix({
    workIdentity: workIdentityDimension(goal),
    lifecyclePhase: lifecyclePhaseDimension(goal),
    deliberationMaturity: notProven(),
    engineeringVisibility: visibilityDimension(snapshot, facts),
    evidenceSummary: evidenceDimension(snapshot, facts, goal, gap, options.evidenceApplicability),
    authoritySummary: authorityDimension(),
    runtimeCapability: runtimeDimension(options.runtime, facts),
    environmentBinding: environmentDimension(facts),
    repositoryReality: repositoryRealityDimension(snapshot, facts, goal, options.goalWorktreeBinding),
    ...(options.continuation ? { existingContinuationResult: options.continuation } : {}),
  });
}
