import type { GoalAcceptanceClaim, GoalProofObligation } from "./goalContractV2.js";
import type { ResourceBalance } from "./resourceLedger.js";

export const CLAIM_EPISTEMIC_STATES = ["UNVERIFIED", "SUPPORTED", "CONTRADICTED"] as const;
export type ClaimEpistemicState = typeof CLAIM_EPISTEMIC_STATES[number];
export type ClaimStatus = ClaimEpistemicState;
export const CLAIM_STATES = CLAIM_EPISTEMIC_STATES;

/** These are classification dimensions, not additional epistemic states. */
export const CLAIM_CLASSIFICATION_REASONS = [
  "NONE",
  "INSUFFICIENT_EVIDENCE",
  "STALE_EVIDENCE",
  "SCOPE_MISMATCH",
  "NOT_APPLICABLE",
  "HISTORICAL_BLOCKED_NOT_MAPPED",
] as const;
export type ClaimClassificationReason = typeof CLAIM_CLASSIFICATION_REASONS[number];

export const CLAIM_APPLICABILITY = ["APPLICABLE", "NOT_APPLICABLE"] as const;
export type ClaimApplicability = typeof CLAIM_APPLICABILITY[number];

export const CLAIM_CRITICALITIES = ["CRITICAL", "REQUIRED", "OPTIONAL"] as const;
export type ClaimCriticality = typeof CLAIM_CRITICALITIES[number];

export interface Claim {
  id: string;
  goalId: string;
  claimKey: string;
  proposition: string;
  scope: unknown;
  /** Necessity for closure, deliberately independent from criticality. */
  required: boolean;
  criticality: ClaimCriticality;
  applicability: ClaimApplicability;
  epistemicState: ClaimEpistemicState;
  sourceV1State: string | null;
  classificationReason: ClaimClassificationReason;
  createdAt?: string;
  updatedAt?: string;
}

export interface EvidenceItem {
  id: string;
  goalId: string;
  evidenceClass: string;
  payloadDigest: string;
  observedAt: string;
  freshnessExpiresAt: string | null;
  provenance: Record<string, unknown>;
  scope: unknown;
  sourceRef: string | null;
  artifactRefs: readonly string[];
}

export interface Verification {
  id: string;
  goalId: string;
  claimId: string;
  epistemicState: ClaimEpistemicState;
  classificationReason: ClaimClassificationReason;
  sourceV1State: string | null;
  evidenceItemIds: readonly string[];
  evaluatedAt: string;
  verifierId: string | null;
  verifierVersion: string | null;
  independent: boolean;
  complete: boolean;
  fresh: boolean;
  obligationIds: readonly string[];
}

export const CLAIM_EVIDENCE_RELATIONS = ["SUPPORTS", "CONTRADICTS", "SATISFIES"] as const;
export type ClaimEvidenceRelation = typeof CLAIM_EVIDENCE_RELATIONS[number];

export interface ClaimEvidenceEdge {
  id: string;
  goalId: string;
  claimId: string;
  evidenceItemId: string;
  relation: ClaimEvidenceRelation;
  createdAt?: string;
}

export interface HistoricalCriterionProjection {
  epistemicState: ClaimEpistemicState;
  applicability: ClaimApplicability;
  sourceV1State: string;
  classificationReason: ClaimClassificationReason;
}

export interface GoalClosureInput {
  claims: readonly Claim[];
  proofObligations?: readonly GoalProofObligation[];
  verifications: readonly Verification[];
  evidenceItems: readonly EvidenceItem[];
  claimEvidenceEdges?: readonly ClaimEvidenceEdge[];
  authoritySensitiveState?: "RECONCILED" | "UNRECONCILED" | "UNKNOWN";
  freshRealityJoin?: "MATCH" | "MISMATCH" | "UNKNOWN";
  unknownIrreversibleEffect?: boolean;
  humanApprovalRequired?: boolean;
  humanApprovalSatisfied?: boolean;
  /** Durable ledger readback; open reservations keep closure unachieved. */
  resourceBalances?: readonly ResourceBalance[];
  declaredLimitations?: readonly string[];
  now?: Date | number | string;
}

export type GoalCanonicalClosureDisposition =
  | "ACTIVE"
  | "CLOSED_PASS"
  | "CLOSED_PASS_WITH_DECLARED_LIMITS"
  | "CLOSED_NOT_ACHIEVED"
  | "CANCELLED";

