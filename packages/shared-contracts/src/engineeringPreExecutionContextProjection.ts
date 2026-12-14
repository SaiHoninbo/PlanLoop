import { createHash } from "node:crypto";
import { canonicalJson, type GoalAcceptanceCriterion, type GoalWorktreeBindingProjection } from "./goalBinding.js";
import type {
  EngineeringContextClaimCeiling,
  EngineeringContextDeliberationMaturity,
  EngineeringContextDimension,
  EngineeringContextEvidenceSummary,
  EngineeringContextLifecyclePhase,
  EngineeringContextMatrix,
  EngineeringContextRuntimeCapability,
  EngineeringContextSourceProvenance,
  EngineeringContextVisibility,
} from "./engineeringContextMatrix.js";
import type { EngineeringReconciliationResult } from "./engineeringContextReconciliation.js";
import type { EngineeringIntent, EngineeringIntentState } from "./engineeringIntent.js";
import type { EngineeringIntentBootstrapContext } from "./engineeringIntentBootstrap.js";
import type { FreshSessionWorkContextReadback } from "./freshSessionWorkContext.js";
import { ARCHITECTURE_CONFORMANCE_STATES, ARCHITECTURE_FIT_STATES, LEGACY_IMPLEMENTATION_STATES, evaluateArchitectureConformance, parseArchitectureInvariants, type ArchitectureConformanceState, type ArchitectureInvariant, type LegacyImplementationState, type PrimitiveOwnerFit, type PrimitiveOwnerObservation } from "./architectureConformance.js";

/**
 * Read-only, provider-neutral projection for the context an execution
 * provider needs before it starts work.  This contract deliberately composes
 * existing readbacks; it does not create a Goal, lease, scheduler, store, or
 * execution authority.
 */
export const ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND = "planloop.engineering-pre-execution-context-projection" as const;
export const ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_VERSION = 1 as const;

