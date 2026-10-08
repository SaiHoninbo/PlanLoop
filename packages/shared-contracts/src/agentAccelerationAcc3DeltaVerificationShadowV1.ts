import {
  evaluateEngineeringEvidenceApplicability,
  type EngineeringCurrentEvidenceContext,
  type EngineeringEvidenceDependencies,
  type EngineeringEvidenceApplicabilityResult,
} from "./engineeringContextReconciliation.js";
import type { GoalProofObligation } from "./goalContractV2.js";
import type { Verification, GoalClaimCoverageProjection } from "./claimEvidence.js";

export const IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1 = [
  "UNKNOWN_DEPENDENCY", "DYNAMIC_LOADING", "REFLECTION", "GENERATED_CODE", "SCHEMA_BOUNDARY_CHANGE",
  "MISSING_TEST_MAPPING", "MISSING_SOURCE_DEPENDENCY", "NOT_PROVEN_APPLICABILITY",
] as const;
export type ImpactScopedVerificationFallbackV1 = typeof IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1[number];
export type ImpactScopedVerificationReasonV1 = ImpactScopedVerificationFallbackV1
  | "INPUT_INVALID" | "CONTEXT_MISMATCH" | "PROJECTION_ERROR" | "PROJECTION_TIMEOUT" | "MODE_NOT_ALLOWED";

export interface ImpactScopedVerificationContextV1 {
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly authorityRevision: number;
  /** Captured after Normal completion; the provider cannot rewind freshness. */
  readonly observedAt: string;
  /** Existing Normal verifier lane identities, never inferred test filenames. */
  readonly normalVerifierLaneIds: readonly string[];
}

export interface ImpactScopedObservationSourceV1 {
  readonly sourceRefs: readonly string[];
  readonly sourceRevision: string | number;
  readonly sourceDigest: string;
}

export interface ImpactScopedVerificationProjectionV1 {
  readonly contractVersion: 1;
  readonly context: ImpactScopedVerificationContextV1;
  readonly current: EngineeringCurrentEvidenceContext;
  /** Projection of existing Goal proof obligations, not a new obligation authority. */
  readonly obligations: readonly (Pick<GoalProofObligation, "obligationId" | "claimId" | "acceptableEvidenceClasses"> & { readonly persistedClaimId: string })[];
  readonly testMappings: readonly (ImpactScopedObservationSourceV1 & {
    readonly obligationId: string;
    readonly verifierLaneIds: readonly string[];
  })[];
  readonly evidence: readonly (ImpactScopedObservationSourceV1 & {
    readonly obligationId: string;
    readonly claimId: string;
    readonly evidenceItemId: string;
    readonly verificationId: string;
    readonly evidenceDigest: string;
    readonly verificationDigest: string;
    readonly verificationClaimId: string;
    readonly verificationEvidenceItemIds: readonly string[];
    readonly verificationObligationIds: readonly string[];
    readonly latestForClaim: boolean;
    readonly evidenceClass: string;
    /** Conservative V1 reuse requires all four existing Verification predicates. */
    readonly verificationQuality: Pick<Verification, "epistemicState" | "fresh" | "independent" | "complete">;
    readonly sourceDependencyCoverage: "COMPLETE" | "NOT_PROVEN";
    readonly dependencies: EngineeringEvidenceDependencies;
  })[];
  /** Existing coverage must already account for the Goal's proof requirements. */
  readonly obligationCoverage: ImpactScopedObservationSourceV1 & Pick<GoalClaimCoverageProjection,
    "unresolvedObligationIds" | "unresolvedRequiredClaimIds" | "conflictedRequiredClaimIds" | "conflictedCriticalClaimIds"> & {
    readonly goalVersionId: string;
    readonly observedAt: string;
  };
  readonly boundaryAssessment: ImpactScopedObservationSourceV1 & {
    readonly coverage: "COMPLETE" | "NOT_PROVEN";
    readonly observedAt: string;
    /** Exact inventory assessed by the existing mapping source, not discovered here. */
    readonly assessedChangedPaths: readonly string[];
    readonly reasons: readonly ImpactScopedVerificationFallbackV1[];
  };
}