export interface GoalClosureEvaluation {
  disposition: GoalCanonicalClosureDisposition;
  accepted: boolean;
  criticalClaimsSupported: boolean;
  requiredClaimsSupported: boolean;
  criticalContradictions: readonly string[];
  unresolvedObligations: readonly string[];
  reasonCodes: readonly string[];
  limitations: readonly string[];
}

export type GoalClaimCoverageState = "COMPLETE" | "PARTIAL" | "CONFLICTED" | "NOT_APPLICABLE";

/** Derived read-only projection. `coverageNumerator/Denominator` count
 * applicable required Goal claims only; proof obligations are reported as a
 * separate dimension so unlike units are never combined into one ratio.
 * `closureCoverageState` also accounts for critical claims and every declared
 * proof obligation, matching the closure evaluator's completeness boundary.
 */
export interface GoalClaimCoverageProjection {
  coverageNumerator: number;
  coverageDenominator: number;
  coverageRatio: number | null;
  coverageState: GoalClaimCoverageState;
  unresolvedRequiredClaimIds: readonly string[];
  conflictedRequiredClaimIds: readonly string[];
  requiredObligationCount: number;
  satisfiedObligationCount: number;
  obligationCoverageRatio: number | null;
  unresolvedObligationIds: readonly string[];
  conflictedCriticalClaimIds: readonly string[];
  closureCoverageState: GoalClaimCoverageState;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, max = 4096): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const result = value.trim();
  if (!result || result.length > max) throw new Error(`${name} must be bounded and non-empty`);
  return result;
}

function digest(value: unknown, name: string): string {
  const result = text(value, name, 128).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`${name} must be a SHA-256 digest`);
  return result;
}

function iso(value: unknown, name: string): string {
  const result = text(value, name, 64);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an ISO timestamp`);
  return new Date(result).toISOString();
}

function enumValue<T extends readonly string[]>(value: unknown, values: T, name: string): T[number] {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : value;
  if (!(values as readonly unknown[]).includes(normalized)) throw new Error(`${name} is invalid`);
  return normalized as T[number];
}

function list(value: unknown, name: string, max = 256): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${name} must be a bounded array`);
  return value.map((entry, index) => text(entry, `${name}[${index}]`, 1024));
}

function scopeValue(value: unknown, name: string): unknown {
  if (!value || typeof value !== "object") throw new Error(`${name} must be an object or array`);
  return value;
}

export function parseClaim(input: unknown): Claim {
  const root = record(input, "claim");
  const allowed = ["id", "claimId", "goalId", "claimKey", "proposition", "scope", "required", "criticality", "applicability", "epistemicState", "state", "status", "sourceV1State", "classificationReason", "createdAt", "updatedAt"];
  for (const key of Object.keys(root)) if (!allowed.includes(key)) throw new Error(`claim contains unknown field ${key}`);
  const id = text(root.id ?? root.claimId, "claim.id", 256);
  if (root.required !== undefined && typeof root.required !== "boolean") throw new Error("claim.required must be boolean");
  const state = enumValue(root.epistemicState ?? root.state ?? root.status ?? "UNVERIFIED", CLAIM_EPISTEMIC_STATES, "claim.epistemicState");
  const criticality = enumValue(root.criticality, CLAIM_CRITICALITIES, "claim.criticality");
  const applicability = enumValue(root.applicability ?? "APPLICABLE", CLAIM_APPLICABILITY, "claim.applicability");
  const classificationReason = enumValue(root.classificationReason ?? "NONE", CLAIM_CLASSIFICATION_REASONS, "claim.classificationReason");
  return {
    id,
    goalId: text(root.goalId, "claim.goalId", 256),
    claimKey: text(root.claimKey ?? id, "claim.claimKey", 256),
    proposition: text(root.proposition, "claim.proposition"),
    scope: scopeValue(root.scope ?? {}, "claim.scope"),
    required: root.required === undefined ? criticality !== "OPTIONAL" : root.required === true,
    criticality,
    applicability,
    epistemicState: state,
    sourceV1State: root.sourceV1State === null || root.sourceV1State === undefined ? null : text(root.sourceV1State, "claim.sourceV1State", 128),
    classificationReason,
    ...(root.createdAt === undefined ? {} : { createdAt: iso(root.createdAt, "claim.createdAt") }),
    ...(root.updatedAt === undefined ? {} : { updatedAt: iso(root.updatedAt, "claim.updatedAt") }),
  };
}

