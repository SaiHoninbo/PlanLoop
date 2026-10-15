import { createHash } from "node:crypto";
import {
  canonicalGoalContractV2Bytes,
  evaluateImpactScopedDeltaVerificationShadowV1,
  IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1,
  parseGoalContractV2Payload,
  projectUiSemanticImpactToExistingVerifiersV1,
  resolveUiSourceSemanticImpactV1,
  type ImpactScopedVerificationContextV1,
  type UiSemanticImpactVerifierProjectionV1,
  type UiSemanticImpactVerifierProjectionReasonV1,
} from "@planloop/shared-contracts";
import type { ContinuationImpactScopedVerificationInputV1 } from "./continuationImpactScopedVerificationShadowV1.js";

/**
 * A read-only, exact GoalVersionV2 contract snapshot supplied by the existing
 * product owner. The digest is checked against the canonical payload before
 * the UI projection is allowed to reach the ACC-3 producer.
 */
export interface UiSemanticImpactGoalContractReadbackV1 {
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly contractSchemaVersion: 2;
  readonly contractDigest: string;
  readonly observedAt: string;
  readonly contractPayload: unknown;
}

/**
 * Current source-change inventory from the existing owner readback. V1 only
 * narrows on exact path identities because ACC-3's source snapshot currently
 * exposes changedPaths; symbol-only changes stay fail-closed.
 */
export interface UiSemanticImpactSourceChangeReadbackV1 {
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly goalVersionId: string;
  readonly goalVersionDigest: string;
  readonly repositoryBindingId: string;
  readonly head: string;
  readonly authorityRevision: number;
  readonly observedAt: string;
  readonly changeSetState: "CURRENT_COMPLETE" | "STALE" | "INCOMPLETE" | "UNKNOWN";
  readonly currentBindingRevision: number;
  readonly currentBindingDigest: string;
  readonly changedSourceSelectors: readonly unknown[];
  readonly sourceRefs: readonly string[];
  readonly sourceRevision: string | number;
  readonly sourceDigest: string;
}

/** Owner-held readbacks only; these callbacks grant no execution capability. */
export interface UiSemanticImpactProductReadbackProviderV1 {
  readonly readCurrentGoalContractV2: (
    context: ImpactScopedVerificationContextV1,
  ) => unknown | Promise<unknown>;
  readonly readCurrentSourceChangeSet: (
    context: ImpactScopedVerificationContextV1,
  ) => unknown | Promise<unknown>;
}

const GOAL_READBACK_KEYS = ["goalId", "goalVersionId", "contractSchemaVersion", "contractDigest", "observedAt", "contractPayload"] as const;
const SOURCE_READBACK_KEYS = [
  "goalId", "repositoryId", "executionRunId", "goalVersionId", "goalVersionDigest", "repositoryBindingId", "head",
  "authorityRevision", "observedAt", "changeSetState", "currentBindingRevision", "currentBindingDigest",
  "changedSourceSelectors", "sourceRefs", "sourceRevision", "sourceDigest",
] as const;
const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const GIT_HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

interface ParsedGoalReadback {
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly contractDigest: string;
  readonly observedAt: string;
  readonly contract: ReturnType<typeof parseGoalContractV2Payload>;
}

interface ParsedSourceReadback {
  readonly value: Record<string, unknown>;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly goalVersionId: string;
  readonly goalVersionDigest: string;
  readonly repositoryBindingId: string;
  readonly head: string;
  readonly authorityRevision: number;
  readonly observedAt: string;
  readonly changeSetState: "CURRENT_COMPLETE" | "STALE" | "INCOMPLETE" | "UNKNOWN";
  readonly currentBindingRevision: number;
  readonly currentBindingDigest: string;
  readonly changedSourceSelectors: readonly unknown[];
  readonly sourceRefs: readonly string[];
  readonly sourceRevision: string | number;
  readonly sourceDigest: string;
}