export interface ImpactScopedVerificationObligationPlanV1 {
  readonly obligationId: string;
  readonly claimId: string;
  readonly disposition: "REQUIRED" | "REUSABLE" | "NOT_PROVEN";
  readonly verifierLaneIds: readonly string[];
  readonly applicability: EngineeringEvidenceApplicabilityResult | null;
  readonly reasonCodes: readonly ImpactScopedVerificationFallbackV1[];
}

export interface ImpactScopedVerificationOmissionProofV1 {
  readonly verifierLaneId: string;
  readonly obligations: readonly {
    readonly obligationId: string;
    readonly evidenceItemId: string;
    readonly verificationId: string;
    readonly evidenceDigest: string;
    readonly verificationDigest: string;
    readonly applicabilityDigest: string;
    readonly declaredSourcePaths: readonly string[];
    readonly evidenceSource: ImpactScopedObservationSourceV1;
    readonly mappingSource: ImpactScopedObservationSourceV1;
  }[];
}

export interface ImpactScopedVerificationShadowPlanV1 {
  readonly contractVersion: 1;
  readonly mode: "DISABLED" | "SHADOW";
  readonly context: ImpactScopedVerificationContextV1 | null;
  readonly disposition: "DISABLED" | "PROPOSED_MINIMUM_VERIFIER_SET" | "EXPAND_SCOPE";
  readonly obligations: readonly ImpactScopedVerificationObligationPlanV1[];
  readonly normalVerifierLaneIds: readonly string[];
  readonly proposedVerifierLaneIds: readonly string[];
  readonly proposedOmissions: readonly ImpactScopedVerificationOmissionProofV1[];
  readonly reasonCodes: readonly ImpactScopedVerificationReasonV1[];
  readonly normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED";
  readonly verificationReductionActive: false;
  readonly executionControl: "NONE";
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const CONTEXT_KEYS = ["goalId", "repositoryId", "executionRunId", "authorityRevision", "observedAt", "normalVerifierLaneIds"] as const;
const DEPENDENCY_KEYS = ["goalVersionId", "repositoryBindingId", "head", "branch", "worktree", "deviceId", "environmentId", "toolchain", "runtime", "authorityRevision", "sourcePaths", "observedAt", "expiresAt", "maxAgeMs"] as const;
const CURRENT_KEYS = ["goalVersionId", "repositoryBindingId", "head", "branch", "worktree", "deviceId", "environmentId", "toolchain", "runtime", "authorityRevision", "changedPaths", "asOf", "now"] as const;
const SOURCE_KEYS = ["sourceRefs", "sourceRevision", "sourceDigest"] as const;
const sortedSet = (values: readonly string[]): string[] => [...new Set(values)].sort();
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const id = (value: unknown): value is string => typeof value === "string" && ID.test(value);

/** Bounded immutable data only. Accessors and arbitrary provider objects are rejected. */
function detached(value: unknown, budget = { left: 60_000 }, depth = 0): unknown {
  if (--budget.left < 0 || depth > 10) throw new Error("INPUT_INVALID");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string" && value.length <= 4_096) return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object") throw new Error("INPUT_INVALID");
  const descriptors = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !Object.hasOwn(descriptors[key], "value"))) throw new Error("INPUT_INVALID");
  if (Array.isArray(value)) {
    const length = descriptors.length?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 2_048 || keys.length !== length + 1) throw new Error("INPUT_INVALID");
    return Object.freeze(Array.from({ length }, (_, i) => {
      const descriptor = descriptors[String(i)];
      if (!descriptor) throw new Error("INPUT_INVALID");
      return detached(descriptor.value, budget, depth + 1);
    }));
  }
  if (keys.length > 64) throw new Error("INPUT_INVALID");
  return Object.freeze(Object.fromEntries((keys as string[]).map(key => [key, detached(descriptors[key].value, budget, depth + 1)])));
}

function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INPUT_INVALID");
  const raw = value as Record<string, unknown>;
  if (required.some(key => !Object.hasOwn(raw, key)) || Object.keys(raw).some(key => !required.includes(key) && !optional.includes(key))) throw new Error("INPUT_INVALID");
  return raw;
}

