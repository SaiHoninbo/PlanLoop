import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const ENGINEERING_PROPOSAL_POLICY_VERSION = 1 as const;

export const ENGINEERING_PROPOSAL_DISPOSITIONS = [
  "ECHO_NO_CHANGE",
  "KEEP_AS_DISCOVERY",
  "KEEP_AS_OPTIONAL",
  "PROMOTE_REQUIRED_CHANGE",
  "PM_DECISION_REQUIRED",
] as const;
export type EngineeringProposalDisposition = typeof ENGINEERING_PROPOSAL_DISPOSITIONS[number];

export const ENGINEERING_PROPOSAL_REQUESTED_DISPOSITIONS = ["DISCOVERY", "OPTIONAL", "REQUIRED_CHANGE"] as const;
export type EngineeringProposalRequestedDisposition = typeof ENGINEERING_PROPOSAL_REQUESTED_DISPOSITIONS[number];

export const ENGINEERING_PROPOSAL_PROMOTION_BASES = ["NEW_EVIDENCE", "MATERIAL_CONTRADICTION", "ACCEPTANCE_GAP", "MATERIAL_RISK"] as const;
export type EngineeringProposalPromotionBasis = typeof ENGINEERING_PROPOSAL_PROMOTION_BASES[number];

export const ENGINEERING_PROPOSAL_MATERIALITIES = ["REVERSIBLE", "MATERIAL"] as const;
export type EngineeringProposalMateriality = typeof ENGINEERING_PROPOSAL_MATERIALITIES[number];

/** Provider-neutral, bounded convergence state. This metadata is descriptive
 * only; it never grants execution or Goal mutation authority. */
export const ENGINEERING_PROPOSAL_CONVERGENCE_STATES = [
  "OPEN",
  "CONVERGENCE",
  "CONVERGING",
  "FROZEN",
  "EXECUTION",
] as const;
export type EngineeringProposalConvergenceState = typeof ENGINEERING_PROPOSAL_CONVERGENCE_STATES[number];

export interface EngineeringProposalConvergenceInput {
  /** Zero-based round number. The policy enforces a finite round budget. */
  readonly round?: number;
  /** Inclusive maximum round; defaults to the bounded policy limit. */
  readonly maxRounds?: number;
  readonly state?: EngineeringProposalConvergenceState;
  /** Stable identity/digest for a frozen decision, when one exists. */
  readonly frozenDecisionId?: string | null;
  readonly frozenDecisionDigest?: string | null;
}

export interface EngineeringProposalConvergenceMetadata {
  readonly round: number;
  readonly maxRounds: number;
  readonly state: EngineeringProposalConvergenceState;
  readonly frozenDecisionId: string | null;
  readonly frozenDecisionDigest: string | null;
  /** Sorted, de-duplicated evidence references used for this decision. */
  readonly decisionEvidence: readonly string[];
  /** Stable digest of the decision metadata and evidence references. */
  readonly decisionEvidenceDigest: string;
}

const DEFAULT_CONVERGENCE_MAX_ROUNDS = 8;
const MAX_CONVERGENCE_ROUNDS = 64;

export interface EngineeringProposalPolicyInput {
  readonly currentMaturity: "FRAMING" | "DIVERGENCE" | "CHALLENGE" | "CONVERGENCE" | "FROZEN" | "EXECUTION" | "EVIDENCE_FEEDBACK" | "NOT_PROVEN";
  readonly frozenSemanticIdentityDigest?: string | null;
  readonly incomingSemanticIdentityDigest?: string | null;
  readonly incomingProposalDigest: string;
  readonly requestedDisposition?: EngineeringProposalRequestedDisposition;
  readonly promotionBasis?: EngineeringProposalPromotionBasis | null;
  readonly evidenceReferences?: readonly string[];
  readonly currentIntentId?: string | null;
  readonly proposalIntentId?: string | null;
  readonly materiality?: EngineeringProposalMateriality;
  /** Provider identity is descriptive and never affects authority. */
  readonly proposalSource?: string | null;
  /** Optional additive convergence metadata for cross-chat decisions. */
  readonly convergence?: EngineeringProposalConvergenceInput;
}

export interface EngineeringProposalPolicyResult {
  readonly policyVersion: typeof ENGINEERING_PROPOSAL_POLICY_VERSION;
  readonly disposition: EngineeringProposalDisposition;
  readonly proposalDigest: string;
  readonly semanticEcho: boolean;
  readonly frozenScopePreserved: boolean;
  readonly promotionBasis: EngineeringProposalPromotionBasis | null;
  readonly evidenceReferences: readonly string[];
  readonly rationale: "SEMANTICALLY_EQUIVALENT" | "UNGROUNDED_PROPOSAL" | "OPTIONAL_PROPOSAL" | "QUALIFYING_BASIS" | "PROMOTION_METADATA_INVALID" | "MATERIAL_DECISION_REQUIRED" | "CONVERGENCE_METADATA_INVALID";
  readonly authority: "EVIDENCE_ONLY";
  readonly canMutateGoal: false;
  readonly convergence: EngineeringProposalConvergenceMetadata;
}

function digest(value: unknown): string {
  return createHash("sha256").update(Buffer.from(canonicalContractBytes("ENGINEERING_PROPOSAL_POLICY", [["payload", JSON.stringify(value)]]))).digest("hex");
}

function normalizedReferences(value: readonly string[] | undefined): string[] {
  return [...new Set((value ?? []).filter(reference => typeof reference === "string" && reference.trim().length > 0).map(reference => reference.trim()))].sort();
}