export const LUNA_PROJECTION_STATUSES = ["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "UNAVAILABLE", "AMBIGUOUS"] as const;
export type LunaProjectionStatus = typeof LUNA_PROJECTION_STATUSES[number];

export const LUNA_TRUTH_FRESHNESS = ["FRESH", "STALE", "NOT_PROVEN"] as const;
export type LunaTruthFreshness = typeof LUNA_TRUTH_FRESHNESS[number];

export const LUNA_TRUTH_APPLICABILITY = ["PROVEN", "INAPPLICABLE", "NOT_PROVEN"] as const;
export type LunaTruthApplicability = typeof LUNA_TRUTH_APPLICABILITY[number];

export interface LunaProjectionProvenance {
  readonly sourceReference: string;
  readonly sourceRevision: string | number | null;
  readonly observedAt: string | null;
  readonly payloadDigest: string | null;
  readonly freshness: LunaTruthFreshness;
  readonly applicability: LunaTruthApplicability;
}

export interface LunaProjectionSection<T> {
  readonly status: LunaProjectionStatus;
  readonly value: T | null;
  readonly provenance: readonly LunaProjectionProvenance[];
}

export type LunaWriterCustodyStatus = "ACTIVE" | "RELEASED" | "FENCED" | "SUPERSEDED" | "UNPROVEN";

export interface LunaWorkIdentityValue {
  readonly workspaceId: string | null;
  readonly intentId: string | null;
  readonly goalId: string | null;
  readonly goalVersionId: string | null;
  readonly sessionId: string | null;
  readonly executionRunId: string | null;
  readonly repositoryId: string | null;
  readonly repositoryBindingId: string | null;
  readonly branch: string | null;
  readonly worktree: string | null;
  readonly head: string | null;
  readonly dirtyStatusDigest: string | null;
  readonly writerCustody: LunaWriterCustodyStatus;
  readonly activeSourceWriter: string | null;
  readonly authorityRevision: number | null;
  readonly runtimeProviderBinding: string | null;
  readonly repositoryReality: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "STALE" | "MISMATCH";
}

export interface LunaWorkIntentValue {
  readonly intentId: string | null;
  readonly revisionId: string | null;
  readonly state: EngineeringIntentState | "NOT_PROVEN";
  readonly problem: string | null;
  readonly desiredOutcome: string | null;
  readonly requiredScope: readonly string[];
  readonly nonGoals: readonly string[];
  readonly acceptanceTarget: readonly string[];
  readonly pmNextAction: "CONTINUE_DRAFT" | "REQUEST_ENGINEERING_READBACK" | "REQUEST_HUMAN_DECISION" | "ADMIT_GOAL" | "READ_GOAL_CONTEXT" | "NOT_PROVEN";
}

export interface LunaTruthChannel {
  readonly status: LunaProjectionStatus;
  readonly summary: string | null;
}

export interface LunaEngineeringRealityValue {
  readonly cloudGovernance: LunaTruthChannel;
  readonly localEngineering: LunaTruthChannel;
  readonly remoteScm: LunaTruthChannel;
  readonly runtime: LunaTruthChannel;
  readonly evidence: LunaTruthChannel;
}

export interface LunaEngineeringSituationValue {
  readonly lifecyclePhase: EngineeringContextLifecyclePhase;
  readonly deliberationMaturity: EngineeringContextDeliberationMaturity;
  readonly engineeringVisibility: EngineeringContextVisibility;
  readonly claimCeiling: EngineeringContextClaimCeiling;
  readonly continuationDecision: "CONTINUE_ALLOWED" | "RECONCILE_AND_CONTINUE" | "PM_DECISION_REQUIRED" | "NOT_PROVEN";
  readonly reasons: readonly string[];
}

export interface LunaCompletionContractValue {
  readonly acceptanceCriteria: readonly string[];
  readonly requiredTests: readonly string[];
  readonly ciEvidence: LunaProjectionStatus;
  readonly runtimeVerification: LunaProjectionStatus;
  readonly independentVerifier: LunaProjectionStatus;
  readonly evidenceApplicability: LunaTruthApplicability;
  readonly pmAcceptanceCeiling: EngineeringContextClaimCeiling | null;
}

export interface LunaExecutionNavigationValue {
  readonly WHAT_TO_DO: string;
  readonly WHAT_NOT_TO_DO: string;
  readonly HOW_TO_DO_IT: string;
  readonly HOW_TO_PROVE_IT: string;
  readonly WHERE_TO_RESUME: string;
}

export interface LunaArchitectureProjection {
  readonly architectureInvariantsApplicability: "REQUIRED" | "NOT_APPLICABLE" | "NOT_PROVEN";
  readonly architectureInvariants: readonly ArchitectureInvariant[] | null;
  readonly primitiveOwnerFit: readonly PrimitiveOwnerFit[];
  readonly architectureConformance: ArchitectureConformanceState;
  readonly legacyImplementation: LegacyImplementationState;
}

export interface LunaPreExecutionContextProjection {
  readonly kind: typeof ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND;
  readonly version: typeof ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_VERSION;
  readonly status: LunaProjectionStatus;
  readonly workIdentity: LunaProjectionSection<LunaWorkIdentityValue>;
  readonly workIntent: LunaProjectionSection<LunaWorkIntentValue>;
  readonly engineeringReality: LunaProjectionSection<LunaEngineeringRealityValue>;
  readonly engineeringSituation: LunaProjectionSection<LunaEngineeringSituationValue>;
  readonly completionContract: LunaProjectionSection<LunaCompletionContractValue>;
  readonly executionNavigation: LunaProjectionSection<LunaExecutionNavigationValue>;
  readonly navigation: LunaExecutionNavigationValue;
  readonly claimCeiling: EngineeringContextClaimCeiling;
  readonly continuationDecision: LunaEngineeringSituationValue["continuationDecision"];
  readonly executionAuthority: false;
  readonly canGrantExecution: false;
  readonly automaticContinuation: false;
  readonly architectureInvariantsApplicability: LunaArchitectureProjection["architectureInvariantsApplicability"];
  readonly architectureInvariants: readonly ArchitectureInvariant[] | null;
  readonly primitiveOwnerFit: readonly PrimitiveOwnerFit[];
  readonly architectureConformance: ArchitectureConformanceState;
  readonly legacyImplementation: LegacyImplementationState;
  readonly provenance: readonly LunaProjectionProvenance[];
  readonly contentDigest: string;
}

export interface LunaWriterCustodyInput {
  readonly status: LunaWriterCustodyStatus;
  readonly activeSourceWriter: string | null;
  readonly leaseId?: string | null;
  readonly fenceStatus?: "PROVEN" | "NOT_PROVEN" | null;
  readonly sourceReference?: string;
  readonly sourceRevision?: string | number | null;
  readonly observedAt?: string | null;
  readonly payloadDigest?: string | null;
}

export interface LunaTruthChannelInput {
  readonly status?: LunaProjectionStatus;
  readonly summary?: string | null;
  readonly provenance?: LunaProjectionProvenance | null;
}

export interface LunaCompletionContractInput {
  readonly status?: LunaProjectionStatus;
  readonly acceptanceCriteria?: readonly string[];
  readonly requiredTests?: readonly string[];
  readonly ciEvidence?: LunaProjectionStatus;
  readonly runtimeVerification?: LunaProjectionStatus;
  readonly independentVerifier?: LunaProjectionStatus;
  readonly evidenceApplicability?: LunaTruthApplicability;
  readonly pmAcceptanceCeiling?: EngineeringContextClaimCeiling | null;
  readonly provenance?: LunaProjectionProvenance | null;
}

export interface LunaGoalContractInput {
  readonly contractSchemaVersion: number;
  readonly contractDigest: string;
  readonly architectureInvariants: readonly ArchitectureInvariant[] | null;
  readonly projectionDigest?: string;
}

export interface LunaRuntimeInput {
  readonly capability?: EngineeringContextRuntimeCapability;
  readonly summary?: string | null;
  readonly provenance?: EngineeringProjectionDimensionProvenance;
}

export interface EngineeringProjectionDimensionProvenance {
  readonly sourceReference: string;
  readonly sourceRevision: string | number | null;
  readonly observedAt: string | null;
  readonly payloadDigest: string | null;
}

export interface LunaPreExecutionContextProjectionInput {
  readonly contextMatrix?: EngineeringContextMatrix | null;
  readonly intent?: EngineeringIntent | EngineeringIntentBootstrapContext | null;
  readonly freshSession?: FreshSessionWorkContextReadback | null;
  readonly reconciliation?: EngineeringReconciliationResult | null;
  readonly repositoryBinding?: GoalWorktreeBindingProjection | null;
  readonly identity?: (Partial<LunaWorkIdentityValue> & { readonly status?: LunaProjectionStatus; readonly provenance?: LunaProjectionProvenance | null }) | null;
  readonly writerCustody?: LunaWriterCustodyInput | null;
  readonly reality?: {
    readonly cloudGovernance?: LunaTruthChannelInput;
    readonly localEngineering?: LunaTruthChannelInput;
    readonly remoteScm?: LunaTruthChannelInput;
    readonly runtime?: LunaTruthChannelInput;
    readonly evidence?: LunaTruthChannelInput;
  } | null;
  readonly runtime?: LunaRuntimeInput | null;
  readonly completionContract?: LunaCompletionContractInput | null;
  readonly goalContract?: LunaGoalContractInput | null;
  readonly primitiveOwnerObservations?: readonly PrimitiveOwnerObservation[];
  readonly navigation?: Partial<LunaExecutionNavigationValue> | null;
  readonly observedAt?: string | null;
}

const DIGEST = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const ID = /^[^\u0000-\u001f\u007f]{1,256}$/u;
const STATUS_RANK: Readonly<Record<LunaProjectionStatus, number>> = {
  PROVEN: 0,
  PARTIAL: 1,
  STALE: 2,
  UNAVAILABLE: 3,
  NOT_PROVEN: 4,
  AMBIGUOUS: 5,
};
const CLAIM_RANK: Readonly<Record<EngineeringContextClaimCeiling, number>> = {
  NO_LOCAL_REPO_CLAIM: 0,
  IDENTIFIED_ONLY: 1,
  PARTIAL_REPO_EVIDENCE: 2,
  FRESH_REPO_EVIDENCE: 3,
  VERIFIED_EVIDENCE: 4,
  EXECUTION_EVIDENCE: 5,
};
const CLAIM_BY_RANK: readonly EngineeringContextClaimCeiling[] = [
  "NO_LOCAL_REPO_CLAIM",
  "IDENTIFIED_ONLY",
  "PARTIAL_REPO_EVIDENCE",
  "FRESH_REPO_EVIDENCE",
  "VERIFIED_EVIDENCE",
  "EXECUTION_EVIDENCE",
];

function status(value: unknown, fallback: LunaProjectionStatus = "NOT_PROVEN"): LunaProjectionStatus {
  return typeof value === "string" && (LUNA_PROJECTION_STATUSES as readonly string[]).includes(value) ? value as LunaProjectionStatus : fallback;
}

function worstStatus(values: readonly LunaProjectionStatus[]): LunaProjectionStatus {
  if (values.length === 0) return "NOT_PROVEN";
  return values.reduce((worst, candidate) => STATUS_RANK[candidate] > STATUS_RANK[worst] ? candidate : worst, "PROVEN" as LunaProjectionStatus);
}

function safeText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && ID.test(value) ? value : null;
}

function safeDigest(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && DIGEST.test(value) ? value.toLowerCase() : null;
}

function safeHead(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && HEAD.test(value) ? value.toLowerCase() : null;
}

function safeTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function normalizeProvenance(
  input: Partial<LunaProjectionProvenance> | EngineeringProjectionDimensionProvenance | EngineeringContextSourceProvenance | null | undefined,
  fallbackReference: string,
  fallbackStatus: LunaProjectionStatus,
): LunaProjectionProvenance {
  const sourceReference = safeText(input?.sourceReference) ?? fallbackReference;
  const freshness = input && "freshness" in input ? input.freshness : fallbackStatus === "STALE" ? "STALE" : fallbackStatus === "PROVEN" ? "FRESH" : "NOT_PROVEN";
  const applicability = input && "applicability" in input ? input.applicability : fallbackStatus === "PROVEN" ? "PROVEN" : "NOT_PROVEN";
  return {
    sourceReference,
    sourceRevision: input?.sourceRevision ?? null,
    observedAt: safeTimestamp(input?.observedAt),
    payloadDigest: safeDigest(input?.payloadDigest),
    freshness: LUNA_TRUTH_FRESHNESS.includes(freshness as LunaTruthFreshness) ? freshness as LunaTruthFreshness : "NOT_PROVEN",
    applicability: LUNA_TRUTH_APPLICABILITY.includes(applicability as LunaTruthApplicability) ? applicability as LunaTruthApplicability : "NOT_PROVEN",
  };
}

