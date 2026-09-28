export const CONTRADICTION_SEARCH_PROOF_VERSION = 1 as const;

export const CONTRADICTION_SEARCH_RESULTS = [
  "FOUND_CONTRADICTION",
  "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE",
] as const;

export type ContradictionSearchResult = typeof CONTRADICTION_SEARCH_RESULTS[number];

export interface ContradictionSearchRequirement {
  requirementId: string;
  claimId: string;
  surfaceId: string;
  strategyId: string;
}

/**
 * A bounded record of one contradiction search against one named surface and
 * source snapshot. The negative result is intentionally scoped to that surface.
 */
export interface ContradictionSearchProof {
  contractVersion: typeof CONTRADICTION_SEARCH_PROOF_VERSION;
  proofId: string;
  requirementId: string;
  claimId: string;
  surfaceId: string;
  strategyId: string;
  sourceRevision: string;
  sourceDigest: string;
  executedAt: string;
  verifierId: string;
  result: ContradictionSearchResult;
  contradictionEvidenceIds: readonly string[];
}

export interface ContradictionSearchSourceSnapshot {
  revision: string;
  digest: string;
}

export interface ContradictionEvidenceBinding {
  evidenceId: string;
  claimId: string;
  relation: "CONTRADICTS";
}

export type ContradictionSearchProofState = ContradictionSearchResult | "NOT_PROVEN";

export interface RequiredContradictionSearchEvaluation {
  requirement: ContradictionSearchRequirement;
  state: ContradictionSearchProofState;
  reason: ContradictionSearchProofEvaluation["reason"] | "REQUIRED_PROOF_MISSING" | "DUPLICATE_REQUIRED_PROOFS";
  proof: ContradictionSearchProof | null;
}

export interface ContradictionSearchProofEvaluation {
  state: ContradictionSearchProofState;
  reason: "MATCHED_REQUIREMENT_AND_SOURCE" | "MALFORMED_PROOF" | "REQUIREMENT_MISMATCH" | "SOURCE_MISMATCH" | "FUTURE_DATED" | "CONTRADICTION_EVIDENCE_NOT_BOUND_TO_CLAIM";
  proof: ContradictionSearchProof | null;
}

/**
 * Extract only searches explicitly declared by a GoalContractV2 proof obligation.
 * Callers should pass the output of parseGoalContractV2Payload, so the
 * requirement is bound to the contract's exact claim identity.
 */
export function requiredContradictionSearchRequirements(
  contract: GoalContractPayloadV2,
): ContradictionSearchRequirement[] {
  return contract.proofObligations.flatMap((obligation) =>
    (obligation.requiredContradictionSearches ?? []).map((search) => ({
      requirementId: search.requirementId,
      claimId: obligation.claimId,
      surfaceId: search.surfaceId,
      strategyId: search.strategyId,
    })),
  );
}

const PROOF_KEYS = [
  "contractVersion",
  "proofId",
  "requirementId",
  "claimId",
  "surfaceId",
  "strategyId",
  "sourceRevision",
  "sourceDigest",
  "executedAt",
  "verifierId",
  "result",
  "contradictionEvidenceIds",
] as const;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const SHA256_DIGEST = /^[a-f0-9]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function parseContradictionSearchProof(input: unknown): ContradictionSearchProof | null {
  if (!isRecord(input) || !hasExactKeys(input, PROOF_KEYS)) return null;
  if (input.contractVersion !== CONTRADICTION_SEARCH_PROOF_VERSION
    || !identifier(input.proofId)
    || !identifier(input.requirementId)
    || !identifier(input.claimId)
    || !identifier(input.surfaceId)
    || !identifier(input.strategyId)
    || !identifier(input.sourceRevision)
    || typeof input.sourceDigest !== "string"
    || !SHA256_DIGEST.test(input.sourceDigest)
    || typeof input.executedAt !== "string"
    || !Number.isFinite(Date.parse(input.executedAt))
    || !identifier(input.verifierId)
    || !(CONTRADICTION_SEARCH_RESULTS as readonly unknown[]).includes(input.result)
    || !Array.isArray(input.contradictionEvidenceIds)
    || input.contradictionEvidenceIds.length > 128
    || !input.contradictionEvidenceIds.every(identifier)
    || new Set(input.contradictionEvidenceIds).size !== input.contradictionEvidenceIds.length) {
    return null;
  }

  const contradictionEvidenceIds = input.contradictionEvidenceIds as string[];
  if (input.result === "FOUND_CONTRADICTION" && contradictionEvidenceIds.length === 0) return null;
  if (input.result === "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE" && contradictionEvidenceIds.length !== 0) return null;

  return {
    contractVersion: CONTRADICTION_SEARCH_PROOF_VERSION,
    proofId: input.proofId,
    requirementId: input.requirementId,
    claimId: input.claimId,
    surfaceId: input.surfaceId,
    strategyId: input.strategyId,
    sourceRevision: input.sourceRevision,
    sourceDigest: input.sourceDigest.toLowerCase(),
    executedAt: new Date(Date.parse(input.executedAt)).toISOString(),
    verifierId: input.verifierId,
    result: input.result as ContradictionSearchResult,
    contradictionEvidenceIds: [...contradictionEvidenceIds],
  };
}