export function parseEvidenceItem(input: unknown): EvidenceItem {
  const root = record(input, "evidenceItem");
  const allowed = ["id", "evidenceId", "goalId", "evidenceClass", "payloadDigest", "observedAt", "freshnessExpiresAt", "provenance", "scope", "sourceRef", "artifactRefs"];
  for (const key of Object.keys(root)) if (!allowed.includes(key)) throw new Error(`evidenceItem contains unknown field ${key}`);
  return {
    id: text(root.id ?? root.evidenceId, "evidenceItem.id", 256),
    goalId: text(root.goalId, "evidenceItem.goalId", 256),
    evidenceClass: text(root.evidenceClass, "evidenceItem.evidenceClass", 256),
    payloadDigest: digest(root.payloadDigest, "evidenceItem.payloadDigest"),
    observedAt: iso(root.observedAt, "evidenceItem.observedAt"),
    freshnessExpiresAt: root.freshnessExpiresAt === null || root.freshnessExpiresAt === undefined ? null : iso(root.freshnessExpiresAt, "evidenceItem.freshnessExpiresAt"),
    provenance: record(root.provenance ?? {}, "evidenceItem.provenance"),
    scope: scopeValue(root.scope ?? {}, "evidenceItem.scope"),
    sourceRef: root.sourceRef === null || root.sourceRef === undefined ? null : text(root.sourceRef, "evidenceItem.sourceRef", 1024),
    artifactRefs: root.artifactRefs === undefined ? [] : list(root.artifactRefs, "evidenceItem.artifactRefs"),
  };
}

export function parseVerification(input: unknown): Verification {
  const root = record(input, "verification");
  const allowed = ["id", "verificationId", "goalId", "claimId", "epistemicState", "state", "status", "classificationReason", "sourceV1State", "evidenceItemIds", "evidenceIds", "evaluatedAt", "verifierId", "verifierVersion", "independent", "complete", "fresh", "obligationIds"];
  for (const key of Object.keys(root)) if (!allowed.includes(key)) throw new Error(`verification contains unknown field ${key}`);
  return {
    id: text(root.id ?? root.verificationId, "verification.id", 256),
    goalId: text(root.goalId, "verification.goalId", 256),
    claimId: text(root.claimId, "verification.claimId", 256),
    epistemicState: enumValue(root.epistemicState ?? root.state ?? root.status ?? "UNVERIFIED", CLAIM_EPISTEMIC_STATES, "verification.epistemicState"),
    classificationReason: enumValue(root.classificationReason ?? "NONE", CLAIM_CLASSIFICATION_REASONS, "verification.classificationReason"),
    sourceV1State: root.sourceV1State === null || root.sourceV1State === undefined ? null : text(root.sourceV1State, "verification.sourceV1State", 128),
    evidenceItemIds: list(root.evidenceItemIds ?? root.evidenceIds ?? [], "verification.evidenceItemIds"),
    evaluatedAt: iso(root.evaluatedAt, "verification.evaluatedAt"),
    verifierId: root.verifierId === null || root.verifierId === undefined ? null : text(root.verifierId, "verification.verifierId", 256),
    verifierVersion: root.verifierVersion === null || root.verifierVersion === undefined ? null : text(root.verifierVersion, "verification.verifierVersion", 128),
    independent: root.independent === undefined ? false : root.independent === true,
    complete: root.complete === undefined ? false : root.complete === true,
    fresh: root.fresh === undefined ? true : root.fresh === true,
    obligationIds: root.obligationIds === undefined ? [] : list(root.obligationIds, "verification.obligationIds"),
  };
}