function list(value: unknown, valid: (item: unknown) => item is string = id, allowEmpty = true): readonly string[] {
  if (!Array.isArray(value) || value.length > 2_048 || (!allowEmpty && value.length === 0) || value.some(item => !valid(item))) throw new Error("INPUT_INVALID");
  return Object.freeze(sortedSet(value));
}

function path(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= 512
    && value.trim() === value && value.normalize("NFC") === value
    && !/[\\\u0000-\u001f\u007f*?\[\]]/u.test(value)
    && value.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

function source(value: Record<string, unknown>): ImpactScopedObservationSourceV1 | null {
  try {
    const sourceRefs = list(value.sourceRefs, id, false);
    const revision = value.sourceRevision;
    if (!(id(revision) || (Number.isSafeInteger(revision) && (revision as number) > 0)) || typeof value.sourceDigest !== "string" || !SHA256.test(value.sourceDigest)) return null;
    return Object.freeze({ sourceRefs, sourceRevision: revision as string | number, sourceDigest: value.sourceDigest });
  } catch { return null; }
}

function context(value: unknown): ImpactScopedVerificationContextV1 {
  const raw = record(value, CONTEXT_KEYS);
  if (![raw.goalId, raw.repositoryId, raw.executionRunId].every(id) || !Number.isSafeInteger(raw.authorityRevision) || (raw.authorityRevision as number) < 1 || !timestamp(raw.observedAt)) throw new Error("INPUT_INVALID");
  return Object.freeze({ goalId: raw.goalId as string, repositoryId: raw.repositoryId as string, executionRunId: raw.executionRunId as string,
    authorityRevision: raw.authorityRevision as number, observedAt: raw.observedAt as string, normalVerifierLaneIds: list(raw.normalVerifierLaneIds) });
}

function dependencyShape(raw: Record<string, unknown>): boolean {
  for (const key of ["goalVersionId", "repositoryBindingId", "deviceId", "environmentId"] as const) if (raw[key] !== undefined && !id(raw[key])) return false;
  for (const key of ["branch", "worktree", "toolchain", "runtime"] as const) if (raw[key] !== undefined && (typeof raw[key] !== "string" || !(raw[key] as string).trim() || /[\u0000-\u001f\u007f]/u.test(raw[key] as string))) return false;
  if (raw.head !== undefined && (typeof raw.head !== "string" || !HEAD.test(raw.head))) return false;
  return raw.authorityRevision === undefined || (Number.isSafeInteger(raw.authorityRevision) && (raw.authorityRevision as number) > 0);
}

export function expandImpactScopedVerificationShadowV1(
  expected: ImpactScopedVerificationContextV1 | null,
  reasons: readonly ImpactScopedVerificationReasonV1[],
  obligations: readonly ImpactScopedVerificationObligationPlanV1[] = [],
): ImpactScopedVerificationShadowPlanV1 {
  let safeContext: ImpactScopedVerificationContextV1 | null = null;
  let safePlans: readonly ImpactScopedVerificationObligationPlanV1[] = [];
  let safeReasons: readonly ImpactScopedVerificationReasonV1[] = ["INPUT_INVALID"];
  try {
    if (expected) safeContext = context(detached(expected));
    safePlans = detached(obligations) as readonly ImpactScopedVerificationObligationPlanV1[];
    safeReasons = list(detached(reasons)) as readonly ImpactScopedVerificationReasonV1[];
  } catch { /* Public fallback accepts only detached observation data. */ }
  return Object.freeze({ contractVersion: 1, mode: "SHADOW", context: safeContext, disposition: "EXPAND_SCOPE",
    obligations: safePlans, normalVerifierLaneIds: safeContext?.normalVerifierLaneIds ?? Object.freeze([]),
    proposedVerifierLaneIds: safeContext?.normalVerifierLaneIds ?? Object.freeze([]), proposedOmissions: Object.freeze([]),
    reasonCodes: safeReasons,
    normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED", verificationReductionActive: false, executionControl: "NONE" });
}

/** Uses exact declared dependency paths; it neither discovers tests nor compiles an impact graph. */
export function evaluateImpactScopedDeltaVerificationShadowV1(
  mode: unknown,
  projection: unknown,
  expectedContext: ImpactScopedVerificationContextV1 | null,
): ImpactScopedVerificationShadowPlanV1 {
  let expected: ImpactScopedVerificationContextV1 | null = null;
  try {
    if (expectedContext) expected = context(detached(expectedContext));
    if (mode !== "SHADOW") return Object.freeze({ ...expandImpactScopedVerificationShadowV1(expected, mode === "DISABLED" ? [] : ["MODE_NOT_ALLOWED"]), mode: "DISABLED", disposition: "DISABLED" });
    if (!expected) return expandImpactScopedVerificationShadowV1(null, ["CONTEXT_MISMATCH"]);
    const input = record(detached(projection), ["contractVersion", "context", "current", "obligations", "testMappings", "evidence", "obligationCoverage", "boundaryAssessment"]);
    const actual = context(input.context);
    if (input.contractVersion !== 1 || ["goalId", "repositoryId", "executionRunId", "authorityRevision", "observedAt"].some(key => actual[key as keyof ImpactScopedVerificationContextV1] !== expected![key as keyof ImpactScopedVerificationContextV1])
      || actual.normalVerifierLaneIds.join("\u0000") !== expected.normalVerifierLaneIds.join("\u0000")) return expandImpactScopedVerificationShadowV1(expected, ["CONTEXT_MISMATCH"]);
    const fallbacks = new Set<ImpactScopedVerificationFallbackV1>();
    const current = record(input.current, [], CURRENT_KEYS);
    if (!dependencyShape(current) || current.authorityRevision !== expected.authorityRevision || !id(current.goalVersionId) || !id(current.repositoryBindingId)
      || typeof current.head !== "string" || !HEAD.test(current.head) || current.asOf !== expected.observedAt) fallbacks.add("NOT_PROVEN_APPLICABILITY");
    let changedPaths: readonly string[] | null = null;
    try { changedPaths = list(current.changedPaths, path); } catch { fallbacks.add("UNKNOWN_DEPENDENCY"); }
    const assessment = record(input.boundaryAssessment, ["coverage", "observedAt", "assessedChangedPaths", "reasons", ...SOURCE_KEYS]);
    if (assessment.coverage !== "COMPLETE" || assessment.observedAt !== expected.observedAt || !source(assessment)) fallbacks.add("UNKNOWN_DEPENDENCY");
    try {
      if (!changedPaths || list(assessment.assessedChangedPaths, path).join("\u0000") !== changedPaths.join("\u0000")) fallbacks.add("UNKNOWN_DEPENDENCY");
    } catch { fallbacks.add("UNKNOWN_DEPENDENCY"); }
    if (!Array.isArray(assessment.reasons) || assessment.reasons.some(reason => !(IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1 as readonly unknown[]).includes(reason))) fallbacks.add("UNKNOWN_DEPENDENCY");
    else for (const reason of assessment.reasons) fallbacks.add(reason as ImpactScopedVerificationFallbackV1);
    if (!Array.isArray(input.obligations) || !Array.isArray(input.testMappings) || !Array.isArray(input.evidence)) throw new Error("INPUT_INVALID");
    const obligations = input.obligations.map(value => {
      const row = record(value, ["obligationId", "claimId", "persistedClaimId", "acceptableEvidenceClasses"]);
      if (!id(row.obligationId) || !id(row.claimId) || !id(row.persistedClaimId)) throw new Error("INPUT_INVALID");
      return { obligationId: row.obligationId, claimId: row.claimId, persistedClaimId: row.persistedClaimId, acceptableEvidenceClasses: list(row.acceptableEvidenceClasses, id, false) };
    }).sort((a, b) => a.obligationId < b.obligationId ? -1 : a.obligationId > b.obligationId ? 1 : 0);
    if (new Set(obligations.map(row => row.obligationId)).size !== obligations.length) throw new Error("INPUT_INVALID");
    const obligationIds = new Set(obligations.map(row => row.obligationId));
    const mappings = new Map<string, { laneIds: readonly string[]; source: ImpactScopedObservationSourceV1 }>();
    for (const value of input.testMappings) {
      const row = record(value, ["obligationId", "verifierLaneIds", ...SOURCE_KEYS]);
      const provenance = source(row);
      const laneIds = list(row.verifierLaneIds);
      // Existing GoalContinuationDagCompiler emits one verifier:<obligationId>
      // lane. An unrelated obligation must never attest another lane's omission.
      if (!id(row.obligationId) || !obligationIds.has(row.obligationId) || mappings.has(row.obligationId)
        || laneIds.length !== 1 || laneIds[0] !== `verifier:${row.obligationId}` || !provenance
        || !expected!.normalVerifierLaneIds.includes(laneIds[0])) fallbacks.add("MISSING_TEST_MAPPING");
      else mappings.set(row.obligationId, { laneIds, source: provenance });
    }
    if (expected.normalVerifierLaneIds.some(laneId => ![...mappings.values()].some(mapping => mapping.laneIds.includes(laneId)))) fallbacks.add("MISSING_TEST_MAPPING");
    const evidenceByObligation = new Map<string, Record<string, unknown>>();
    for (const value of input.evidence) {
      const row = record(value, ["obligationId", "claimId", "evidenceItemId", "verificationId", "evidenceDigest", "verificationDigest",
        "verificationClaimId", "verificationEvidenceItemIds", "verificationObligationIds", "latestForClaim", "evidenceClass", "verificationQuality", "sourceDependencyCoverage", "dependencies", ...SOURCE_KEYS]);
      if (!id(row.obligationId) || !obligationIds.has(row.obligationId) || evidenceByObligation.has(row.obligationId)) throw new Error("INPUT_INVALID");
      evidenceByObligation.set(row.obligationId, row);
    }
    const proofs = new Map<string, ImpactScopedVerificationOmissionProofV1["obligations"][number]>();
    const coverage = record(input.obligationCoverage, ["goalVersionId", "observedAt", "unresolvedObligationIds", "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "conflictedCriticalClaimIds", ...SOURCE_KEYS]);
    if (!source(coverage) || coverage.goalVersionId !== current.goalVersionId || coverage.observedAt !== expected.observedAt) fallbacks.add("NOT_PROVEN_APPLICABILITY");
    const unresolvedObligations = list(coverage.unresolvedObligationIds);
    const unresolvedClaims = new Set([...list(coverage.unresolvedRequiredClaimIds), ...list(coverage.conflictedRequiredClaimIds), ...list(coverage.conflictedCriticalClaimIds)]);
    const representedClaims = new Set(obligations.map(row => row.persistedClaimId));
    if (unresolvedObligations.some(obligationId => !obligationIds.has(obligationId))
      || [...unresolvedClaims].some(claimId => !representedClaims.has(claimId))) fallbacks.add("NOT_PROVEN_APPLICABILITY");
    const plans = obligations.map(obligation => {
      const reasons = new Set<ImpactScopedVerificationFallbackV1>();
      const mapping = mappings.get(obligation.obligationId);
      if (!mapping) reasons.add("MISSING_TEST_MAPPING");
      if (unresolvedObligations.includes(obligation.obligationId) || unresolvedClaims.has(obligation.persistedClaimId)) reasons.add("NOT_PROVEN_APPLICABILITY");
      const evidence = evidenceByObligation.get(obligation.obligationId);
      let applicability: EngineeringEvidenceApplicabilityResult | null = null;
      if (!evidence || evidence.claimId !== obligation.claimId || ![evidence.evidenceItemId, evidence.verificationId].every(id)
        || ![evidence.evidenceDigest, evidence.verificationDigest].every(value => typeof value === "string" && SHA256.test(value)) || !source(evidence)
        || evidence.verificationClaimId !== obligation.persistedClaimId || evidence.latestForClaim !== true) reasons.add("NOT_PROVEN_APPLICABILITY");
      else {
        const quality = record(evidence.verificationQuality, ["epistemicState", "fresh", "independent", "complete"]);
        if (quality.epistemicState !== "SUPPORTED" || quality.fresh !== true || quality.independent !== true || quality.complete !== true
          || !id(evidence.evidenceClass) || !obligation.acceptableEvidenceClasses.includes(evidence.evidenceClass)) reasons.add("NOT_PROVEN_APPLICABILITY");
        try {
          if (!list(evidence.verificationEvidenceItemIds, id, false).includes(evidence.evidenceItemId as string)
            || !list(evidence.verificationObligationIds, id, false).includes(obligation.obligationId)) reasons.add("NOT_PROVEN_APPLICABILITY");
        } catch { reasons.add("NOT_PROVEN_APPLICABILITY"); }
        const deps = record(evidence.dependencies, [], DEPENDENCY_KEYS);
        let declared: readonly string[] = [];
        try { declared = list(deps.sourcePaths, path, false); } catch { reasons.add("MISSING_SOURCE_DEPENDENCY"); }
        // Exact-file matching cannot prove directory or case-fold dependencies.
        // These ambiguities expand scope; they never create inferred test edges.
        if (changedPaths && declared.some(dependency => changedPaths!.some(changed =>
          (dependency !== changed && dependency.toLowerCase() === changed.toLowerCase())
          || dependency.toLowerCase().startsWith(`${changed.toLowerCase()}/`)
          || changed.toLowerCase().startsWith(`${dependency.toLowerCase()}/`)))) reasons.add("UNKNOWN_DEPENDENCY");
        if (evidence.sourceDependencyCoverage !== "COMPLETE") reasons.add("MISSING_SOURCE_DEPENDENCY");
        if (!dependencyShape(deps) || typeof deps.head !== "string" || !HEAD.test(deps.head) || deps.authorityRevision == null
          || !timestamp(deps.observedAt) || (deps.expiresAt == null && deps.maxAgeMs == null)) reasons.add("NOT_PROVEN_APPLICABILITY");
        if (reasons.size === 0) {
          const result = evaluateEngineeringEvidenceApplicability({
            evidence: { ...deps, sourcePaths: declared } as EngineeringEvidenceDependencies,
            current: { ...current, changedPaths: changedPaths ?? undefined } as EngineeringCurrentEvidenceContext,
            now: expected!.observedAt,
          });
          applicability = Object.freeze({ ...result, reasons: Object.freeze([...result.reasons]) });
          if (applicability.applicability === "NOT_PROVEN") reasons.add("NOT_PROVEN_APPLICABILITY");
          else if (applicability.applicability === "REUSABLE" && mapping) proofs.set(obligation.obligationId, Object.freeze({
            obligationId: obligation.obligationId, evidenceItemId: evidence.evidenceItemId as string, verificationId: evidence.verificationId as string,
            evidenceDigest: evidence.evidenceDigest as string, verificationDigest: evidence.verificationDigest as string, applicabilityDigest: applicability.contentDigest,
            declaredSourcePaths: declared, evidenceSource: source(evidence)!, mappingSource: mapping.source,
          }));
        }
      }
      for (const reason of reasons) fallbacks.add(reason);
      return Object.freeze({ ...obligation, disposition: reasons.size > 0 || !applicability ? "NOT_PROVEN" as const : applicability.applicability === "REUSABLE" ? "REUSABLE" as const : "REQUIRED" as const,
        verifierLaneIds: mapping?.laneIds ?? Object.freeze([]), applicability, reasonCodes: Object.freeze(sortedSet([...reasons]) as ImpactScopedVerificationFallbackV1[]) });
    });
    if (fallbacks.size > 0) return expandImpactScopedVerificationShadowV1(expected, [...fallbacks], plans);
    const omissions = expected.normalVerifierLaneIds.flatMap(verifierLaneId => {
      const mapped = obligations.filter(row => mappings.get(row.obligationId)?.laneIds.includes(verifierLaneId));
      if (mapped.length === 0 || mapped.some(row => !proofs.has(row.obligationId))) return [];
      return [Object.freeze({ verifierLaneId, obligations: Object.freeze(mapped.map(row => proofs.get(row.obligationId)!)) })];
    });
    const omitted = new Set(omissions.map(row => row.verifierLaneId));
    return Object.freeze({ ...expandImpactScopedVerificationShadowV1(expected, [], plans), disposition: "PROPOSED_MINIMUM_VERIFIER_SET",
      proposedVerifierLaneIds: Object.freeze(expected.normalVerifierLaneIds.filter(laneId => !omitted.has(laneId))), proposedOmissions: Object.freeze(omissions) });
  } catch {
    return expandImpactScopedVerificationShadowV1(expected, ["INPUT_INVALID"]);
  }
}
