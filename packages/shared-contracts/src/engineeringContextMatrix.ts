import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const ENGINEERING_CONTEXT_MATRIX_KIND = "planloop.engineering-context-matrix" as const;
export const ENGINEERING_CONTEXT_MATRIX_VERSION = 1 as const;

export const ENGINEERING_CONTEXT_DIMENSION_STATUSES = ["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "UNAVAILABLE", "AMBIGUOUS"] as const;
export type EngineeringContextDimensionStatus = typeof ENGINEERING_CONTEXT_DIMENSION_STATUSES[number];

export const ENGINEERING_CONTEXT_LIFECYCLE_PHASES = ["ENTRY", "DELIBERATION", "EXECUTION", "CLOSEOUT", "NOT_PROVEN"] as const;
export type EngineeringContextLifecyclePhase = typeof ENGINEERING_CONTEXT_LIFECYCLE_PHASES[number];

export const ENGINEERING_CONTEXT_DELIBERATION_MATURITIES = ["FRAMING", "DIVERGENCE", "CHALLENGE", "CONVERGENCE", "FROZEN", "EXECUTION", "EVIDENCE_FEEDBACK", "NOT_PROVEN"] as const;
export type EngineeringContextDeliberationMaturity = typeof ENGINEERING_CONTEXT_DELIBERATION_MATURITIES[number];

export const ENGINEERING_CONTEXT_VISIBILITY_STATES = ["UNAVAILABLE", "IDENTIFIED_ONLY", "PARTIAL_READ", "FRESH_READ", "STALE_READ", "AMBIGUOUS"] as const;
export type EngineeringContextVisibility = typeof ENGINEERING_CONTEXT_VISIBILITY_STATES[number];

export const ENGINEERING_CONTEXT_RUNTIME_STATES = ["AVAILABLE", "RESTRICTED", "HIDDEN", "DISCONNECTED", "NOT_PROVEN"] as const;
export type EngineeringContextRuntimeCapability = typeof ENGINEERING_CONTEXT_RUNTIME_STATES[number];

export const ENGINEERING_CONTEXT_CLAIM_LEVELS = [
  "NO_LOCAL_REPO_CLAIM",
  "IDENTIFIED_ONLY",
  "PARTIAL_REPO_EVIDENCE",
  "FRESH_REPO_EVIDENCE",
  "VERIFIED_EVIDENCE",
  "EXECUTION_EVIDENCE",
] as const;
export type EngineeringContextClaimCeiling = typeof ENGINEERING_CONTEXT_CLAIM_LEVELS[number];

export const ENGINEERING_CONTEXT_PM_ACCEPTANCE_STATES = ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS", "NOT_ACCEPTED", "NOT_PROVEN"] as const;
export type EngineeringContextPmAcceptanceStatus = typeof ENGINEERING_CONTEXT_PM_ACCEPTANCE_STATES[number];

export const ENGINEERING_CONTEXT_CONSISTENCY_STATES = ["CONSISTENT", "MIXED", "NOT_PROVEN"] as const;
export type EngineeringContextConsistency = typeof ENGINEERING_CONTEXT_CONSISTENCY_STATES[number];

export const ENGINEERING_CONTEXT_CONTINUATION_STATES = ["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED"] as const;
export type EngineeringContextContinuationState = typeof ENGINEERING_CONTEXT_CONTINUATION_STATES[number];

export interface EngineeringContextSourceProvenance {
  readonly sourceReference: string;
  readonly sourceRevision: string | number | null;
  readonly observedAt: string | null;
  readonly payloadDigest: string | null;
}

export interface EngineeringContextDimension<T> {
  readonly status: EngineeringContextDimensionStatus;
  readonly value: T | null;
  readonly provenance: EngineeringContextSourceProvenance | null;
}

export interface EngineeringContextWorkIdentity {
  readonly goalId?: string;
  readonly goalVersionId?: string;
  readonly sessionId?: string;
  readonly executionRunId?: string;
  readonly repositoryBindingId?: string;
}

export interface EngineeringContextEvidenceSummary {
  readonly provenance: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  readonly freshness: "FRESH" | "STALE" | "NOT_PROVEN";
  readonly coverage: "COMPLETE" | "PARTIAL" | "NOT_PROVEN";
  readonly applicability: "PROVEN" | "NOT_PROVEN";
  readonly verification: "PROVEN" | "NOT_PROVEN";
  readonly runtimeExecution: "PROVEN" | "NOT_PROVEN";
}

export interface EngineeringContextAuthoritySummary {
  readonly pm: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
  readonly goal: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
  readonly writer: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
  readonly reviewer: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
  readonly runtime: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
  /** Observed from existing authority; this does not grant authority. */
  readonly observedExecutionAuthorization: "AUTHORIZED" | "NOT_AUTHORIZED" | "NOT_PROVEN";
}

export interface EngineeringContextRuntimeDetails {
  readonly desktopInstalled: boolean | null;
  readonly desktopRunning: boolean | null;
  readonly mcpReachable: boolean | null;
  readonly providerChatBound: boolean | null;
  readonly localEngineeringServiceAvailable: boolean | null;
}

export interface EngineeringContextEnvironmentBinding {
  readonly repositoryId?: string;
  readonly repositoryBindingId?: string;
  readonly branch?: string;
  readonly worktree?: string;
  readonly head?: string;
  readonly deviceId?: string;
  readonly toolchain?: string;
  readonly runtime?: string;
  readonly deployment?: string;
}

export interface EngineeringContextCorrelationFacts {
  readonly currentGoalVersionId?: string | null;
  readonly authorityGoalVersionId?: string | null;
  readonly evidenceGoalVersionId?: string | null;
  readonly currentRepositoryBindingId?: string | null;
  readonly authorityRepositoryBindingId?: string | null;
  readonly evidenceRepositoryBindingId?: string | null;
  readonly environmentRepositoryBindingId?: string | null;
  readonly evidenceHead?: string | null;
  readonly environmentHead?: string | null;
  readonly authorityDeviceId?: string | null;
  readonly environmentDeviceId?: string | null;
  readonly authorityWorktree?: string | null;
  readonly environmentWorktree?: string | null;
}

/** Repository/worktree facts used by readonly projections; never authority. */
export interface EngineeringContextRepositoryReality {
  readonly observationCoherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  readonly worktreeIdentity: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  readonly goalWorktreeBinding: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "STALE" | "MISMATCH";
}

export interface EngineeringContextMatrixInput {
  readonly workIdentity?: EngineeringContextDimension<EngineeringContextWorkIdentity>;
  readonly lifecyclePhase?: EngineeringContextDimension<EngineeringContextLifecyclePhase>;
  readonly deliberationMaturity?: EngineeringContextDimension<EngineeringContextDeliberationMaturity>;
  readonly engineeringVisibility?: EngineeringContextDimension<EngineeringContextVisibility>;
  readonly evidenceSummary?: EngineeringContextDimension<EngineeringContextEvidenceSummary>;
  readonly authoritySummary?: EngineeringContextDimension<EngineeringContextAuthoritySummary>;
  readonly runtimeCapability?: EngineeringContextDimension<EngineeringContextRuntimeCapability> & { readonly details?: EngineeringContextRuntimeDetails };
  readonly environmentBinding?: EngineeringContextDimension<EngineeringContextEnvironmentBinding>;
  readonly correlation?: EngineeringContextCorrelationFacts;
  readonly repositoryReality?: EngineeringContextRepositoryReality;
  readonly existingContinuationResult?: { readonly state: EngineeringContextContinuationState; readonly provenance: EngineeringContextSourceProvenance };
  readonly pmAcceptance?: { readonly status: EngineeringContextPmAcceptanceStatus; readonly acceptedClaimCeiling: EngineeringContextClaimCeiling | null; readonly provenance: EngineeringContextSourceProvenance | null };
}

export interface EngineeringContextPmAcceptance {
  readonly status: EngineeringContextPmAcceptanceStatus;
  readonly acceptedClaimCeiling: EngineeringContextClaimCeiling | null;
  readonly provenance: EngineeringContextSourceProvenance | null;
}

export interface EngineeringContextMatrix {
  readonly kind: typeof ENGINEERING_CONTEXT_MATRIX_KIND;
  readonly version: typeof ENGINEERING_CONTEXT_MATRIX_VERSION;
  readonly workIdentity: EngineeringContextDimension<EngineeringContextWorkIdentity>;
  readonly lifecyclePhase: EngineeringContextDimension<EngineeringContextLifecyclePhase>;
  readonly deliberationMaturity: EngineeringContextDimension<EngineeringContextDeliberationMaturity>;
  readonly engineeringVisibility: EngineeringContextDimension<EngineeringContextVisibility>;
  readonly evidenceSummary: EngineeringContextDimension<EngineeringContextEvidenceSummary>;
  readonly authoritySummary: EngineeringContextDimension<EngineeringContextAuthoritySummary>;
  readonly runtimeCapability: EngineeringContextDimension<EngineeringContextRuntimeCapability> & { readonly details: EngineeringContextRuntimeDetails | null };
  readonly environmentBinding: EngineeringContextDimension<EngineeringContextEnvironmentBinding>;
  readonly claimCeiling: EngineeringContextClaimCeiling;
  readonly pmAcceptance: EngineeringContextPmAcceptance;
  readonly continuationDecision: EngineeringContextContinuationState | "NOT_PROVEN";
  readonly consistency: EngineeringContextConsistency;
  readonly repositoryReality: EngineeringContextRepositoryReality;
  readonly provenance: readonly EngineeringContextSourceProvenance[];
  readonly projectionAuthority: { readonly canGrantExecution: false };
  readonly contentDigest: string;
}

const CLAIM_RANK: Readonly<Record<EngineeringContextClaimCeiling, number>> = {
  NO_LOCAL_REPO_CLAIM: 0,
  IDENTIFIED_ONLY: 1,
  PARTIAL_REPO_EVIDENCE: 2,
  FRESH_REPO_EVIDENCE: 3,
  VERIFIED_EVIDENCE: 4,
  EXECUTION_EVIDENCE: 5,
};

function digest(value: unknown): string {
  return createHash("sha256").update(Buffer.from(canonicalContractBytes("ENGINEERING_CONTEXT_MATRIX", [["payload", JSON.stringify(value)]]))).digest("hex");
}

function dimension<T>(value: EngineeringContextDimension<T> | undefined, fallback: EngineeringContextDimension<T>): EngineeringContextDimension<T> {
  const resolved = value ?? fallback;
  if (resolved.status === "PROVEN" && resolved.provenance === null) throw new Error("PROVEN context dimension requires provenance");
  return resolved;
}

function notProven<T>(): EngineeringContextDimension<T> {
  return { status: "NOT_PROVEN", value: null, provenance: null };
}

function comparablePairs(facts: EngineeringContextCorrelationFacts | undefined): Array<[string, string]> {
  if (!facts) return [];
  const pairs: Array<[string, string]> = [
    [facts.currentGoalVersionId ?? "", facts.authorityGoalVersionId ?? ""],
    [facts.currentGoalVersionId ?? "", facts.evidenceGoalVersionId ?? ""],
    [facts.currentRepositoryBindingId ?? "", facts.authorityRepositoryBindingId ?? ""],
    [facts.currentRepositoryBindingId ?? "", facts.evidenceRepositoryBindingId ?? ""],
    [facts.currentRepositoryBindingId ?? "", facts.environmentRepositoryBindingId ?? ""],
    [facts.evidenceHead ?? "", facts.environmentHead ?? ""],
    [facts.authorityDeviceId ?? "", facts.environmentDeviceId ?? ""],
    [facts.authorityWorktree ?? "", facts.environmentWorktree ?? ""],
  ];
  return pairs.filter(([left, right]) => left.length > 0 && right.length > 0);
}

export function deriveEngineeringContextConsistency(facts?: EngineeringContextCorrelationFacts): EngineeringContextConsistency {
  const pairs = comparablePairs(facts);
  if (pairs.some(([left, right]) => left !== right)) return "MIXED";
  return pairs.length > 0 ? "CONSISTENT" : "NOT_PROVEN";
}

export function deriveEngineeringContextClaimCeiling(input: {
  readonly visibility: EngineeringContextVisibility;
  readonly evidence: EngineeringContextEvidenceSummary;
  readonly runtime: EngineeringContextRuntimeCapability;
  readonly consistency: EngineeringContextConsistency;
  readonly repositoryReality?: EngineeringContextRepositoryReality;
}): EngineeringContextClaimCeiling {
  const { visibility, evidence, runtime, consistency } = input;
  if (visibility === "UNAVAILABLE" || visibility === "AMBIGUOUS") return "NO_LOCAL_REPO_CLAIM";
  if (visibility === "IDENTIFIED_ONLY") return "IDENTIFIED_ONLY";
  if (visibility !== "FRESH_READ" || consistency !== "CONSISTENT" || evidence.coverage !== "COMPLETE" || evidence.freshness !== "FRESH") {
    return "PARTIAL_REPO_EVIDENCE";
  }
  // Missing repository/worktree facts are not evidence.  Keep the claim
  // ceiling fail-closed until every required correlation is proven.
  const repositoryReality = input.repositoryReality ?? {
    observationCoherence: "NOT_PROVEN" as const,
    worktreeIdentity: "NOT_PROVEN" as const,
    goalWorktreeBinding: "NOT_PROVEN" as const,
  };
  if (repositoryReality.observationCoherence !== "COHERENT" || repositoryReality.worktreeIdentity !== "PROVEN" || repositoryReality.goalWorktreeBinding !== "PROVEN") {
    return "PARTIAL_REPO_EVIDENCE";
  }
  if (evidence.verification !== "PROVEN" || evidence.applicability !== "PROVEN") return "FRESH_REPO_EVIDENCE";
  if (evidence.runtimeExecution !== "PROVEN" || runtime !== "AVAILABLE") return "VERIFIED_EVIDENCE";
  return "EXECUTION_EVIDENCE";
}

function assertPmAcceptance(pm: EngineeringContextPmAcceptance, ceiling: EngineeringContextClaimCeiling): void {
  if ((pm.status === "ACCEPTED" || pm.status === "ACCEPTED_WITH_DECLARED_LIMITS") && !pm.acceptedClaimCeiling) throw new Error("PM acceptance requires acceptedClaimCeiling");
  if (pm.acceptedClaimCeiling && CLAIM_RANK[pm.acceptedClaimCeiling] > CLAIM_RANK[ceiling]) throw new Error("PM acceptance cannot manufacture a stronger evidence ceiling");
  if (pm.status !== "ACCEPTED" && pm.status !== "ACCEPTED_WITH_DECLARED_LIMITS" && pm.acceptedClaimCeiling !== null) throw new Error("non-accepted PM state cannot carry acceptedClaimCeiling");
}

export function buildEngineeringContextMatrix(input: EngineeringContextMatrixInput): EngineeringContextMatrix {
  const workIdentity = dimension(input.workIdentity, notProven<EngineeringContextWorkIdentity>());
  const lifecyclePhase = dimension(input.lifecyclePhase, notProven<EngineeringContextLifecyclePhase>());
  const deliberationMaturity = dimension(input.deliberationMaturity, notProven<EngineeringContextDeliberationMaturity>());
  const engineeringVisibility = dimension(input.engineeringVisibility, { status: "UNAVAILABLE", value: "UNAVAILABLE", provenance: null } as EngineeringContextDimension<EngineeringContextVisibility>);
  const evidenceSummary = dimension(input.evidenceSummary, notProven<EngineeringContextEvidenceSummary>());
  const authoritySummary = dimension(input.authoritySummary, notProven<EngineeringContextAuthoritySummary>());
  const runtimeInput = input.runtimeCapability;
  const runtimeCapability = { ...dimension(runtimeInput, { status: "NOT_PROVEN", value: "NOT_PROVEN", provenance: null } as EngineeringContextDimension<EngineeringContextRuntimeCapability>), details: runtimeInput?.details ?? null };
  const environmentBinding = dimension(input.environmentBinding, notProven<EngineeringContextEnvironmentBinding>());
  const consistency = deriveEngineeringContextConsistency(input.correlation);
  const repositoryReality = input.repositoryReality ?? {
    observationCoherence: "NOT_PROVEN" as const,
    worktreeIdentity: "NOT_PROVEN" as const,
    goalWorktreeBinding: "NOT_PROVEN" as const,
  };
  const evidence = evidenceSummary.value ?? { provenance: "NOT_PROVEN", freshness: "NOT_PROVEN", coverage: "NOT_PROVEN", applicability: "NOT_PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" };
  const runtime = runtimeCapability.value ?? "NOT_PROVEN";
  const claimCeiling = deriveEngineeringContextClaimCeiling({ visibility: engineeringVisibility.value ?? "UNAVAILABLE", evidence, runtime, consistency, repositoryReality });
  const pmAcceptance = input.pmAcceptance ?? { status: "NOT_PROVEN" as const, acceptedClaimCeiling: null, provenance: null };
  assertPmAcceptance(pmAcceptance, claimCeiling);
  const continuationDecision: EngineeringContextMatrix["continuationDecision"] = input.existingContinuationResult?.state ?? "NOT_PROVEN";
  const provenance = [workIdentity, lifecyclePhase, deliberationMaturity, engineeringVisibility, evidenceSummary, authoritySummary, runtimeCapability, environmentBinding, ...(input.existingContinuationResult ? [{ status: "PROVEN" as const, value: null, provenance: input.existingContinuationResult.provenance }] : [])]
    .map(item => item.provenance).filter((item): item is EngineeringContextSourceProvenance => item !== null);
  const core = {
    kind: ENGINEERING_CONTEXT_MATRIX_KIND,
    version: ENGINEERING_CONTEXT_MATRIX_VERSION,
    workIdentity,
    lifecyclePhase,
    deliberationMaturity,
    engineeringVisibility,
    evidenceSummary,
    authoritySummary,
    runtimeCapability,
    environmentBinding,
    claimCeiling,
    pmAcceptance,
    continuationDecision,
    consistency,
    repositoryReality,
    provenance,
    projectionAuthority: { canGrantExecution: false as const },
  };
  return { ...core, contentDigest: digest(core) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function assertSource(value: unknown, name: string): void {
  if (value === null) return;
  if (!isRecord(value)) throw new Error(`${name} is invalid`);
  assertExactKeys(value, ["sourceReference", "sourceRevision", "observedAt", "payloadDigest"], name);
  if (typeof value.sourceReference !== "string" || value.sourceReference.trim().length === 0) throw new Error(`${name}.sourceReference is invalid`);
  if (value.sourceRevision !== null && typeof value.sourceRevision !== "string" && typeof value.sourceRevision !== "number") throw new Error(`${name}.sourceRevision is invalid`);
  if (value.observedAt !== null && (typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt)))) throw new Error(`${name}.observedAt is invalid`);
  if (value.payloadDigest !== null && (typeof value.payloadDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(value.payloadDigest))) throw new Error(`${name}.payloadDigest is invalid`);
}

function assertDimensionShape(value: unknown, name: string, extraKeys: readonly string[] = []): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${name} is invalid`);
  assertExactKeys(value, ["status", "value", "provenance", ...extraKeys], name);
  if (!(ENGINEERING_CONTEXT_DIMENSION_STATUSES as readonly unknown[]).includes(value.status)) throw new Error(`${name}.status is invalid`);
  assertSource(value.provenance, `${name}.provenance`);
  if (value.status === "PROVEN" && value.provenance === null) throw new Error(`${name}.provenance is required for PROVEN status`);
  return value;
}

function assertEnum(value: unknown, values: readonly string[], name: string): void {
  if (!(values as readonly unknown[]).includes(value)) throw new Error(`${name} is invalid`);
}

export function parseEngineeringContextMatrix(input: unknown): EngineeringContextMatrix {
  if (!isRecord(input)) throw new Error("Invalid EngineeringContextMatrix");
  const allowed = new Set(["kind", "version", "workIdentity", "lifecyclePhase", "deliberationMaturity", "engineeringVisibility", "evidenceSummary", "authoritySummary", "runtimeCapability", "environmentBinding", "claimCeiling", "pmAcceptance", "continuationDecision", "consistency", "repositoryReality", "provenance", "projectionAuthority", "contentDigest"]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`EngineeringContextMatrix contains unknown field ${key}`);
  if (input.kind !== ENGINEERING_CONTEXT_MATRIX_KIND || input.version !== ENGINEERING_CONTEXT_MATRIX_VERSION) throw new Error("Unsupported EngineeringContextMatrix version");
  const dimensions = [
    ["workIdentity", input.workIdentity],
    ["lifecyclePhase", input.lifecyclePhase],
    ["deliberationMaturity", input.deliberationMaturity],
    ["engineeringVisibility", input.engineeringVisibility],
    ["evidenceSummary", input.evidenceSummary],
    ["authoritySummary", input.authoritySummary],
    ["runtimeCapability", input.runtimeCapability],
    ["environmentBinding", input.environmentBinding],
  ] as const;
  for (const [name, value] of dimensions) assertDimensionShape(value, name, name === "runtimeCapability" ? ["details"] : []);
  const lifecycle = input.lifecyclePhase as unknown as EngineeringContextDimension<EngineeringContextLifecyclePhase>;
  if (lifecycle.value !== null) assertEnum(lifecycle.value, ENGINEERING_CONTEXT_LIFECYCLE_PHASES, "lifecyclePhase.value");
  const deliberation = input.deliberationMaturity as unknown as EngineeringContextDimension<EngineeringContextDeliberationMaturity>;
  if (deliberation.value !== null) assertEnum(deliberation.value, ENGINEERING_CONTEXT_DELIBERATION_MATURITIES, "deliberationMaturity.value");
  const visibility = input.engineeringVisibility as unknown as EngineeringContextDimension<EngineeringContextVisibility>;
  if (visibility.value !== null) assertEnum(visibility.value, ENGINEERING_CONTEXT_VISIBILITY_STATES, "engineeringVisibility.value");
  const repositoryReality = input.repositoryReality;
  if (!isRecord(repositoryReality)) throw new Error("repositoryReality is invalid");
  assertExactKeys(repositoryReality, ["observationCoherence", "worktreeIdentity", "goalWorktreeBinding"], "repositoryReality");
  assertEnum(repositoryReality.observationCoherence, ["COHERENT", "PARTIAL", "NOT_PROVEN"], "repositoryReality.observationCoherence");
  assertEnum(repositoryReality.worktreeIdentity, ["PROVEN", "PARTIAL", "NOT_PROVEN"], "repositoryReality.worktreeIdentity");
  assertEnum(repositoryReality.goalWorktreeBinding, ["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "MISMATCH"], "repositoryReality.goalWorktreeBinding");
  const evidenceDimension = input.evidenceSummary as unknown as EngineeringContextDimension<EngineeringContextEvidenceSummary>;
  if (evidenceDimension.value !== null) {
    if (!isRecord(evidenceDimension.value)) throw new Error("evidenceSummary.value is invalid");
    assertExactKeys(evidenceDimension.value, ["provenance", "freshness", "coverage", "applicability", "verification", "runtimeExecution"], "evidenceSummary.value");
    assertEnum(evidenceDimension.value.provenance, ["PROVEN", "PARTIAL", "NOT_PROVEN"], "evidenceSummary.value.provenance");
    assertEnum(evidenceDimension.value.freshness, ["FRESH", "STALE", "NOT_PROVEN"], "evidenceSummary.value.freshness");
    assertEnum(evidenceDimension.value.coverage, ["COMPLETE", "PARTIAL", "NOT_PROVEN"], "evidenceSummary.value.coverage");
    assertEnum(evidenceDimension.value.applicability, ["PROVEN", "NOT_PROVEN"], "evidenceSummary.value.applicability");
    assertEnum(evidenceDimension.value.verification, ["PROVEN", "NOT_PROVEN"], "evidenceSummary.value.verification");
    assertEnum(evidenceDimension.value.runtimeExecution, ["PROVEN", "NOT_PROVEN"], "evidenceSummary.value.runtimeExecution");
  }
  const authorityDimension = input.authoritySummary as unknown as EngineeringContextDimension<EngineeringContextAuthoritySummary>;
  if (authorityDimension.value !== null) {
    if (!isRecord(authorityDimension.value)) throw new Error("authoritySummary.value is invalid");
    assertExactKeys(authorityDimension.value, ["pm", "goal", "writer", "reviewer", "runtime", "observedExecutionAuthorization"], "authoritySummary.value");
    for (const key of ["pm", "goal", "writer", "reviewer", "runtime", "observedExecutionAuthorization"]) assertEnum(authorityDimension.value[key], ["AUTHORIZED", "NOT_AUTHORIZED", "NOT_PROVEN"], `authoritySummary.value.${key}`);
  }
  const runtimeDimension = input.runtimeCapability as unknown as EngineeringContextDimension<EngineeringContextRuntimeCapability> & { details?: EngineeringContextRuntimeDetails | null };
  if (runtimeDimension.value !== null) assertEnum(runtimeDimension.value, ENGINEERING_CONTEXT_RUNTIME_STATES, "runtimeCapability.value");
  if (runtimeDimension.details !== undefined && runtimeDimension.details !== null) {
    if (!isRecord(runtimeDimension.details)) throw new Error("runtimeCapability.details is invalid");
    assertExactKeys(runtimeDimension.details, ["desktopInstalled", "desktopRunning", "mcpReachable", "providerChatBound", "localEngineeringServiceAvailable"], "runtimeCapability.details");
    for (const key of ["desktopInstalled", "desktopRunning", "mcpReachable", "providerChatBound", "localEngineeringServiceAvailable"]) if (runtimeDimension.details[key] !== null && typeof runtimeDimension.details[key] !== "boolean") throw new Error(`runtimeCapability.details.${key} is invalid`);
  }
  const workIdentityDimension = input.workIdentity as unknown as EngineeringContextDimension<EngineeringContextWorkIdentity>;
  const environmentDimension = input.environmentBinding as unknown as EngineeringContextDimension<EngineeringContextEnvironmentBinding>;
  if (workIdentityDimension.value !== null && !isRecord(workIdentityDimension.value)) throw new Error("workIdentity.value is invalid");
  if (environmentDimension.value !== null && !isRecord(environmentDimension.value)) throw new Error("environmentBinding.value is invalid");
  if (!isRecord(input.projectionAuthority)) throw new Error("EngineeringContextMatrix projection authority is invalid");
  assertExactKeys(input.projectionAuthority, ["canGrantExecution"], "projectionAuthority");
  if (input.projectionAuthority.canGrantExecution !== false) throw new Error("EngineeringContextMatrix projection authority is invalid");
  if (!Array.isArray(input.provenance)) throw new Error("EngineeringContextMatrix provenance is invalid");
  if (!(ENGINEERING_CONTEXT_CLAIM_LEVELS as readonly unknown[]).includes(input.claimCeiling)) throw new Error("EngineeringContextMatrix claim ceiling is invalid");
  if (!(ENGINEERING_CONTEXT_CONSISTENCY_STATES as readonly unknown[]).includes(input.consistency)) throw new Error("EngineeringContextMatrix consistency is invalid");
  if (input.continuationDecision !== "NOT_PROVEN" && !(ENGINEERING_CONTEXT_CONTINUATION_STATES as readonly unknown[]).includes(input.continuationDecision)) throw new Error("EngineeringContextMatrix continuation decision is invalid");
  if (!isRecord(input.pmAcceptance)) throw new Error("EngineeringContextMatrix PM acceptance is invalid");
  assertExactKeys(input.pmAcceptance, ["status", "acceptedClaimCeiling", "provenance"], "pmAcceptance");
  if (!(ENGINEERING_CONTEXT_PM_ACCEPTANCE_STATES as readonly unknown[]).includes(input.pmAcceptance.status)) throw new Error("EngineeringContextMatrix PM acceptance is invalid");
  if (input.pmAcceptance.acceptedClaimCeiling !== null && !(ENGINEERING_CONTEXT_CLAIM_LEVELS as readonly unknown[]).includes(input.pmAcceptance.acceptedClaimCeiling)) throw new Error("EngineeringContextMatrix accepted claim ceiling is invalid");
  if (typeof input.contentDigest !== "string" || !/^[a-f0-9]{64}$/u.test(input.contentDigest)) throw new Error("EngineeringContextMatrix digest is invalid");
  const { contentDigest: _digest, ...core } = input as unknown as EngineeringContextMatrix & { contentDigest: string };
  if (digest(core) !== input.contentDigest) throw new Error("EngineeringContextMatrix digest mismatch");
  assertPmAcceptance(input.pmAcceptance as unknown as EngineeringContextPmAcceptance, input.claimCeiling as EngineeringContextClaimCeiling);
  return input as unknown as EngineeringContextMatrix;
}

export function engineeringContextMatrixDigest(value: EngineeringContextMatrix): string {
  const { contentDigest: _digest, ...core } = value;
  return digest(core);
}