function nonEmptyString(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function convergenceMetadata(input: EngineeringProposalPolicyInput, references: readonly string[]): { metadata: EngineeringProposalConvergenceMetadata; valid: boolean } {
  const configured = input.convergence;
  const round = configured?.round ?? 0;
  const maxRounds = configured?.maxRounds ?? DEFAULT_CONVERGENCE_MAX_ROUNDS;
  const state = configured?.state ?? (input.currentMaturity === "CONVERGENCE" ? "CONVERGENCE" : input.currentMaturity === "FROZEN" ? "FROZEN" : input.currentMaturity === "EXECUTION" ? "EXECUTION" : "OPEN");
  const frozenDecisionId = nonEmptyString(configured?.frozenDecisionId);
  const frozenDecisionDigest = nonEmptyString(configured?.frozenDecisionDigest);
  const validNumbers = Number.isInteger(round) && round >= 0
    && Number.isInteger(maxRounds) && maxRounds > 0 && maxRounds <= MAX_CONVERGENCE_ROUNDS
    && round <= maxRounds;
  const validFrozenIdentity = configured === undefined || (state !== "FROZEN" && state !== "EXECUTION") || (frozenDecisionId !== null && frozenDecisionDigest !== null);
  const validState = (ENGINEERING_PROPOSAL_CONVERGENCE_STATES as readonly string[]).includes(state);
  const evidence = [...references];
  const evidencePayload = {
    round,
    maxRounds,
    state,
    frozenDecisionId,
    frozenDecisionDigest,
    decisionEvidence: evidence,
    promotionBasis: input.promotionBasis ?? null,
    requestedDisposition: input.requestedDisposition ?? null,
    currentIntentId: input.currentIntentId ?? null,
    proposalIntentId: input.proposalIntentId ?? null,
  };
  const decisionEvidenceDigest = createHash("sha256")
    .update(Buffer.from(canonicalContractBytes("ENGINEERING_PROPOSAL_DECISION_EVIDENCE", [["payload", JSON.stringify(evidencePayload)]])))
    .digest("hex");
  return {
    valid: validNumbers && validFrozenIdentity && validState,
    metadata: { round, maxRounds, state, frozenDecisionId, frozenDecisionDigest, decisionEvidence: evidence, decisionEvidenceDigest },
  };
}

function validIdentityPair(input: EngineeringProposalPolicyInput): boolean {
  return input.currentIntentId !== undefined && input.currentIntentId !== null
    && input.proposalIntentId !== undefined && input.proposalIntentId !== null
    && input.currentIntentId === input.proposalIntentId;
}

function result(input: EngineeringProposalPolicyInput, disposition: EngineeringProposalDisposition, semanticEcho: boolean, rationale: EngineeringProposalPolicyResult["rationale"], promotionBasis: EngineeringProposalPromotionBasis | null, references: readonly string[], convergence: EngineeringProposalConvergenceMetadata): EngineeringProposalPolicyResult {
  return {
    policyVersion: ENGINEERING_PROPOSAL_POLICY_VERSION,
    disposition,
    proposalDigest: input.incomingProposalDigest,
    semanticEcho,
    frozenScopePreserved: disposition !== "PROMOTE_REQUIRED_CHANGE",
    promotionBasis,
    evidenceReferences: references,
    rationale,
    authority: "EVIDENCE_ONLY",
    canMutateGoal: false,
    convergence,
  };
}

export function evaluateEngineeringProposalTransition(input: EngineeringProposalPolicyInput): EngineeringProposalPolicyResult {
  const references = normalizedReferences(input.evidenceReferences);
  const convergence = convergenceMetadata(input, references);
  const semanticEcho = input.frozenSemanticIdentityDigest !== undefined
    && input.frozenSemanticIdentityDigest !== null
    && input.incomingSemanticIdentityDigest !== undefined
    && input.incomingSemanticIdentityDigest !== null
    && input.frozenSemanticIdentityDigest === input.incomingSemanticIdentityDigest;

  if (!convergence.valid) return result(input, "PM_DECISION_REQUIRED", false, "CONVERGENCE_METADATA_INVALID", input.promotionBasis ?? null, references, convergence.metadata);
  if (semanticEcho) return result(input, "ECHO_NO_CHANGE", true, "SEMANTICALLY_EQUIVALENT", null, references, convergence.metadata);

  const basis = input.promotionBasis ?? null;
  if (input.requestedDisposition === "OPTIONAL") return result(input, "KEEP_AS_OPTIONAL", false, "OPTIONAL_PROPOSAL", null, references, convergence.metadata);
  if (input.requestedDisposition === "DISCOVERY") return result(input, "KEEP_AS_DISCOVERY", false, "UNGROUNDED_PROPOSAL", null, references, convergence.metadata);
  if (basis === null) return result(input, "KEEP_AS_DISCOVERY", false, "UNGROUNDED_PROPOSAL", null, references, convergence.metadata);
  if (references.length === 0 || !validIdentityPair(input)) return result(input, "PM_DECISION_REQUIRED", false, "PROMOTION_METADATA_INVALID", basis, references, convergence.metadata);
  if (input.materiality !== "MATERIAL" && basis === "MATERIAL_RISK") return result(input, "PM_DECISION_REQUIRED", false, "MATERIAL_DECISION_REQUIRED", basis, references, convergence.metadata);
  if (input.currentMaturity === "FROZEN" || input.currentMaturity === "EXECUTION" || input.currentMaturity === "EVIDENCE_FEEDBACK") {
    return result(input, "PROMOTE_REQUIRED_CHANGE", false, "QUALIFYING_BASIS", basis, references, convergence.metadata);
  }
  return result(input, "PROMOTE_REQUIRED_CHANGE", false, "QUALIFYING_BASIS", basis, references, convergence.metadata);
}

export function engineeringProposalPolicyDigest(value: EngineeringProposalPolicyResult): string {
  const { proposalDigest: _proposalDigest, ...rest } = value;
  return digest(rest);
}
