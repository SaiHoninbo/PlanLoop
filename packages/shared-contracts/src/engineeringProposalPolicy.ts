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
}

export interface EngineeringProposalPolicyResult {
  readonly policyVersion: typeof ENGINEERING_PROPOSAL_POLICY_VERSION;
  readonly disposition: EngineeringProposalDisposition;
  readonly proposalDigest: string;
  readonly semanticEcho: boolean;
  readonly frozenScopePreserved: boolean;
  readonly promotionBasis: EngineeringProposalPromotionBasis | null;
  readonly evidenceReferences: readonly string[];
  readonly rationale: "SEMANTICALLY_EQUIVALENT" | "UNGROUNDED_PROPOSAL" | "OPTIONAL_PROPOSAL" | "QUALIFYING_BASIS" | "PROMOTION_METADATA_INVALID" | "MATERIAL_DECISION_REQUIRED";
  readonly authority: "EVIDENCE_ONLY";
  readonly canMutateGoal: false;
}

function digest(value: unknown): string {
  return createHash("sha256").update(Buffer.from(canonicalContractBytes("ENGINEERING_PROPOSAL_POLICY", [["payload", JSON.stringify(value)]]))).digest("hex");
}

function normalizedReferences(value: readonly string[] | undefined): string[] {
  return [...new Set((value ?? []).filter(reference => typeof reference === "string" && reference.trim().length > 0).map(reference => reference.trim()))].sort();
}

function validIdentityPair(input: EngineeringProposalPolicyInput): boolean {
  return input.currentIntentId !== undefined && input.currentIntentId !== null
    && input.proposalIntentId !== undefined && input.proposalIntentId !== null
    && input.currentIntentId === input.proposalIntentId;
}

function result(input: EngineeringProposalPolicyInput, disposition: EngineeringProposalDisposition, semanticEcho: boolean, rationale: EngineeringProposalPolicyResult["rationale"], promotionBasis: EngineeringProposalPromotionBasis | null, references: readonly string[]): EngineeringProposalPolicyResult {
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
  };
}

export function evaluateEngineeringProposalTransition(input: EngineeringProposalPolicyInput): EngineeringProposalPolicyResult {
  const references = normalizedReferences(input.evidenceReferences);
  const semanticEcho = input.frozenSemanticIdentityDigest !== undefined
    && input.frozenSemanticIdentityDigest !== null
    && input.incomingSemanticIdentityDigest !== undefined
    && input.incomingSemanticIdentityDigest !== null
    && input.frozenSemanticIdentityDigest === input.incomingSemanticIdentityDigest;

  if (semanticEcho) return result(input, "ECHO_NO_CHANGE", true, "SEMANTICALLY_EQUIVALENT", null, references);

  const basis = input.promotionBasis ?? null;
  if (input.requestedDisposition === "OPTIONAL") return result(input, "KEEP_AS_OPTIONAL", false, "OPTIONAL_PROPOSAL", null, references);
  if (basis === null) return result(input, "KEEP_AS_DISCOVERY", false, "UNGROUNDED_PROPOSAL", null, references);
  if (references.length === 0 || !validIdentityPair(input)) return result(input, "PM_DECISION_REQUIRED", false, "PROMOTION_METADATA_INVALID", basis, references);
  if (input.materiality !== "MATERIAL" && basis === "MATERIAL_RISK") return result(input, "PM_DECISION_REQUIRED", false, "MATERIAL_DECISION_REQUIRED", basis, references);
  if (input.currentMaturity === "FROZEN" || input.currentMaturity === "EXECUTION" || input.currentMaturity === "EVIDENCE_FEEDBACK") {
    return result(input, "PROMOTE_REQUIRED_CHANGE", false, "QUALIFYING_BASIS", basis, references);
  }
  return result(input, "PROMOTE_REQUIRED_CHANGE", false, "QUALIFYING_BASIS", basis, references);
}

export function engineeringProposalPolicyDigest(value: EngineeringProposalPolicyResult): string {
  const { proposalDigest: _proposalDigest, ...rest } = value;
  return digest(rest);
}