function detached(value: unknown, budget = { left: 60_000 }, depth = 0): unknown {
  if (--budget.left < 0 || depth > 12) throw new Error("READBACK_INVALID");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string" && value.length <= 8_192) return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object") throw new Error("READBACK_INVALID");
  const descriptors = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some((key) => typeof key !== "string" || !Object.hasOwn(descriptors[key], "value"))) throw new Error("READBACK_INVALID");
  if (Array.isArray(value)) {
    const length = descriptors.length?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 2_048 || keys.length !== length + 1) throw new Error("READBACK_INVALID");
    return Array.from({ length }, (_, index) => {
      const descriptor = descriptors[String(index)];
      if (!descriptor) throw new Error("READBACK_INVALID");
      return detached(descriptor.value, budget, depth + 1);
    });
  }
  if (keys.length > 128) throw new Error("READBACK_INVALID");
  return Object.fromEntries((keys as string[]).map((key) => [key, detached(descriptors[key].value, budget, depth + 1)]));
}

function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const clone = detached(value);
  if (!clone || typeof clone !== "object" || Array.isArray(clone)) throw new Error("READBACK_INVALID");
  const record = clone as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || Object.keys(record).some((key) => !keys.includes(key))) throw new Error("READBACK_INVALID");
  return record;
}

function stableId(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && STABLE_ID.test(value);
}

function isoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseGoalReadback(value: unknown): ParsedGoalReadback {
  const row = exactRecord(value, GOAL_READBACK_KEYS);
  if (!stableId(row.goalId) || !stableId(row.goalVersionId) || row.contractSchemaVersion !== 2
    || typeof row.contractDigest !== "string" || !SHA256.test(row.contractDigest)
    || !isoTimestamp(row.observedAt)) throw new Error("GOAL_READBACK_INVALID");
  const contract = parseGoalContractV2Payload(row.contractPayload);
  if (sha256(canonicalGoalContractV2Bytes(contract)) !== row.contractDigest) throw new Error("GOAL_CONTRACT_DIGEST_MISMATCH");
  return {
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    contractDigest: row.contractDigest,
    observedAt: row.observedAt,
    contract,
  };
}

function parseSourceReadback(value: unknown): ParsedSourceReadback {
  const row = exactRecord(value, SOURCE_READBACK_KEYS);
  if (!stableId(row.goalId) || !stableId(row.repositoryId) || !stableId(row.executionRunId)
    || !stableId(row.goalVersionId) || !stableId(row.repositoryBindingId)
    || typeof row.goalVersionDigest !== "string" || !SHA256.test(row.goalVersionDigest)
    || typeof row.head !== "string" || !GIT_HEAD.test(row.head)
    || !Number.isSafeInteger(row.authorityRevision) || (row.authorityRevision as number) < 1
    || !isoTimestamp(row.observedAt)
    || !( ["CURRENT_COMPLETE", "STALE", "INCOMPLETE", "UNKNOWN"] as const).includes(row.changeSetState as ParsedSourceReadback["changeSetState"])
    || !Number.isSafeInteger(row.currentBindingRevision) || (row.currentBindingRevision as number) < 1
    || typeof row.currentBindingDigest !== "string" || !SHA256.test(row.currentBindingDigest)
    || !Array.isArray(row.changedSourceSelectors) || row.changedSourceSelectors.length === 0 || row.changedSourceSelectors.length > 2_048
    || !Array.isArray(row.sourceRefs) || row.sourceRefs.length === 0 || row.sourceRefs.length > 64
    || row.sourceRefs.some((ref) => !stableId(ref)) || new Set(row.sourceRefs).size !== row.sourceRefs.length
    || !(stableId(row.sourceRevision) || (Number.isSafeInteger(row.sourceRevision) && (row.sourceRevision as number) > 0))
    || typeof row.sourceDigest !== "string" || !SHA256.test(row.sourceDigest)) throw new Error("SOURCE_CHANGE_READBACK_INVALID");
  return {
    value: row,
    goalId: row.goalId,
    repositoryId: row.repositoryId,
    executionRunId: row.executionRunId,
    goalVersionId: row.goalVersionId,
    goalVersionDigest: row.goalVersionDigest,
    repositoryBindingId: row.repositoryBindingId,
    head: row.head,
    authorityRevision: row.authorityRevision as number,
    observedAt: row.observedAt,
    changeSetState: row.changeSetState as ParsedSourceReadback["changeSetState"],
    currentBindingRevision: row.currentBindingRevision as number,
    currentBindingDigest: row.currentBindingDigest,
    changedSourceSelectors: row.changedSourceSelectors as readonly unknown[],
    sourceRefs: row.sourceRefs as readonly string[],
    sourceRevision: row.sourceRevision as string | number,
    sourceDigest: row.sourceDigest,
  };
}