function provenanceFromDimension<T>(dimension: EngineeringContextDimension<T> | undefined, source: string): LunaProjectionProvenance[] {
  if (!dimension?.provenance) return [];
  return [normalizeProvenance(dimension.provenance, source, dimension.status)];
}

function uniqueProvenance(values: readonly LunaProjectionProvenance[]): LunaProjectionProvenance[] {
  const seen = new Set<string>();
  const result: LunaProjectionProvenance[] = [];
  for (const value of values) {
    const key = canonicalJson(value);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(value);
    }
  }
  return result;
}

function supportsProvenClaim(values: readonly LunaProjectionProvenance[]): boolean {
  return values.some(value => value.freshness === "FRESH" && value.applicability === "PROVEN");
}

function section<T>(sectionStatus: LunaProjectionStatus, value: T | null, provenance: readonly LunaProjectionProvenance[]): LunaProjectionSection<T> {
  const normalizedProvenance = uniqueProvenance(provenance);
  // A PROVEN claim without a source reference cannot be replayed or audited.
  // Downgrade it rather than emitting a projection the strict parser would reject.
  const effectiveStatus = sectionStatus === "PROVEN" && !supportsProvenClaim(normalizedProvenance) ? "NOT_PROVEN" : sectionStatus;
  return { status: effectiveStatus, value, provenance: normalizedProvenance };
}

function intentPayload(value: LunaPreExecutionContextProjectionInput["intent"]): EngineeringIntent | null {
  if (!value) return null;
  if ("payload" in value && value.payload && typeof value.payload === "object") return value.payload as EngineeringIntent;
  return value as EngineeringIntent;
}

function intentNextAction(value: LunaPreExecutionContextProjectionInput["intent"], goalLinked: boolean): LunaWorkIntentValue["pmNextAction"] {
  if (!value) return "NOT_PROVEN";
  if ("nextAction" in value && value.nextAction) return value.nextAction;
  const payload = intentPayload(value);
  if (!payload) return "NOT_PROVEN";
  if (payload.state === "NEEDS_ENGINEERING_READBACK") return "REQUEST_ENGINEERING_READBACK";
  if (payload.state === "NEEDS_HUMAN_DECISION") return "REQUEST_HUMAN_DECISION";
  if (payload.state === "INTENT_READY") return goalLinked ? "READ_GOAL_CONTEXT" : "ADMIT_GOAL";
  return "CONTINUE_DRAFT";
}

function acceptanceDescriptions(criteria: readonly GoalAcceptanceCriterion[] | undefined): string[] {
  return (criteria ?? []).map(item => item.description).filter((item): item is string => typeof item === "string" && item.length > 0);
}

function claimWithCap(candidate: EngineeringContextClaimCeiling, sectionStatus: LunaProjectionStatus): EngineeringContextClaimCeiling {
  const cap = sectionStatus === "PROVEN" ? CLAIM_RANK.EXECUTION_EVIDENCE
    : sectionStatus === "PARTIAL" ? CLAIM_RANK.PARTIAL_REPO_EVIDENCE
      : sectionStatus === "STALE" ? CLAIM_RANK.PARTIAL_REPO_EVIDENCE
        : sectionStatus === "UNAVAILABLE" || sectionStatus === "AMBIGUOUS" ? CLAIM_RANK.NO_LOCAL_REPO_CLAIM
          : CLAIM_RANK.PARTIAL_REPO_EVIDENCE;
  return CLAIM_BY_RANK[Math.min(CLAIM_RANK[candidate], cap)] ?? "NO_LOCAL_REPO_CLAIM";
}

function channel(input: LunaTruthChannelInput | undefined, fallbackStatus: LunaProjectionStatus, fallbackSummary: string | null, fallbackProvenance: readonly LunaProjectionProvenance[] = []): { value: LunaTruthChannel; provenance: LunaProjectionProvenance[] } {
  const provenance = input?.provenance ? [input.provenance] : [...fallbackProvenance];
  const candidateStatus = status(input?.status, fallbackStatus);
  const currentStatus = candidateStatus === "PROVEN" && !supportsProvenClaim(provenance) ? "NOT_PROVEN" : candidateStatus;
  const value = { status: currentStatus, summary: input?.summary ?? fallbackSummary } satisfies LunaTruthChannel;
  return { value, provenance };
}

function defaultNavigation(
  continuation: LunaPreExecutionContextProjection["continuationDecision"],
  rootStatus: LunaProjectionStatus,
): LunaExecutionNavigationValue {
  const WHAT_TO_DO = continuation === "CONTINUE_ALLOWED" && rootStatus === "PROVEN"
    ? "Continue only within the frozen Goal scope and use the existing authoritative readbacks."
    : continuation === "RECONCILE_AND_CONTINUE"
      ? "Refresh the affected bindings and evidence, reconcile the changed facts, then continue only if the existing decision permits it."
      : "Remain in the readonly fact path; obtain the missing authoritative facts or PM decision before implementation."
  ;
  return {
    WHAT_TO_DO,
    WHAT_NOT_TO_DO: "Do not grant execution, expand scope, clean inherited dirty bytes, infer authority, or treat tests as runtime proof.",
    HOW_TO_DO_IT: "Compose the existing Intent, Goal/Repository binding, Engineering Context Matrix, reconciliation, custody, runtime, and evidence readbacks deterministically.",
    HOW_TO_PROVE_IT: "Run the targeted shared-contract projection tests, relevant existing contract tests, type-check, and diff-check; preserve provenance and fail closed on missing or conflicting facts.",
    WHERE_TO_RESUME: continuation === "RECONCILE_AND_CONTINUE"
      ? "Resume after fresh identity, HEAD, dirty digest, authority revision, custody, runtime, and evidence applicability reconciliation."
      : continuation === "CONTINUE_ALLOWED"
        ? "Resume from the last accepted projection digest and verify dependencies are unchanged."
        : "Resume after the missing Goal/Intent/repository/custody/runtime/evidence fact or PM decision is available.",
  };
}