export function parseClaimEvidenceEdge(input: unknown): ClaimEvidenceEdge {
  const root = record(input, "claimEvidenceEdge");
  const allowed = ["id", "goalId", "claimId", "evidenceItemId", "evidenceId", "relation", "createdAt"];
  for (const key of Object.keys(root)) if (!allowed.includes(key)) throw new Error(`claimEvidenceEdge contains unknown field ${key}`);
  return {
    id: text(root.id, "claimEvidenceEdge.id", 256),
    goalId: text(root.goalId, "claimEvidenceEdge.goalId", 256),
    claimId: text(root.claimId, "claimEvidenceEdge.claimId", 256),
    evidenceItemId: text(root.evidenceItemId ?? root.evidenceId, "claimEvidenceEdge.evidenceItemId", 256),
    relation: enumValue(root.relation, CLAIM_EVIDENCE_RELATIONS, "claimEvidenceEdge.relation"),
    ...(root.createdAt === undefined ? {} : { createdAt: iso(root.createdAt, "claimEvidenceEdge.createdAt") }),
  };
}

export function projectHistoricalCriterionState(sourceV1State: unknown): HistoricalCriterionProjection {
  const source = text(sourceV1State, "sourceV1State", 128).toUpperCase();
  if (source === "PASS") return { epistemicState: "SUPPORTED", applicability: "APPLICABLE", sourceV1State: source, classificationReason: "NONE" };
  if (source === "NOT_EVALUATED") return { epistemicState: "UNVERIFIED", applicability: "APPLICABLE", sourceV1State: source, classificationReason: "INSUFFICIENT_EVIDENCE" };
  if (source === "FAIL") return { epistemicState: "CONTRADICTED", applicability: "APPLICABLE", sourceV1State: source, classificationReason: "NONE" };
  if (source === "BLOCKED") {
    // BLOCKED is a historical provider/runtime state, not an epistemic
    // result. Preserve it without pretending that a claim was evaluated.
    return { epistemicState: "UNVERIFIED", applicability: "APPLICABLE", sourceV1State: source, classificationReason: "HISTORICAL_BLOCKED_NOT_MAPPED" };
  }
  throw new Error(`unsupported historical criterion state ${source}`);
}

export const projectHistoricalCriterionToClaim = projectHistoricalCriterionState;

function asMillis(value: Date | number | string | undefined): number {
  if (value === undefined) return Date.now();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error("now must be a Date, epoch, or ISO timestamp");
  return parsed;
}

function latestVerification(claimId: string, verifications: readonly Verification[]): Verification | undefined {
  return verifications.filter((item) => item.claimId === claimId).sort((left, right) => Date.parse(right.evaluatedAt) - Date.parse(left.evaluatedAt))[0];
}

function evidenceFor(verification: Verification, evidenceItems: readonly EvidenceItem[]): EvidenceItem[] {
  const ids = new Set(verification.evidenceItemIds);
  return evidenceItems.filter((item) => ids.has(item.id));
}

function evidenceFresh(item: EvidenceItem, now: number): boolean {
  return item.freshnessExpiresAt === null || Date.parse(item.freshnessExpiresAt) > now;
}

function claimSupported(claimId: string, verifications: readonly Verification[], evidenceItems: readonly EvidenceItem[], now: number): boolean {
  const verification = latestVerification(claimId, verifications);
  const evidence = verification ? evidenceFor(verification, evidenceItems) : [];
  return verification?.epistemicState === "SUPPORTED" && verification.fresh && evidence.length > 0 && evidence.every((item) => evidenceFresh(item, now));
}

function contradictedClaimIds(input: GoalClosureInput): Set<string> {
  const edgeContradictions = new Set((input.claimEvidenceEdges ?? []).filter((edge) => edge.relation === "CONTRADICTS").map((edge) => edge.claimId));
  for (const claim of input.claims) {
    if (latestVerification(claim.id, input.verifications)?.epistemicState === "CONTRADICTED") edgeContradictions.add(claim.id);
  }
  return edgeContradictions;
}