function expandUiProjection(reason: UiSemanticImpactVerifierProjectionReasonV1): UiSemanticImpactVerifierProjectionV1 {
  return {
    projectionVersion: 1,
    disposition: "EXPAND_SCOPE",
    normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
    affectedUiSemantics: [],
    requiredObligationIds: [],
    selectedExistingVerifiers: [],
    reasonCodes: [reason],
  };
}

function buildUiProjection(
  goalReadback: ParsedGoalReadback | null,
  sourceReadback: ParsedSourceReadback | null,
  context: ImpactScopedVerificationContextV1,
): UiSemanticImpactVerifierProjectionV1 {
  if (!goalReadback) return expandUiProjection("GOAL_CONTRACT_INVALID");
  if (!sourceReadback) return expandUiProjection("CHANGE_SET_MISSING_OR_INVALID");
  if (goalReadback.goalId !== context.goalId || goalReadback.observedAt !== context.observedAt
    || sourceReadback.goalId !== context.goalId || sourceReadback.repositoryId !== context.repositoryId
    || sourceReadback.executionRunId !== context.executionRunId || sourceReadback.observedAt !== context.observedAt
    || sourceReadback.authorityRevision !== context.authorityRevision
    || sourceReadback.goalVersionId !== goalReadback.goalVersionId
    || sourceReadback.goalVersionDigest !== goalReadback.contractDigest) {
    return expandUiProjection("CHANGE_SET_NOT_CURRENT_AND_COMPLETE");
  }

  const impact = resolveUiSourceSemanticImpactV1({
    binding: goalReadback.contract.uiSourceSemanticBinding,
    currentBindingRevision: sourceReadback.currentBindingRevision,
    currentBindingDigest: sourceReadback.currentBindingDigest,
    changeSetState: sourceReadback.changeSetState,
    changedSourceSelectors: sourceReadback.changedSourceSelectors,
    uiSemanticIdentities: goalReadback.contract.uiSemanticIdentities,
  });
  return projectUiSemanticImpactToExistingVerifiersV1({ impact, goalContract: goalReadback.contract });
}

function sameStringSet(left: unknown, right: readonly string[]): boolean {
  if (!Array.isArray(left) || left.some((item) => typeof item !== "string")) return false;
  const values = left as string[];
  return new Set(values).size === values.length
    && [...values].sort().join("\u0000") === [...right].sort().join("\u0000");
}