function digestProjection(value: Omit<LunaPreExecutionContextProjection, "contentDigest">): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** Compose existing readbacks into the frozen six-section projection. */
export function buildEngineeringPreExecutionContextProjection(input: LunaPreExecutionContextProjectionInput = {}): LunaPreExecutionContextProjection {
  const matrix = input.contextMatrix ?? null;
  const payload = intentPayload(input.intent);
  const fresh = input.freshSession ?? null;
  const binding = input.repositoryBinding ?? null;
  const reconciliation = input.reconciliation ?? null;
  const writer = input.writerCustody ?? null;
  const goalContract = input.goalContract ?? null;
  const architectureInvariantsApplicability: LunaArchitectureProjection["architectureInvariantsApplicability"] = goalContract === null
    ? "NOT_PROVEN"
    : goalContract.contractSchemaVersion === 1
      ? "NOT_APPLICABLE"
      : goalContract.contractSchemaVersion === 2 && goalContract.architectureInvariants !== null
        ? "REQUIRED"
        : "NOT_PROVEN";
  const architectureEvaluation = goalContract?.contractSchemaVersion === 2 && goalContract.architectureInvariants !== null
    ? evaluateArchitectureConformance({ invariants: goalContract.architectureInvariants, observations: input.primitiveOwnerObservations })
    : { architectureConformance: goalContract?.contractSchemaVersion === 1 ? "CONFORMANT" as const : "NOT_PROVEN" as const, legacyImplementation: "NOT_PROVEN" as const, primitiveOwnerFit: [] as PrimitiveOwnerFit[] };
  const architectureStatus: LunaProjectionStatus = architectureInvariantsApplicability === "NOT_APPLICABLE"
    ? "PROVEN"
    : architectureEvaluation.architectureConformance === "ARCHITECTURE_DRIFT"
      ? "AMBIGUOUS"
      : architectureEvaluation.architectureConformance === "NOT_PROVEN" ? "NOT_PROVEN" : "PROVEN";
  const matrixIdentity = matrix?.workIdentity.value ?? null;
  const matrixEnvironment = matrix?.environmentBinding.value ?? null;
  const identityInput = input.identity ?? {};
  const ambiguousIdentity = fresh?.resolution === "AMBIGUOUS" || fresh?.resolution === "CONFLICT" || fresh?.identityClassification === "AMBIGUOUS" || fresh?.identityClassification === "SAME_USER_DUAL_MATCH";

  const identityValue: LunaWorkIdentityValue = {
    workspaceId: safeText(identityInput.workspaceId) ?? safeText(fresh?.workspaceId),
    intentId: safeText(identityInput.intentId) ?? payload?.intentId ?? fresh?.selectedIntentId ?? null,
    goalId: safeText(identityInput.goalId) ?? (binding?.goalId ?? null),
    goalVersionId: safeText(identityInput.goalVersionId) ?? safeText(matrixIdentity?.goalVersionId),
    sessionId: safeText(identityInput.sessionId) ?? safeText(fresh?.sessionId),
    executionRunId: safeText(identityInput.executionRunId) ?? safeText(matrixIdentity?.executionRunId),
    repositoryId: safeText(identityInput.repositoryId) ?? safeText(fresh?.repositoryId) ?? safeText(binding?.repositoryId) ?? safeText(matrixEnvironment?.repositoryId),
    repositoryBindingId: safeText(identityInput.repositoryBindingId) ?? safeText(matrixIdentity?.repositoryBindingId) ?? safeText(binding?.bindingId) ?? safeText(matrixEnvironment?.repositoryBindingId),
    branch: safeText(identityInput.branch) ?? safeText(matrixEnvironment?.branch),
    worktree: safeText(identityInput.worktree) ?? safeText(matrixEnvironment?.worktree),
    head: safeHead(identityInput.head) ?? safeHead(matrixEnvironment?.head),
    dirtyStatusDigest: safeDigest(identityInput.dirtyStatusDigest) ?? null,
    writerCustody: writer?.status ?? identityInput.writerCustody ?? "UNPROVEN",
    activeSourceWriter: writer?.activeSourceWriter ?? identityInput.activeSourceWriter ?? null,
    authorityRevision: typeof identityInput.authorityRevision === "number" ? identityInput.authorityRevision : null,
    runtimeProviderBinding: safeText(identityInput.runtimeProviderBinding) ?? null,
    repositoryReality: binding?.status ?? matrix?.repositoryReality.goalWorktreeBinding ?? identityInput.repositoryReality ?? "NOT_PROVEN",
  };
  const identityProvenance = [
    ...provenanceFromDimension(matrix?.workIdentity, "engineeringContextMatrix.workIdentity"),
    ...provenanceFromDimension(matrix?.environmentBinding, "engineeringContextMatrix.environmentBinding"),
    ...(input.identity?.provenance ? [input.identity.provenance] : []),
    ...(writer ? [normalizeProvenance({ sourceReference: writer.sourceReference, sourceRevision: writer.sourceRevision ?? null, observedAt: writer.observedAt ?? input.observedAt ?? null, payloadDigest: writer.payloadDigest ?? null }, "writer-custody-readback", writer.status === "RELEASED" || writer.status === "FENCED" ? "PROVEN" : "NOT_PROVEN")] : []),
  ];
  const identityStatus = ambiguousIdentity
    ? "AMBIGUOUS"
    : binding?.status === "MISMATCH" ? "AMBIGUOUS"
      : binding?.status === "STALE" ? "STALE"
        : identityInput.status ?? matrix?.workIdentity.status ?? (identityValue.repositoryId && identityValue.repositoryBindingId ? "PARTIAL" : "NOT_PROVEN");
  const workIdentity = section(identityStatus, identityValue, identityProvenance);

  const intentValue: LunaWorkIntentValue = {
    intentId: payload?.intentId ?? fresh?.selectedIntentId ?? null,
    revisionId: payload?.revisionIdentity.revisionId ?? null,
    state: payload?.state ?? "NOT_PROVEN",
    problem: payload?.problem ?? null,
    desiredOutcome: payload?.desiredOutcome ?? null,
    requiredScope: payload?.engineeringDelta ? [payload.engineeringDelta] : [],
    nonGoals: payload?.nonGoals ?? [],
    acceptanceTarget: acceptanceDescriptions(payload?.acceptance),
    pmNextAction: intentNextAction(input.intent, binding?.status === "PROVEN"),
  };
  const intentProvenance = [
    ...(input.intent ? [normalizeProvenance({ sourceReference: "engineering-intent", sourceRevision: payload?.revisionIdentity.revisionNumber ?? null, observedAt: input.observedAt ?? null, payloadDigest: null }, "engineering-intent", payload ? "PROVEN" : "NOT_PROVEN")] : []),
    ...(fresh ? [normalizeProvenance({ sourceReference: "fresh-session-work-context", sourceRevision: fresh.contentDigest, observedAt: fresh.observedAt, payloadDigest: fresh.contentDigest }, "fresh-session-work-context", fresh.resolution === "AMBIGUOUS" ? "AMBIGUOUS" : "PROVEN")] : []),
  ];
  const intentStatus = ambiguousIdentity
    ? "AMBIGUOUS"
    : input.intent && payload?.problem && payload.desiredOutcome ? "PROVEN"
      : input.intent || fresh ? "PARTIAL" : "NOT_PROVEN";
  const workIntent = section(intentStatus, intentValue, intentProvenance);

  const matrixVisibility = matrix?.engineeringVisibility.value ?? "UNAVAILABLE";
  const runtimeStatus = input.runtime?.capability ?? matrix?.runtimeCapability.value ?? "NOT_PROVEN";
  const localStatus: LunaProjectionStatus = matrix === null
    ? "NOT_PROVEN"
    : matrix.repositoryReality.observationCoherence === "COHERENT" ? "PROVEN"
      : matrix.repositoryReality.observationCoherence === "PARTIAL" ? "PARTIAL" : "NOT_PROVEN";
  const runtimeProjectionStatus: LunaProjectionStatus = runtimeStatus === "AVAILABLE" ? "PROVEN"
    : runtimeStatus === "DISCONNECTED" ? "UNAVAILABLE"
      : runtimeStatus === "RESTRICTED" || runtimeStatus === "HIDDEN" ? "PARTIAL" : "NOT_PROVEN";
  const realityChannels = {
    cloudGovernance: channel(input.reality?.cloudGovernance, matrix?.authoritySummary.status ?? "NOT_PROVEN", "Cloud governance readback is not available in this projection input.", provenanceFromDimension(matrix?.authoritySummary, "engineeringContextMatrix.authoritySummary")),
    localEngineering: channel(input.reality?.localEngineering, localStatus, matrix?.repositoryReality.observationCoherence ?? "NOT_PROVEN", provenanceFromDimension(matrix?.environmentBinding, "engineeringContextMatrix.environmentBinding")),
    remoteScm: channel(input.reality?.remoteScm, "NOT_PROVEN", "Remote SCM freshness is not included in the supplied readback."),
    runtime: channel(input.reality?.runtime, runtimeProjectionStatus, input.runtime?.summary ?? runtimeStatus, provenanceFromDimension(matrix?.runtimeCapability, "engineeringContextMatrix.runtimeCapability")),
    evidence: channel(input.reality?.evidence, matrix?.evidenceSummary.status ?? "NOT_PROVEN", matrix?.evidenceSummary.value?.freshness ?? "NOT_PROVEN", provenanceFromDimension(matrix?.evidenceSummary, "engineeringContextMatrix.evidenceSummary")),
  };
  const realityValue: LunaEngineeringRealityValue = {
    cloudGovernance: realityChannels.cloudGovernance.value,
    localEngineering: realityChannels.localEngineering.value,
    remoteScm: realityChannels.remoteScm.value,
    runtime: realityChannels.runtime.value,
    evidence: realityChannels.evidence.value,
  };
  const realityProvenance = [
    ...provenanceFromDimension(matrix?.authoritySummary, "engineeringContextMatrix.authoritySummary"),
    ...provenanceFromDimension(matrix?.engineeringVisibility, "engineeringContextMatrix.engineeringVisibility"),
    ...provenanceFromDimension(matrix?.evidenceSummary, "engineeringContextMatrix.evidenceSummary"),
    ...provenanceFromDimension(matrix?.runtimeCapability, "engineeringContextMatrix.runtimeCapability"),
    ...Object.values(realityChannels).flatMap(item => item.provenance),
    ...(input.runtime?.provenance ? [normalizeProvenance(input.runtime.provenance, "runtime-capability", runtimeStatus === "AVAILABLE" ? "PROVEN" : "PARTIAL")] : []),
  ];
  const realityStatus = ambiguousIdentity ? "AMBIGUOUS" : worstStatus(Object.values(realityValue).map(item => item.status));
  const engineeringReality = section(realityStatus, realityValue, realityProvenance);

  const baseContinuation = matrix?.continuationDecision !== undefined && matrix.continuationDecision !== "NOT_PROVEN"
    ? matrix.continuationDecision
    : reconciliation?.decision ?? matrix?.continuationDecision ?? "NOT_PROVEN";
  const continuation = architectureInvariantsApplicability === "REQUIRED" && architectureEvaluation.architectureConformance !== "CONFORMANT"
    ? "PM_DECISION_REQUIRED" as const
    : baseContinuation;
  const situationStatuses = [
    matrix?.lifecyclePhase.status ?? "NOT_PROVEN",
    matrix?.deliberationMaturity.status ?? "NOT_PROVEN",
    matrix?.engineeringVisibility.status ?? "UNAVAILABLE",
    matrix === null ? "NOT_PROVEN" : matrix.repositoryReality.goalWorktreeBinding === "STALE" ? "STALE" : matrix.repositoryReality.goalWorktreeBinding === "MISMATCH" ? "AMBIGUOUS" : matrix.repositoryReality.goalWorktreeBinding === "PROVEN" ? "PROVEN" : "PARTIAL",
  ] as LunaProjectionStatus[];
  situationStatuses.push(architectureStatus);
  const situationStatus = ambiguousIdentity ? "AMBIGUOUS" : worstStatus(situationStatuses);
  const situationValue: LunaEngineeringSituationValue = {
    lifecyclePhase: matrix?.lifecyclePhase.value ?? "NOT_PROVEN",
    deliberationMaturity: matrix?.deliberationMaturity.value ?? "NOT_PROVEN",
    engineeringVisibility: matrix?.engineeringVisibility.value ?? "UNAVAILABLE",
    claimCeiling: claimWithCap(matrix?.claimCeiling ?? "NO_LOCAL_REPO_CLAIM", situationStatus),
    continuationDecision: continuation,
    reasons: [
      ...(reconciliation?.reasons ? [...reconciliation.reasons] : []),
      ...(architectureEvaluation.architectureConformance === "ARCHITECTURE_DRIFT" ? ["architecture owner fit is inconsistent with the Goal contract"] : []),
      ...(architectureInvariantsApplicability === "REQUIRED" && architectureEvaluation.architectureConformance === "NOT_PROVEN" ? ["required architecture owner facts are not proven"] : []),
    ],
  };
  const situationProvenance = [
    ...provenanceFromDimension(matrix?.lifecyclePhase, "engineeringContextMatrix.lifecyclePhase"),
    ...provenanceFromDimension(matrix?.deliberationMaturity, "engineeringContextMatrix.deliberationMaturity"),
    ...(reconciliation ? [normalizeProvenance({ sourceReference: "engineering-reconciliation", sourceRevision: reconciliation.contentDigest, observedAt: input.observedAt ?? null, payloadDigest: reconciliation.contentDigest }, "engineering-reconciliation", "PROVEN" as LunaProjectionStatus)] : []),
  ];
  const engineeringSituation = section(situationStatus, situationValue, situationProvenance);

  const completionInput = input.completionContract;
  const completionEvidenceHasProvenance = completionInput?.provenance !== undefined && completionInput.provenance !== null
    || matrix?.evidenceSummary.provenance !== undefined && matrix.evidenceSummary.provenance !== null;
  const completionEvidenceStatus = (candidate: LunaProjectionStatus | undefined): LunaProjectionStatus => {
    const current = candidate ?? "NOT_PROVEN";
    return current === "PROVEN" && !completionEvidenceHasProvenance ? "NOT_PROVEN" : current;
  };
  const completionValue: LunaCompletionContractValue = {
    acceptanceCriteria: completionInput?.acceptanceCriteria ? [...completionInput.acceptanceCriteria] : acceptanceDescriptions(payload?.acceptance),
    requiredTests: completionInput?.requiredTests ? [...completionInput.requiredTests] : [],
    ciEvidence: completionEvidenceStatus(completionInput?.ciEvidence),
    runtimeVerification: completionEvidenceStatus(completionInput?.runtimeVerification),
    independentVerifier: completionEvidenceStatus(completionInput?.independentVerifier),
    evidenceApplicability: completionEvidenceHasProvenance && (completionInput?.evidenceApplicability === "PROVEN" || matrix?.evidenceSummary.value?.applicability === "PROVEN") ? "PROVEN" : "NOT_PROVEN",
    pmAcceptanceCeiling: completionInput?.pmAcceptanceCeiling ?? matrix?.pmAcceptance.acceptedClaimCeiling ?? null,
  };
  const completionStatus = ambiguousIdentity
    ? "AMBIGUOUS"
    : completionInput?.status ?? (completionValue.acceptanceCriteria.length > 0 ? "PARTIAL" : "NOT_PROVEN");
  const completionProvenance = [
    ...(completionInput?.provenance ? [completionInput.provenance] : []),
    ...provenanceFromDimension(matrix?.evidenceSummary, "engineeringContextMatrix.evidenceSummary"),
    ...(payload ? [normalizeProvenance({ sourceReference: "engineering-intent.acceptance", sourceRevision: payload.revisionIdentity.revisionNumber, observedAt: input.observedAt ?? null, payloadDigest: null }, "engineering-intent.acceptance", "PROVEN" as LunaProjectionStatus)] : []),
  ];
  const completionContract = section(completionStatus, completionValue, completionProvenance);

  const preliminaryStatus = worstStatus([workIdentity.status, workIntent.status, engineeringReality.status, engineeringSituation.status, completionContract.status]);
  const matrixClaim = matrix?.claimCeiling ?? "NO_LOCAL_REPO_CLAIM";
  const claimCeiling = claimWithCap(matrixClaim, preliminaryStatus);
  const navigation = {
    ...defaultNavigation(continuation, preliminaryStatus),
    ...(input.navigation ?? {}),
  } satisfies LunaExecutionNavigationValue;
  const navigationProvenance = [normalizeProvenance({
    sourceReference: "engineering-pre-execution-context-projection.policy",
    sourceRevision: ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_VERSION,
    observedAt: input.observedAt ?? null,
    payloadDigest: null,
    freshness: "FRESH",
    applicability: "PROVEN",
  }, "engineering-pre-execution-context-projection.policy", "PROVEN")];
  const executionNavigation = section(preliminaryStatus, navigation, navigationProvenance);
  const allProvenance = uniqueProvenance([
    ...workIdentity.provenance,
    ...workIntent.provenance,
    ...engineeringReality.provenance,
    ...engineeringSituation.provenance,
    ...completionContract.provenance,
    ...executionNavigation.provenance,
  ]);
  const core = {
    kind: ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND,
    version: ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_VERSION,
    status: preliminaryStatus,
    workIdentity,
    workIntent,
    engineeringReality,
    engineeringSituation,
    completionContract,
    executionNavigation,
    navigation,
    claimCeiling,
    continuationDecision: continuation,
    executionAuthority: false as const,
    canGrantExecution: false as const,
    automaticContinuation: false as const,
    architectureInvariantsApplicability,
    architectureInvariants: goalContract?.architectureInvariants ?? null,
    primitiveOwnerFit: architectureEvaluation.primitiveOwnerFit,
    architectureConformance: architectureEvaluation.architectureConformance,
    legacyImplementation: architectureEvaluation.legacyImplementation,
    provenance: allProvenance,
  };
  return { ...core, contentDigest: digestProjection(core) };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function parseStatus(value: unknown, name: string): LunaProjectionStatus {
  if (typeof value !== "string" || !LUNA_PROJECTION_STATUSES.includes(value as LunaProjectionStatus)) throw new Error(`${name} is invalid`);
  return value as LunaProjectionStatus;
}

function parseNullableText(value: unknown, name: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !ID.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function parseStringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !ID.test(item))) throw new Error(`${name} is invalid`);
  return [...value] as string[];
}