function obligationSatisfied(obligation: GoalProofObligation, verification: Verification, evidence: readonly EvidenceItem[], now: number): boolean {
  if (obligation.claimId !== verification.claimId || verification.epistemicState !== "SUPPORTED") return false;
  if (!verification.obligationIds.includes(obligation.obligationId)) return false;
  if (evidence.length === 0) return false;
  const allowedClasses = new Set(obligation.acceptableEvidenceClasses);
  if (allowedClasses.size > 0 && !evidence.some((item) => allowedClasses.has(item.evidenceClass))) return false;
  if (typeof obligation.freshnessRequirement === "object" && obligation.freshnessRequirement !== null) {
    const required = obligation.freshnessRequirement.required;
    if (required === true && !evidence.every((item) => evidenceFresh(item, now))) return false;
    const maxAgeMs = obligation.freshnessRequirement.maxAgeMs;
    if (typeof maxAgeMs === "number" && Number.isFinite(maxAgeMs) && maxAgeMs >= 0 && evidence.some((item) => now - Date.parse(item.observedAt) > maxAgeMs)) return false;
  } else if (obligation.freshnessRequirement === "REQUIRED" && !evidence.every((item) => evidenceFresh(item, now))) return false;
  if (typeof obligation.independenceRequirement === "object" && obligation.independenceRequirement !== null) {
    if (obligation.independenceRequirement.required === true && !verification.independent) return false;
  } else if (obligation.independenceRequirement === "REQUIRED" && !verification.independent) return false;
  if (typeof obligation.completenessRequirement === "object" && obligation.completenessRequirement !== null) {
    if (obligation.completenessRequirement.required === true && !verification.complete) return false;
  } else if (obligation.completenessRequirement === "REQUIRED" && !verification.complete) return false;
  return verification.fresh;
}

/** Evaluate normal closure from durable claim/evidence facts only. */
export function evaluateGoalClosure(input: GoalClosureInput): GoalClosureEvaluation {
  const now = asMillis(input.now);
  const applicable = input.claims.filter((claim) => claim.applicability === "APPLICABLE");
  const requiredClaims = applicable.filter((claim) => claim.required === true);
  const criticalClaims = applicable.filter((claim) => claim.criticality === "CRITICAL");
  const contradictions = contradictedClaimIds(input);
  const criticalContradictions = criticalClaims.filter((claim) => contradictions.has(claim.id)).map((claim) => claim.id);
  const requiredContradictions = requiredClaims.filter((claim) => contradictions.has(claim.id)).map((claim) => claim.id);
  const staleClaims = applicable.filter((claim) => {
    const verification = latestVerification(claim.id, input.verifications);
    if (!verification || verification.epistemicState !== "SUPPORTED") return false;
    return !verification.fresh || !evidenceFor(verification, input.evidenceItems).every((item) => evidenceFresh(item, now));
  }).map((claim) => claim.id);
  const criticalClaimsSupported = criticalClaims.every((claim) => claimSupported(claim.id, input.verifications, input.evidenceItems, now));
  const requiredClaimsSupported = requiredClaims.every((claim) => claimSupported(claim.id, input.verifications, input.evidenceItems, now));
  const unresolvedObligations = (input.proofObligations ?? []).filter((obligation) => {
    const verification = latestVerification(obligation.claimId, input.verifications);
    return !verification || !obligationSatisfied(obligation, verification, evidenceFor(verification, input.evidenceItems), now);
  }).map((obligation) => obligation.obligationId);
  const reasons: string[] = [];
  if (criticalContradictions.length > 0) reasons.push("CRITICAL_CONTRADICTION");
  if (requiredContradictions.length > 0 && criticalContradictions.length === 0) reasons.push("REQUIRED_CONTRADICTION");
  if (!criticalClaimsSupported) reasons.push("CRITICAL_CLAIM_UNSUPPORTED");
  if (!requiredClaimsSupported) reasons.push("REQUIRED_CLAIM_UNSUPPORTED");
  if (staleClaims.length > 0) reasons.push("STALE_EVIDENCE");
  if (unresolvedObligations.length > 0) reasons.push("PROOF_OBLIGATION_UNRESOLVED");
  if (input.unknownIrreversibleEffect) reasons.push("UNKNOWN_IRREVERSIBLE_EFFECT");
  if (input.authoritySensitiveState !== "RECONCILED") reasons.push("AUTHORITY_NOT_RECONCILED");
  if (input.freshRealityJoin !== "MATCH") reasons.push("FRESH_REALITY_JOIN_MISMATCH");
  if (input.humanApprovalRequired && !input.humanApprovalSatisfied) reasons.push("HUMAN_APPROVAL_REQUIRED");
  if ((input.resourceBalances ?? []).some((balance) => balance.reserved > 0)) reasons.push("OPEN_RESOURCE_RESERVATION");
  const limitations = (input.declaredLimitations ?? []).map((value) => value.trim()).filter(Boolean);
  const accepted = reasons.length === 0;
  if (accepted && limitations.length > 0) {
    return { disposition: "CLOSED_PASS_WITH_DECLARED_LIMITS", accepted: true, criticalClaimsSupported, requiredClaimsSupported, criticalContradictions, unresolvedObligations, reasonCodes: ["DECLARED_LIMITATIONS"], limitations };
  }
  if (accepted) return { disposition: "CLOSED_PASS", accepted: true, criticalClaimsSupported, requiredClaimsSupported, criticalContradictions, unresolvedObligations, reasonCodes: [], limitations: [] };
  return { disposition: "CLOSED_NOT_ACHIEVED", accepted: false, criticalClaimsSupported, requiredClaimsSupported, criticalContradictions, unresolvedObligations, reasonCodes: reasons, limitations };
}