function projectionReadbacksMatch(
  projection: Record<string, unknown>,
  goal: ParsedGoalReadback,
  source: ParsedSourceReadback,
  context: ImpactScopedVerificationContextV1,
): boolean {
  if (!projection || typeof projection !== "object" || Array.isArray(projection)) return false;
  const current = projection.current;
  const boundary = projection.boundaryAssessment;
  const coverage = projection.obligationCoverage;
  if (!current || typeof current !== "object" || Array.isArray(current)
    || !boundary || typeof boundary !== "object" || Array.isArray(boundary)
    || !coverage || typeof coverage !== "object" || Array.isArray(coverage)) return false;
  const currentRow = current as Record<string, unknown>;
  const boundaryRow = boundary as Record<string, unknown>;
  const coverageRow = coverage as Record<string, unknown>;
  if (source.changeSetState !== "CURRENT_COMPLETE" || source.goalVersionId !== goal.goalVersionId
    || currentRow.goalVersionId !== goal.goalVersionId || coverageRow.goalVersionId !== goal.goalVersionId
    || currentRow.repositoryBindingId !== source.repositoryBindingId || currentRow.head !== source.head
    || currentRow.authorityRevision !== context.authorityRevision || boundaryRow.coverage !== "COMPLETE"
    || currentRow.asOf !== context.observedAt || boundaryRow.observedAt !== context.observedAt
    || coverageRow.observedAt !== context.observedAt) return false;

  const selectors = source.changedSourceSelectors;
  const pathValues: string[] = [];
  for (const candidate of selectors) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
    const row = candidate as Record<string, unknown>;
    if (Object.keys(row).length !== 2 || row.kind !== "path" || typeof row.value !== "string") return false;
    pathValues.push(row.value);
  }
  if (new Set(pathValues).size !== pathValues.length
    || !sameStringSet(currentRow.changedPaths, pathValues)
    || !sameStringSet(boundaryRow.assessedChangedPaths, pathValues)) return false;

  return Array.isArray(boundaryRow.sourceRefs)
    && new Set(boundaryRow.sourceRefs).size === source.sourceRefs.length
    && sameStringSet(boundaryRow.sourceRefs, source.sourceRefs)
    && boundaryRow.sourceRevision === source.sourceRevision
    && boundaryRow.sourceDigest === source.sourceDigest;
}

function forceAcc3Expansion(projection: unknown, fallback: "UNKNOWN_DEPENDENCY" | "NOT_PROVEN_APPLICABILITY" | "MISSING_TEST_MAPPING"): unknown {
  try {
    const detachedProjection = detached(projection);
    if (!detachedProjection || typeof detachedProjection !== "object" || Array.isArray(detachedProjection)) return null;
    const root = detachedProjection as Record<string, unknown>;
    const boundary = root.boundaryAssessment;
    if (!boundary || typeof boundary !== "object" || Array.isArray(boundary)) return null;
    const boundaryRow = boundary as Record<string, unknown>;
    const rawReasons = boundaryRow.reasons;
    const existing = Array.isArray(rawReasons)
      ? rawReasons.filter((reason): reason is typeof IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1[number] =>
        typeof reason === "string" && (IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1 as readonly string[]).includes(reason))
      : [];
    const reasons = [...new Set([...existing, fallback])].sort();
    return {
      ...root,
      boundaryAssessment: {
        ...boundaryRow,
        coverage: "NOT_PROVEN",
        reasons,
      },
    };
  } catch {
    return null;
  }
}