function parseProvenance(value: unknown, name: string): LunaProjectionProvenance {
  const root = record(value, name);
  exact(root, ["sourceReference", "sourceRevision", "observedAt", "payloadDigest", "freshness", "applicability"], name);
  const sourceReference = parseNullableText(root.sourceReference, `${name}.sourceReference`);
  if (sourceReference === null || sourceReference.length === 0) throw new Error(`${name}.sourceReference is invalid`);
  if (root.sourceRevision !== null && ((typeof root.sourceRevision === "number" && !Number.isSafeInteger(root.sourceRevision)) || (typeof root.sourceRevision === "string" && !ID.test(root.sourceRevision)) || (typeof root.sourceRevision !== "string" && typeof root.sourceRevision !== "number"))) throw new Error(`${name}.sourceRevision is invalid`);
  if (root.observedAt !== null && (typeof root.observedAt !== "string" || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(root.observedAt) || !Number.isFinite(Date.parse(root.observedAt)))) throw new Error(`${name}.observedAt is invalid`);
  if (root.payloadDigest !== null && (typeof root.payloadDigest !== "string" || !DIGEST.test(root.payloadDigest))) throw new Error(`${name}.payloadDigest is invalid`);
  if (!LUNA_TRUTH_FRESHNESS.includes(root.freshness as LunaTruthFreshness)) throw new Error(`${name}.freshness is invalid`);
  if (!LUNA_TRUTH_APPLICABILITY.includes(root.applicability as LunaTruthApplicability)) throw new Error(`${name}.applicability is invalid`);
  return { sourceReference, sourceRevision: root.sourceRevision as string | number | null, observedAt: root.observedAt as string | null, payloadDigest: (root.payloadDigest as string | null)?.toLowerCase() ?? null, freshness: root.freshness as LunaTruthFreshness, applicability: root.applicability as LunaTruthApplicability };
}

