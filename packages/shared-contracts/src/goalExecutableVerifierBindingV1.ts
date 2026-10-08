import type { GoalAcceptanceCriterion, GoalVerificationContract } from "./goalBinding.js";
import type { GoalContractPayloadV2 } from "./goalContractV2.js";
import { parseGoalVerificationContract } from "./goalVerificationContract.js";
import { admitCandidateIntegrityObligationV1, CANDIDATE_INTEGRITY_VERIFIER_V1, CANDIDATE_INTEGRITY_SCOPE_V1 } from "./candidateIntegrityEvidenceV1.js";

/** An explicit selection carried by the existing immutable verificationPolicy.
 * TEST alone makes no selection. Runtime identity remains product-owned. */
export const GOAL_EXECUTABLE_VERIFIER_BINDINGS_V1_KEY = "executableVerifierBindingsV1" as const;

export interface GoalExecutableVerifierBindingV1 {
  obligationId: string;
  verification: GoalVerificationContract;
}

export interface GoalExecutableVerifierBindingsV1 {
  schemaVersion: 1;
  bindings: readonly GoalExecutableVerifierBindingV1[];
}

type SemanticContext = Pick<GoalContractPayloadV2, "acceptanceClaims" | "proofObligations" | "verificationPolicy">;

export function readGoalExecutableVerifierBindingsV1(context: SemanticContext): GoalExecutableVerifierBindingsV1 | null {
  if (!Object.prototype.hasOwnProperty.call(context.verificationPolicy, GOAL_EXECUTABLE_VERIFIER_BINDINGS_V1_KEY)) return null;
  const raw = record(context.verificationPolicy[GOAL_EXECUTABLE_VERIFIER_BINDINGS_V1_KEY], ["schemaVersion", "bindings"]);
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.bindings) || raw.bindings.length < 1 || raw.bindings.length > 16) {
    throw new Error("executable verifier bindings must have version 1 and 1–16 explicit bindings");
  }
  const seen = new Set<string>();
  const bindings = raw.bindings.map(input => {
    const binding = record(input, ["obligationId", "verification"]);
    const id = binding.obligationId;
    if (typeof id !== "string" || id.length === 0 || id.length > 256 || id !== id.trim() || seen.has(id)) {
      throw new Error("executable verifier obligation identity is invalid or duplicated");
    }
    seen.add(id);
    const obligation = context.proofObligations.find(value => value.obligationId === id);
    const claim = context.acceptanceClaims.find(value => value.claimId === obligation?.claimId);
    if (!obligation || !claim || claim.applicability !== "APPLICABLE") {
      throw new Error("executable verifier must bind an exact applicable TEST obligation and claim");
    }
    const verification = parseGoalVerificationContract(binding.verification);
    if (verification.verifierId === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId) {
      admitCandidateIntegrityObligationV1(claim, obligation, verification);
    } else if (!obligation.acceptableEvidenceClasses.includes("TEST")) {
      throw new Error("executable verifier requires an explicit TEST obligation");
    }
    if ([verification.verifierId, verification.verifierVersion, verification.verifierPolicyVersion].some(value => value.length > 256)) {
      throw new Error("executable verifier identity is unbounded");
    }
    return { obligationId: id, verification };
  });
  return { schemaVersion: 1, bindings };
}

/** Reuse the existing execution contract; criterionId is exactly obligationId.
 * Description and required are labels from the bound claim, never commands. */
export function projectGoalV2ExecutableVerification(context: SemanticContext): {
  verificationCriteria: GoalAcceptanceCriterion[];
  proofObligationBindings: { obligationId: string; claimId: string; semanticScope?: string }[];
} | null {
  const explicit = readGoalExecutableVerifierBindingsV1(context);
  if (!explicit) return null;
  const proofObligationBindings = explicit.bindings.map(binding => {
    const obligation = context.proofObligations.find(value => value.obligationId === binding.obligationId)!;
    return { obligationId: obligation.obligationId, claimId: obligation.claimId,
      ...(binding.verification.verifierId === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId ? { semanticScope: CANDIDATE_INTEGRITY_SCOPE_V1 } : {}) };
  });
  return {
    proofObligationBindings,
    verificationCriteria: explicit.bindings.map((binding, index) => {
      const claim = context.acceptanceClaims.find(value => value.claimId === proofObligationBindings[index].claimId)!;
      return { criterionId: binding.obligationId, description: claim.proposition, required: claim.required, verification: binding.verification };
    }),
  };
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("executable verifier binding must be an object");
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) {
    throw new Error("executable verifier binding keys are invalid");
  }
  return result;
}