/** Project bounded Goal-claim coverage from the same source facts used by
 * `evaluateGoalClosure`; this is observational and grants no closure authority.
 */
export function projectGoalClaimCoverage(input: GoalClosureInput): GoalClaimCoverageProjection {
  const now = asMillis(input.now);
  const applicableClaims = input.claims.filter((claim) => claim.applicability === "APPLICABLE");
  const requiredClaims = applicableClaims.filter((claim) => claim.required === true);
  const criticalClaims = applicableClaims.filter((claim) => claim.criticality === "CRITICAL");
  const contradictions = contradictedClaimIds(input);
  const conflictedRequiredClaimIds = requiredClaims.filter((claim) => contradictions.has(claim.id)).map((claim) => claim.id);
  const conflictedCriticalClaimIds = criticalClaims.filter((claim) => contradictions.has(claim.id)).map((claim) => claim.id);
  const unresolvedRequiredClaimIds = requiredClaims.filter((claim) => !claimSupported(claim.id, input.verifications, input.evidenceItems, now) || contradictions.has(claim.id)).map((claim) => claim.id);
  const coverageNumerator = requiredClaims.length - unresolvedRequiredClaimIds.length;
  const coverageDenominator = requiredClaims.length;
  const obligations = input.proofObligations ?? [];
  const obligationIds = obligations.map((obligation) => obligation.obligationId);
  if (new Set(obligationIds).size !== obligationIds.length) throw new Error("INVALID_GOAL_CLAIM_COVERAGE: duplicate proof obligation id");
  const unresolvedObligationIds = obligations.filter((obligation) => {
    const verification = latestVerification(obligation.claimId, input.verifications);
    return !verification || !obligationSatisfied(obligation, verification, evidenceFor(verification, input.evidenceItems), now);
  }).map((obligation) => obligation.obligationId);
  const requiredObligationCount = obligations.length;
  const satisfiedObligationCount = requiredObligationCount - unresolvedObligationIds.length;
  const criticalClaimsSupported = criticalClaims.every((claim) => claimSupported(claim.id, input.verifications, input.evidenceItems, now));
  const coverageState: GoalClaimCoverageState = conflictedRequiredClaimIds.length > 0
    ? "CONFLICTED"
    : coverageDenominator === 0
      ? "NOT_APPLICABLE"
      : coverageNumerator === coverageDenominator ? "COMPLETE" : "PARTIAL";
  const closureCoverageState: GoalClaimCoverageState = conflictedRequiredClaimIds.length > 0 || conflictedCriticalClaimIds.length > 0
    ? "CONFLICTED"
    : coverageDenominator === 0 && criticalClaims.length === 0 && requiredObligationCount === 0
      ? "NOT_APPLICABLE"
      : unresolvedRequiredClaimIds.length > 0 || !criticalClaimsSupported || unresolvedObligationIds.length > 0
        ? "PARTIAL"
        : "COMPLETE";
  return {
    coverageNumerator,
    coverageDenominator,
    coverageRatio: coverageDenominator === 0 ? null : coverageNumerator / coverageDenominator,
    coverageState,
    unresolvedRequiredClaimIds,
    conflictedRequiredClaimIds,
    requiredObligationCount,
    satisfiedObligationCount,
    obligationCoverageRatio: requiredObligationCount === 0 ? null : satisfiedObligationCount / requiredObligationCount,
    unresolvedObligationIds,
    conflictedCriticalClaimIds,
    closureCoverageState,
  };
}

export const evaluateClaimGraphClosure = evaluateGoalClosure;