function parseSection<T>(value: unknown, name: string, parseValue: (input: unknown, name: string) => T): LunaProjectionSection<T> {
  const root = record(value, name);
  exact(root, ["status", "value", "provenance"], name);
  const sectionStatus = parseStatus(root.status, `${name}.status`);
  if (!Array.isArray(root.provenance)) throw new Error(`${name}.provenance is invalid`);
  const provenance = root.provenance.map((item, index) => parseProvenance(item, `${name}.provenance[${index}]`));
  const parsedValue = root.value === null ? null : parseValue(root.value, `${name}.value`);
  if (sectionStatus === "PROVEN" && parsedValue === null) throw new Error(`${name}.PROVEN requires value`);
  if (sectionStatus === "PROVEN" && provenance.length === 0) throw new Error(`${name}.PROVEN requires provenance`);
  return { status: sectionStatus, value: parsedValue, provenance };
}

function parseIdentity(value: unknown, name: string): LunaWorkIdentityValue {
  const root = record(value, name);
  exact(root, ["workspaceId", "intentId", "goalId", "goalVersionId", "sessionId", "executionRunId", "repositoryId", "repositoryBindingId", "branch", "worktree", "head", "dirtyStatusDigest", "writerCustody", "activeSourceWriter", "authorityRevision", "runtimeProviderBinding", "repositoryReality"], name);
  for (const key of ["workspaceId", "intentId", "goalId", "goalVersionId", "sessionId", "executionRunId", "repositoryId", "repositoryBindingId", "branch", "worktree", "dirtyStatusDigest", "activeSourceWriter", "runtimeProviderBinding"] as const) parseNullableText(root[key], `${name}.${key}`);
  if (root.head !== null && (typeof root.head !== "string" || !HEAD.test(root.head))) throw new Error(`${name}.head is invalid`);
  if (!LUNA_WRITER_STATUSES.includes(root.writerCustody as LunaWriterCustodyStatus)) throw new Error(`${name}.writerCustody is invalid`);
  if (root.authorityRevision !== null && (typeof root.authorityRevision !== "number" || !Number.isSafeInteger(root.authorityRevision) || root.authorityRevision < 1)) throw new Error(`${name}.authorityRevision is invalid`);
  if (!["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "MISMATCH"].includes(root.repositoryReality as string)) throw new Error(`${name}.repositoryReality is invalid`);
  return root as unknown as LunaWorkIdentityValue;
}

const LUNA_WRITER_STATUSES: readonly LunaWriterCustodyStatus[] = ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"];

function parseIntent(value: unknown, name: string): LunaWorkIntentValue {
  const root = record(value, name);
  exact(root, ["intentId", "revisionId", "state", "problem", "desiredOutcome", "requiredScope", "nonGoals", "acceptanceTarget", "pmNextAction"], name);
  parseNullableText(root.intentId, `${name}.intentId`); parseNullableText(root.revisionId, `${name}.revisionId`); parseNullableText(root.problem, `${name}.problem`); parseNullableText(root.desiredOutcome, `${name}.desiredOutcome`);
  if (typeof root.state !== "string" || (root.state !== "NOT_PROVEN" && !["INTENT_DRAFT", "NEEDS_ENGINEERING_READBACK", "NEEDS_HUMAN_DECISION", "INTENT_READY"].includes(root.state))) throw new Error(`${name}.state is invalid`);
  parseStringList(root.requiredScope, `${name}.requiredScope`); parseStringList(root.nonGoals, `${name}.nonGoals`); parseStringList(root.acceptanceTarget, `${name}.acceptanceTarget`);
  if (!(typeof root.pmNextAction === "string" && ["CONTINUE_DRAFT", "REQUEST_ENGINEERING_READBACK", "REQUEST_HUMAN_DECISION", "ADMIT_GOAL", "READ_GOAL_CONTEXT", "NOT_PROVEN"].includes(root.pmNextAction))) throw new Error(`${name}.pmNextAction is invalid`);
  return root as unknown as LunaWorkIntentValue;
}

function parseChannel(value: unknown, name: string): LunaTruthChannel {
  const root = record(value, name); exact(root, ["status", "summary"], name); return { status: parseStatus(root.status, `${name}.status`), summary: parseNullableText(root.summary, `${name}.summary`) };
}

function parseReality(value: unknown, name: string): LunaEngineeringRealityValue {
  const root = record(value, name); exact(root, ["cloudGovernance", "localEngineering", "remoteScm", "runtime", "evidence"], name);
  return { cloudGovernance: parseChannel(root.cloudGovernance, `${name}.cloudGovernance`), localEngineering: parseChannel(root.localEngineering, `${name}.localEngineering`), remoteScm: parseChannel(root.remoteScm, `${name}.remoteScm`), runtime: parseChannel(root.runtime, `${name}.runtime`), evidence: parseChannel(root.evidence, `${name}.evidence`) };
}

function parseSituation(value: unknown, name: string): LunaEngineeringSituationValue {
  const root = record(value, name); exact(root, ["lifecyclePhase", "deliberationMaturity", "engineeringVisibility", "claimCeiling", "continuationDecision", "reasons"], name);
  if (typeof root.lifecyclePhase !== "string" || !["ENTRY", "DELIBERATION", "EXECUTION", "CLOSEOUT", "NOT_PROVEN"].includes(root.lifecyclePhase)) throw new Error(`${name}.lifecyclePhase is invalid`);
  if (typeof root.deliberationMaturity !== "string" || !["FRAMING", "DIVERGENCE", "CHALLENGE", "CONVERGENCE", "FROZEN", "EXECUTION", "EVIDENCE_FEEDBACK", "NOT_PROVEN"].includes(root.deliberationMaturity)) throw new Error(`${name}.deliberationMaturity is invalid`);
  if (typeof root.engineeringVisibility !== "string" || !["UNAVAILABLE", "IDENTIFIED_ONLY", "PARTIAL_READ", "FRESH_READ", "STALE_READ", "AMBIGUOUS"].includes(root.engineeringVisibility)) throw new Error(`${name}.engineeringVisibility is invalid`);
  if (typeof root.claimCeiling !== "string" || !Object.prototype.hasOwnProperty.call(CLAIM_RANK, root.claimCeiling)) throw new Error(`${name}.claimCeiling is invalid`);
  if (typeof root.continuationDecision !== "string" || !["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED", "NOT_PROVEN"].includes(root.continuationDecision)) throw new Error(`${name}.continuationDecision is invalid`);
  return { lifecyclePhase: root.lifecyclePhase as EngineeringContextLifecyclePhase, deliberationMaturity: root.deliberationMaturity as EngineeringContextDeliberationMaturity, engineeringVisibility: root.engineeringVisibility as EngineeringContextVisibility, claimCeiling: root.claimCeiling as EngineeringContextClaimCeiling, continuationDecision: root.continuationDecision as LunaEngineeringSituationValue["continuationDecision"], reasons: parseStringList(root.reasons, `${name}.reasons`) };
}

function parseCompletion(value: unknown, name: string): LunaCompletionContractValue {
  const root = record(value, name); exact(root, ["acceptanceCriteria", "requiredTests", "ciEvidence", "runtimeVerification", "independentVerifier", "evidenceApplicability", "pmAcceptanceCeiling"], name);
  const acceptanceCriteria = parseStringList(root.acceptanceCriteria, `${name}.acceptanceCriteria`); const requiredTests = parseStringList(root.requiredTests, `${name}.requiredTests`);
  const ciEvidence = parseStatus(root.ciEvidence, `${name}.ciEvidence`); const runtimeVerification = parseStatus(root.runtimeVerification, `${name}.runtimeVerification`); const independentVerifier = parseStatus(root.independentVerifier, `${name}.independentVerifier`);
  if (!LUNA_TRUTH_APPLICABILITY.includes(root.evidenceApplicability as LunaTruthApplicability)) throw new Error(`${name}.evidenceApplicability is invalid`);
  if (root.pmAcceptanceCeiling !== null && (typeof root.pmAcceptanceCeiling !== "string" || !Object.prototype.hasOwnProperty.call(CLAIM_RANK, root.pmAcceptanceCeiling))) throw new Error(`${name}.pmAcceptanceCeiling is invalid`);
  return { acceptanceCriteria, requiredTests, ciEvidence, runtimeVerification, independentVerifier, evidenceApplicability: root.evidenceApplicability as LunaTruthApplicability, pmAcceptanceCeiling: root.pmAcceptanceCeiling as EngineeringContextClaimCeiling | null };
}

function parseNavigation(value: unknown, name: string): LunaExecutionNavigationValue {
  const root = record(value, name); exact(root, ["WHAT_TO_DO", "WHAT_NOT_TO_DO", "HOW_TO_DO_IT", "HOW_TO_PROVE_IT", "WHERE_TO_RESUME"], name);
  for (const key of ["WHAT_TO_DO", "WHAT_NOT_TO_DO", "HOW_TO_DO_IT", "HOW_TO_PROVE_IT", "WHERE_TO_RESUME"] as const) if (typeof root[key] !== "string" || root[key].length === 0) throw new Error(`${name}.${key} is invalid`);
  return root as unknown as LunaExecutionNavigationValue;
}

/** Strict parser and digest verifier for the projection readback. */
export function parseEngineeringPreExecutionContextProjection(input: unknown): LunaPreExecutionContextProjection {
  const root = record(input, "EngineeringPreExecutionContextProjection");
  exact(root, ["kind", "version", "status", "workIdentity", "workIntent", "engineeringReality", "engineeringSituation", "completionContract", "executionNavigation", "navigation", "claimCeiling", "continuationDecision", "executionAuthority", "canGrantExecution", "automaticContinuation", "architectureInvariantsApplicability", "architectureInvariants", "primitiveOwnerFit", "architectureConformance", "legacyImplementation", "provenance", "contentDigest"], "EngineeringPreExecutionContextProjection");
  if (root.kind !== ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND || root.version !== ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_VERSION) throw new Error("unsupported EngineeringPreExecutionContextProjection version");
  const parsedStatus = parseStatus(root.status, "status");
  const workIdentity = parseSection(root.workIdentity, "workIdentity", parseIdentity);
  const workIntent = parseSection(root.workIntent, "workIntent", parseIntent);
  const engineeringReality = parseSection(root.engineeringReality, "engineeringReality", parseReality);
  const engineeringSituation = parseSection(root.engineeringSituation, "engineeringSituation", parseSituation);
  const completionContract = parseSection(root.completionContract, "completionContract", parseCompletion);
  const executionNavigation = parseSection(root.executionNavigation, "executionNavigation", parseNavigation);
  const navigation = parseNavigation(root.navigation, "navigation");
  if (typeof root.claimCeiling !== "string" || !Object.prototype.hasOwnProperty.call(CLAIM_RANK, root.claimCeiling)) throw new Error("claimCeiling is invalid");
  if (typeof root.continuationDecision !== "string" || !["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED", "NOT_PROVEN"].includes(root.continuationDecision)) throw new Error("continuationDecision is invalid");
  if (root.executionAuthority !== false || root.canGrantExecution !== false || root.automaticContinuation !== false) throw new Error("projection authority flags must remain false");
  if (!(root.architectureInvariantsApplicability === "REQUIRED" || root.architectureInvariantsApplicability === "NOT_APPLICABLE" || root.architectureInvariantsApplicability === "NOT_PROVEN")) throw new Error("architectureInvariantsApplicability is invalid");
  const architectureInvariants = root.architectureInvariants === null ? null : parseArchitectureInvariants(root.architectureInvariants);
  if (root.architectureInvariantsApplicability === "REQUIRED" && architectureInvariants === null) throw new Error("required architecture invariants are missing");
  if (root.architectureInvariantsApplicability === "NOT_APPLICABLE" && architectureInvariants !== null) throw new Error("V1 projection cannot carry architecture invariants");
  if (!Array.isArray(root.primitiveOwnerFit)) throw new Error("primitiveOwnerFit is invalid");
  const primitiveOwnerFit = root.primitiveOwnerFit.map((item, index) => {
    const fit = record(item, `primitiveOwnerFit[${index}]`);
    exact(fit, ["invariantId", "capabilityFit", "ownerFit", "reasons"], `primitiveOwnerFit[${index}]`);
    if (typeof fit.invariantId !== "string" || !(ARCHITECTURE_FIT_STATES as readonly string[]).includes(String(fit.capabilityFit)) || !(ARCHITECTURE_FIT_STATES as readonly string[]).includes(String(fit.ownerFit)) || !Array.isArray(fit.reasons) || fit.reasons.some(reason => typeof reason !== "string")) throw new Error(`primitiveOwnerFit[${index}] is invalid`);
    return fit as unknown as PrimitiveOwnerFit;
  });
  if (!ARCHITECTURE_CONFORMANCE_STATES.includes(root.architectureConformance as ArchitectureConformanceState) || !LEGACY_IMPLEMENTATION_STATES.includes(root.legacyImplementation as LegacyImplementationState)) throw new Error("architecture conformance projection is invalid");
  if (root.architectureConformance === "ARCHITECTURE_DRIFT" && root.continuationDecision !== "PM_DECISION_REQUIRED") throw new Error("architecture drift requires PM decision");
  const expectedStatus = worstStatus([workIdentity.status, workIntent.status, engineeringReality.status, engineeringSituation.status, completionContract.status]);
  if (parsedStatus !== expectedStatus || executionNavigation.status !== parsedStatus) throw new Error("projection status is inconsistent with its sections");
  if (engineeringSituation.value && root.continuationDecision !== engineeringSituation.value.continuationDecision) throw new Error("continuationDecision does not match engineeringSituation");
  if (engineeringSituation.value && claimWithCap(engineeringSituation.value.claimCeiling, engineeringSituation.status) !== engineeringSituation.value.claimCeiling) throw new Error("engineeringSituation claimCeiling exceeds its status cap");
  if (executionNavigation.value && canonicalJson(executionNavigation.value) !== canonicalJson(navigation)) throw new Error("navigation does not match executionNavigation");
  if (claimWithCap(root.claimCeiling as EngineeringContextClaimCeiling, parsedStatus) !== root.claimCeiling) throw new Error("claimCeiling exceeds the projection status cap");
  if (!Array.isArray(root.provenance)) throw new Error("provenance is invalid");
  const provenance = root.provenance.map((item, index) => parseProvenance(item, `provenance[${index}]`));
  if (parsedStatus === "PROVEN" && provenance.length === 0) throw new Error("PROVEN projection requires provenance");
  if (typeof root.contentDigest !== "string" || !DIGEST.test(root.contentDigest)) throw new Error("contentDigest is invalid");
  const parsed = { kind: ENGINEERING_PRE_EXECUTION_CONTEXT_PROJECTION_KIND, version: 1 as const, status: parsedStatus, workIdentity, workIntent, engineeringReality, engineeringSituation, completionContract, executionNavigation, navigation, claimCeiling: root.claimCeiling as EngineeringContextClaimCeiling, continuationDecision: root.continuationDecision as LunaPreExecutionContextProjection["continuationDecision"], executionAuthority: false as const, canGrantExecution: false as const, automaticContinuation: false as const, architectureInvariantsApplicability: root.architectureInvariantsApplicability as LunaArchitectureProjection["architectureInvariantsApplicability"], architectureInvariants, primitiveOwnerFit, architectureConformance: root.architectureConformance as ArchitectureConformanceState, legacyImplementation: root.legacyImplementation as LegacyImplementationState, provenance, contentDigest: root.contentDigest.toLowerCase() };
  const { contentDigest: _ignored, ...withoutDigest } = parsed;
  if (digestProjection(withoutDigest) !== parsed.contentDigest) throw new Error("contentDigest mismatch");
  return parsed;
}

export function engineeringPreExecutionContextProjectionDigest(value: LunaPreExecutionContextProjection): string {
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return digestProjection(withoutDigest);
}