function requiredUiObligationsArePresent(
  projection: unknown,
  uiProjection: UiSemanticImpactVerifierProjectionV1,
  goal: ParsedGoalReadback,
  context: ImpactScopedVerificationContextV1,
): boolean {
  if (uiProjection.disposition !== "IMPACT_SCOPED_VERIFICATION") return true;
  try {
    const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
    // Existing ACC-3 remains the authority for evidence applicability and coverage.
    if (plan.disposition === "EXPAND_SCOPE") return true;
    const root = detached(projection) as Record<string, unknown>;
    const obligations = root.obligations as Record<string, unknown>[];
    const mappings = root.testMappings as Record<string, unknown>[];
    for (const obligationId of uiProjection.requiredObligationIds) {
      const declared = goal.contract.proofObligations.find((item) => item.obligationId === obligationId);
      const obligation = obligations.find((item) => item.obligationId === obligationId);
      const laneId = `verifier:${obligationId}`;
      const mapping = mappings.filter((item) => item.obligationId === obligationId);
      const planned = plan.obligations.find((item) => item.obligationId === obligationId);
      if (!declared || !obligation || obligation.claimId !== declared.claimId
        || mapping.length !== 1 || !Array.isArray(mapping[0]!.verifierLaneIds)
        || mapping[0]!.verifierLaneIds.length !== 1 || mapping[0]!.verifierLaneIds[0] !== laneId
        || !context.normalVerifierLaneIds.includes(laneId)
        || !planned || !planned.verifierLaneIds.includes(laneId)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function fallbackForUiProjection(projection: UiSemanticImpactVerifierProjectionV1): "UNKNOWN_DEPENDENCY" | "NOT_PROVEN_APPLICABILITY" | "MISSING_TEST_MAPPING" {
  if (projection.reasonCodes.some((reason) => reason === "EXECUTABLE_VERIFIER_BINDING_MISSING"
    || reason === "EXECUTABLE_VERIFIER_BINDING_INVALID" || reason === "SEMANTIC_OBLIGATION_MISSING"
    || reason === "SEMANTIC_OBLIGATION_MISMATCH")) return "MISSING_TEST_MAPPING";
  if (projection.reasonCodes.some((reason) => reason === "GOAL_CONTRACT_INVALID"
    || reason === "SEMANTIC_DECLARATION_MISSING" || reason === "SEMANTIC_CLAIM_MISSING"
    || reason === "SEMANTIC_CLAIM_MISMATCH")) return "NOT_PROVEN_APPLICABILITY";
  return "UNKNOWN_DEPENDENCY";
}

/**
 * Product caller for the existing ACC-3 read-only provider. The UI projection
 * is passed as a fact to the owner-side full projection producer, never used
 * as an ACC-3 projection itself. Any incomplete UI/readback/mapping condition
 * marks the full ACC-3 boundary unproven so the existing evaluator expands.
 */
export function createUiSemanticImpactProductWiredProviderV1(
  existing: ContinuationImpactScopedVerificationInputV1,
  readbacks: UiSemanticImpactProductReadbackProviderV1,
): ContinuationImpactScopedVerificationInputV1 {
  if (existing.mode !== "SHADOW") return existing;
  return {
    mode: "SHADOW",
    readCurrentImpactProjection: async (context) => {
      const [goalResult, sourceResult] = await Promise.allSettled([
        Promise.resolve().then(() => readbacks.readCurrentGoalContractV2(context)),
        Promise.resolve().then(() => readbacks.readCurrentSourceChangeSet(context)),
      ]);
      let goal: ParsedGoalReadback | null = null;
      let source: ParsedSourceReadback | null = null;
      try { if (goalResult.status === "fulfilled") goal = parseGoalReadback(goalResult.value); } catch { /* Fail closed below. */ }
      try { if (sourceResult.status === "fulfilled") source = parseSourceReadback(sourceResult.value); } catch { /* Fail closed below. */ }

      let uiProjection = buildUiProjection(goal, source, context);
      let impactProjection: unknown;
      try {
        impactProjection = await existing.readCurrentImpactProjection(context, uiProjection);
      } catch {
        throw new Error("UI_SEMANTIC_IMPACT_PRODUCT_READBACK_FAILED");
      }

      let detachedProjection: unknown;
      try { detachedProjection = detached(impactProjection); } catch { return null; }
      if (!goal || !source || !projectionReadbacksMatch(detachedProjection as Record<string, unknown>, goal, source, context)) {
        if (uiProjection.disposition !== "EXPAND_SCOPE") uiProjection = expandUiProjection("CHANGE_SET_NOT_CURRENT_AND_COMPLETE");
        return forceAcc3Expansion(detachedProjection, "UNKNOWN_DEPENDENCY");
      }

      if (uiProjection.disposition === "EXPAND_SCOPE") {
        return forceAcc3Expansion(detachedProjection, fallbackForUiProjection(uiProjection));
      }

      if (!requiredUiObligationsArePresent(detachedProjection, uiProjection, goal, context)) {
        return forceAcc3Expansion(detachedProjection, "MISSING_TEST_MAPPING");
      }
      return detachedProjection;
    },
  };
}