/**
 * A proof is usable only for the exact required claim search and source
 * snapshot. A negative result never claims that no contradiction exists
 * outside the declared surface.
 */
export function evaluateContradictionSearchProof(input: {
  proof: unknown;
  requirement: ContradictionSearchRequirement;
  source: ContradictionSearchSourceSnapshot;
  contradictionEvidenceBindings: readonly ContradictionEvidenceBinding[];
  now?: number;
}): ContradictionSearchProofEvaluation {
  const proof = parseContradictionSearchProof(input.proof);
  if (!proof) return { state: "NOT_PROVEN", reason: "MALFORMED_PROOF", proof: null };

  const { requirement } = input;
  if (!identifier(requirement?.requirementId)
    || !identifier(requirement?.claimId)
    || !identifier(requirement?.surfaceId)
    || !identifier(requirement?.strategyId)
    || proof.requirementId !== requirement.requirementId
    || proof.claimId !== requirement.claimId
    || proof.surfaceId !== requirement.surfaceId
    || proof.strategyId !== requirement.strategyId) {
    return { state: "NOT_PROVEN", reason: "REQUIREMENT_MISMATCH", proof };
  }

  const source = input.source;
  if (!identifier(source?.revision)
    || typeof source?.digest !== "string"
    || !SHA256_DIGEST.test(source.digest)
    || proof.sourceRevision !== source.revision
    || proof.sourceDigest !== source.digest.toLowerCase()) {
    return { state: "NOT_PROVEN", reason: "SOURCE_MISMATCH", proof };
  }

  const now = input.now ?? Date.now();
  if (!Number.isFinite(now) || Date.parse(proof.executedAt) > now) {
    return { state: "NOT_PROVEN", reason: "FUTURE_DATED", proof };
  }

  if (proof.result === "FOUND_CONTRADICTION" && proof.contradictionEvidenceIds.some((evidenceId) =>
    !input.contradictionEvidenceBindings.some((binding) =>
      binding.evidenceId === evidenceId && binding.claimId === requirement.claimId && binding.relation === "CONTRADICTS",
    ),
  )) {
    return { state: "NOT_PROVEN", reason: "CONTRADICTION_EVIDENCE_NOT_BOUND_TO_CLAIM", proof };
  }

  return { state: proof.result, reason: "MATCHED_REQUIREMENT_AND_SOURCE", proof };
}

/** Missing or duplicate records for a declared search remain NOT_PROVEN. */
export function evaluateRequiredContradictionSearches(input: {
  requirements: readonly ContradictionSearchRequirement[];
  proofs: readonly unknown[];
  source: ContradictionSearchSourceSnapshot;
  contradictionEvidenceBindings: readonly ContradictionEvidenceBinding[];
  now?: number;
}): RequiredContradictionSearchEvaluation[] {
  return input.requirements.map((requirement) => {
    const candidates = input.proofs.filter((candidate) =>
      isRecord(candidate) && candidate.requirementId === requirement.requirementId,
    );
    if (candidates.length === 0) {
      return { requirement, state: "NOT_PROVEN", reason: "REQUIRED_PROOF_MISSING", proof: null };
    }
    if (candidates.length > 1) {
      return { requirement, state: "NOT_PROVEN", reason: "DUPLICATE_REQUIRED_PROOFS", proof: null };
    }
    const evaluation = evaluateContradictionSearchProof({
      proof: candidates[0],
      requirement,
      source: input.source,
      contradictionEvidenceBindings: input.contradictionEvidenceBindings,
      now: input.now,
    });
    return { requirement, ...evaluation };
  });
}
import type { GoalContractPayloadV2 } from "./goalContractV2.js";
