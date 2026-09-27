/**
 * Product Contract precedence is deliberately a small policy over the
 * existing GoalVersion / EngineeringProposalDecision records.  Repository
 * capabilities are evidence for reuse; they are never product authority.
 */
export const PRODUCT_CONTRACT_PROMOTION_DISPOSITIONS = ["PROMOTE_REQUIRED_CHANGE"] as const;
export type ProductContractPromotionDisposition = typeof PRODUCT_CONTRACT_PROMOTION_DISPOSITIONS[number];

export const PRODUCT_CONTRACT_PROMOTION_BASES = [
  "NEW_EVIDENCE",
  "MATERIAL_CONTRADICTION",
  "ACCEPTANCE_GAP",
  "MATERIAL_RISK",
] as const;
export type ProductContractPromotionBasis = typeof PRODUCT_CONTRACT_PROMOTION_BASES[number];

export const PRODUCT_CONTRACT_AUTHORITIES = ["PM_HUMAN", "NONE"] as const;
export type ProductContractAuthority = typeof PRODUCT_CONTRACT_AUTHORITIES[number];

export interface SemanticRuntimeSupersessionManifest {
  readonly currentBaseline: string;
  readonly currentAuthority: boolean;
  readonly historicalCompatibility?: readonly {
    readonly artifactId: string;
    readonly currentAuthority: boolean;
    readonly supersededBy: string;
  }[];
}

export interface SemanticRuntimePrecedenceResult {
  readonly artifactId: string;
  readonly authority: "CURRENT" | "HISTORICAL_COMPATIBILITY";
}

/**
 * Resolve the current semantic runtime from the supersession manifest rather
 * than filename order or a stale historical contract. Historical artifacts
 * remain discoverable only as compatibility/provenance inputs.
 */
export function resolveSemanticRuntimeContractPrecedence(
  manifest: SemanticRuntimeSupersessionManifest,
  candidates: readonly string[],
): SemanticRuntimePrecedenceResult | null {
  if (!manifest.currentAuthority || !manifest.currentBaseline.trim()) return null;
  const current = manifest.currentBaseline.trim();
  const historical = (manifest.historicalCompatibility ?? [])
    .filter(item => item.currentAuthority === false && item.supersededBy === current && item.artifactId.trim())
    .map(item => item.artifactId.trim());
  const ordered = [current, ...historical];
  const candidate = ordered.find(item => candidates.some(candidateId => candidateId.trim() === item));
  if (!candidate) return null;
  const artifactId = candidate.trim();
  return { artifactId, authority: artifactId === current ? "CURRENT" : "HISTORICAL_COMPATIBILITY" };
}

export interface ProductContractPrecedenceInput {
  readonly acceptedContractDigest: string | null;
  readonly incomingContractDigest: string;
  readonly predecessorContractDigest?: string | null;
  readonly disposition?: ProductContractPromotionDisposition | null;
  readonly promotionBasis?: ProductContractPromotionBasis | null;
  readonly evidenceReferences?: readonly string[];
  readonly authority?: ProductContractAuthority | null;
}

export interface ProductContractPrecedenceResult {
  readonly allowed: boolean;
  readonly decision: "NO_CHANGE" | "PROMOTION_REQUIRED" | "REJECTED";
  readonly reason:
    | "UNCHANGED_CONTRACT"
    | "ACCEPTED_CONTRACT_NOT_PROVEN"
    | "PROMOTION_DISPOSITION_REQUIRED"
    | "PROMOTION_BASIS_REQUIRED"
    | "AUTHORITATIVE_EVIDENCE_REQUIRED"
    | "PM_HUMAN_AUTHORITY_REQUIRED"
    | "PREDECESSOR_CONTRACT_MISMATCH"
    | "PROMOTION_AUTHORIZED";
}

const DIGEST = /^[a-f0-9]{64}$/iu;

function rejected(reason: ProductContractPrecedenceResult["reason"]): ProductContractPrecedenceResult {
  return { allowed: false, decision: "REJECTED", reason };
}

/**
 * Existing Capability First is a reuse preference, not a Product Contract
 * mutation grant.  A changed accepted contract therefore requires every
 * promotion factor; missing or contradictory metadata fails closed.
 */
export function evaluateProductContractPrecedence(input: ProductContractPrecedenceInput): ProductContractPrecedenceResult {
  if (!DIGEST.test(input.incomingContractDigest)) return rejected("ACCEPTED_CONTRACT_NOT_PROVEN");
  if (input.acceptedContractDigest === null || !DIGEST.test(input.acceptedContractDigest)) return rejected("ACCEPTED_CONTRACT_NOT_PROVEN");
  if (input.incomingContractDigest.toLowerCase() === input.acceptedContractDigest.toLowerCase()) {
    return { allowed: true, decision: "NO_CHANGE", reason: "UNCHANGED_CONTRACT" };
  }
  if (input.disposition !== "PROMOTE_REQUIRED_CHANGE") return rejected("PROMOTION_DISPOSITION_REQUIRED");
  if (!input.promotionBasis || !PRODUCT_CONTRACT_PROMOTION_BASES.includes(input.promotionBasis)) return rejected("PROMOTION_BASIS_REQUIRED");
  const references = [...new Set((input.evidenceReferences ?? []).map(reference => reference.trim()).filter(Boolean))];
  if (references.length === 0) return rejected("AUTHORITATIVE_EVIDENCE_REQUIRED");
  if (input.authority !== "PM_HUMAN") return rejected("PM_HUMAN_AUTHORITY_REQUIRED");
  if (input.predecessorContractDigest?.toLowerCase() !== input.acceptedContractDigest.toLowerCase()) return rejected("PREDECESSOR_CONTRACT_MISMATCH");
  return { allowed: true, decision: "PROMOTION_REQUIRED", reason: "PROMOTION_AUTHORIZED" };
}
