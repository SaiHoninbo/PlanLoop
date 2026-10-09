import type { GoalExecutableVerifierBindingV1 } from "./goalExecutableVerifierBindingV1.js";
import { readGoalExecutableVerifierBindingsV1 } from "./goalExecutableVerifierBindingV1.js";
import { parseGoalContractV2Payload, type GoalContractPayloadV2 } from "./goalContractV2.js";
import type { UiSourceSemanticImpactV1, UiSourceSemanticIdentityReferenceV1 } from "./uiSourceSemanticBindingV1.js";

export const UI_SEMANTIC_IMPACT_VERIFIER_PROJECTION_V1 = 1 as const;

export type UiSemanticImpactVerifierProjectionDispositionV1 =
  | "IMPACT_SCOPED_VERIFICATION"
  | "NORMAL_VERIFICATION_UNCHANGED"
  | "EXPAND_SCOPE";

export type UiSemanticImpactVerifierProjectionReasonV1 =
  | "UPSTREAM_EXPAND_SCOPE"
  | "BINDING_MISSING_OR_INVALID"
  | "BINDING_REVISION_STALE"
  | "CHANGE_SET_NOT_CURRENT_AND_COMPLETE"
  | "CHANGE_SET_MISSING_OR_INVALID"
  | "UI_SEMANTIC_IDENTITIES_MISSING_OR_INVALID"
  | "UI_SEMANTIC_MAPPING_INCOMPLETE"
  | "SOURCE_NOT_MAPPED"
  | "UI_IMPACT_INVALID"
  | "GOAL_CONTRACT_INVALID"
  | "SOURCE_BINDING_MISSING"
  | "SOURCE_BINDING_MISMATCH"
  | "UI_SEMANTIC_IDENTITY_MISMATCH"
  | "SEMANTIC_DECLARATION_MISSING"
  | "SEMANTIC_CLAIM_MISSING"
  | "SEMANTIC_CLAIM_MISMATCH"
  | "SEMANTIC_OBLIGATION_MISSING"
  | "SEMANTIC_OBLIGATION_MISMATCH"
  | "EXECUTABLE_VERIFIER_BINDING_MISSING"
  | "EXECUTABLE_VERIFIER_BINDING_INVALID"
  | "NO_CLOSURE_BLOCKING_OBLIGATIONS";

/** A read-only projection over the existing Goal contract and verifier binding. */
export interface UiSemanticImpactVerifierProjectionV1 {
  readonly projectionVersion: typeof UI_SEMANTIC_IMPACT_VERIFIER_PROJECTION_V1;
  readonly disposition: UiSemanticImpactVerifierProjectionDispositionV1;
  readonly normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED";
  readonly affectedUiSemantics: readonly UiSourceSemanticIdentityReferenceV1[];
  readonly requiredObligationIds: readonly string[];
  readonly selectedExistingVerifiers: readonly GoalExecutableVerifierBindingV1[];
  readonly reasonCodes: readonly UiSemanticImpactVerifierProjectionReasonV1[];
}

const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const UPSTREAM_EXPANSION_REASONS = [
  "BINDING_MISSING_OR_INVALID",
  "BINDING_REVISION_STALE",
  "CHANGE_SET_NOT_CURRENT_AND_COMPLETE",
  "CHANGE_SET_MISSING_OR_INVALID",
  "UI_SEMANTIC_IDENTITIES_MISSING_OR_INVALID",
  "UI_SEMANTIC_MAPPING_INCOMPLETE",
  "SOURCE_NOT_MAPPED",
] as const;
type UiSourceImpactExpansionReasonV1 = Extract<UiSourceSemanticImpactV1, { disposition: "EXPAND_SCOPE" }>["reason"];

function compareUtf8Bytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isStableId(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && STABLE_ID.test(value);
}

function identityKey(identity: UiSourceSemanticIdentityReferenceV1): string {
  return `${identity.uiSurfaceId}\u0000${identity.semanticId}`;
}

function sortedUnique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].sort(compareUtf8Bytes);
}

function projection(
  disposition: UiSemanticImpactVerifierProjectionDispositionV1,
  affectedUiSemantics: readonly UiSourceSemanticIdentityReferenceV1[] = [],
  requiredObligationIds: readonly string[] = [],
  selectedExistingVerifiers: readonly GoalExecutableVerifierBindingV1[] = [],
  reasonCodes: readonly UiSemanticImpactVerifierProjectionReasonV1[] = [],
): UiSemanticImpactVerifierProjectionV1 {
  return {
    projectionVersion: UI_SEMANTIC_IMPACT_VERIFIER_PROJECTION_V1,
    disposition,
    normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
    affectedUiSemantics: [...affectedUiSemantics].sort((left, right) =>
      compareUtf8Bytes(left.uiSurfaceId, right.uiSurfaceId) || compareUtf8Bytes(left.semanticId, right.semanticId)),
    requiredObligationIds: sortedUnique(requiredObligationIds),
    selectedExistingVerifiers: [...selectedExistingVerifiers].sort((left, right) => compareUtf8Bytes(left.obligationId, right.obligationId)),
    reasonCodes: sortedUnique(reasonCodes),
  };
}

function parseImpact(value: unknown): UiSourceSemanticImpactV1 {
  const root = record(value);
  if (!root) throw new Error("invalid impact object");
  if (root.disposition === "EXPAND_SCOPE") {
    if (Object.keys(root).length !== 2 || typeof root.reason !== "string"
      || !(UPSTREAM_EXPANSION_REASONS as readonly string[]).includes(root.reason)) throw new Error("invalid expansion impact");
    return { disposition: "EXPAND_SCOPE", reason: root.reason as UiSourceImpactExpansionReasonV1 };
  }
  if (root.disposition !== "IMPACT_SCOPED_VERIFICATION"
    || Object.keys(root).length !== 4
    || !Number.isSafeInteger(root.bindingRevision) || (root.bindingRevision as number) < 1
    || typeof root.bindingDigest !== "string" || !SHA256.test(root.bindingDigest)
    || !Array.isArray(root.affected) || root.affected.length === 0 || root.affected.length > 256) {
    throw new Error("invalid scoped impact");
  }
  const identities = root.affected.map((candidate) => {
    const item = record(candidate);
    if (!item || Object.keys(item).length !== 2 || !isStableId(item.uiSurfaceId) || !isStableId(item.semanticId)) {
      throw new Error("invalid affected UI semantic");
    }
    return { uiSurfaceId: item.uiSurfaceId, semanticId: item.semanticId };
  });
  if (new Set(identities.map(identityKey)).size !== identities.length) throw new Error("duplicate affected UI semantic");
  return {
    disposition: "IMPACT_SCOPED_VERIFICATION",
    bindingRevision: root.bindingRevision as number,
    bindingDigest: root.bindingDigest,
    affected: identities,
  };
}

function claimScopeMatches(
  scope: GoalContractPayloadV2["acceptanceClaims"][number]["scope"],
  semanticId: string,
  semanticClass: string,
): boolean {
  if (!scope || Array.isArray(scope) || typeof scope !== "object") return false;
  const value = scope as Record<string, unknown>;
  return value.semanticId === semanticId && value.semanticClass === semanticClass;
}

/**
 * Projects UI impact onto the Goal's existing required semantic obligations
 * and explicit executable verifier bindings. It never infers a verifier.
 */
export function projectUiSemanticImpactToExistingVerifiersV1(input: {
  readonly impact: UiSourceSemanticImpactV1 | unknown;
  readonly goalContract: unknown;
}): UiSemanticImpactVerifierProjectionV1 {
  let impact: UiSourceSemanticImpactV1;
  try {
    impact = parseImpact(input.impact);
  } catch {
    return projection("EXPAND_SCOPE", [], [], [], ["UI_IMPACT_INVALID"]);
  }

  if (impact.disposition === "EXPAND_SCOPE") {
    return projection("EXPAND_SCOPE", [], [], [], ["UPSTREAM_EXPAND_SCOPE", impact.reason]);
  }

  let contract: GoalContractPayloadV2;
  try {
    contract = parseGoalContractV2Payload(input.goalContract);
  } catch {
    return projection("EXPAND_SCOPE", impact.affected, [], [], ["GOAL_CONTRACT_INVALID"]);
  }

  const reasonCodes = new Set<UiSemanticImpactVerifierProjectionReasonV1>();
  const identityKeys = new Set((contract.uiSemanticIdentities ?? []).map(identityKey));
  const sourceBinding = contract.uiSourceSemanticBinding;
  if (!sourceBinding) {
    return projection("EXPAND_SCOPE", impact.affected, [], [], ["SOURCE_BINDING_MISSING"]);
  }
  if (impact.bindingRevision !== sourceBinding.bindingRevision || impact.bindingDigest !== sourceBinding.bindingDigest) {
    return projection("EXPAND_SCOPE", impact.affected, [], [], ["SOURCE_BINDING_MISMATCH"]);
  }
  const boundIdentityKeys = new Set(sourceBinding.bindings.map(identityKey));
  if (!identityKeys.size || [...identityKeys].some((key) => !boundIdentityKeys.has(key))) {
    return projection("EXPAND_SCOPE", impact.affected, [], [], ["UI_SEMANTIC_MAPPING_INCOMPLETE"]);
  }
  const declarations = new Map((contract.semanticDeclarations ?? []).map((item) => [item.semanticId, item]));
  const claims = new Map(contract.acceptanceClaims.map((item) => [item.claimId, item]));
  const obligations = new Map(contract.proofObligations.map((item) => [item.obligationId, item]));
  const requiredObligationIds: string[] = [];
  const eligibleObligationIds: string[] = [];
  let hasClosureBlockingSemantic = false;

  for (const affected of impact.affected) {
    const key = identityKey(affected);
    if (!identityKeys.has(key)) {
      reasonCodes.add("UI_SEMANTIC_IDENTITY_MISMATCH");
      continue;
    }
    const declaration = declarations.get(affected.semanticId);
    if (!declaration) {
      reasonCodes.add("SEMANTIC_DECLARATION_MISSING");
      continue;
    }

    const claimId = `semantic:${declaration.semanticId}`;
    const obligationId = `semantic:${declaration.semanticId}:proof`;
    const claim = claims.get(claimId);
    const obligation = obligations.get(obligationId);

    if (!declaration.closureBlocking) {
      // A non-blocking declaration may be represented by an optional claim,
      // but must never acquire a required claim or a mismatched obligation.
      if (claim && (claim.proposition !== declaration.statement
        || !claimScopeMatches(claim.scope, declaration.semanticId, declaration.semanticClass)
        || claim.applicability !== "APPLICABLE"
        || claim.required)) reasonCodes.add("SEMANTIC_CLAIM_MISMATCH");
      if (obligation && (!claim || obligation.claimId !== claimId || claim.required)) {
        reasonCodes.add("SEMANTIC_OBLIGATION_MISMATCH");
      }
      continue;
    }

    hasClosureBlockingSemantic = true;
    requiredObligationIds.push(obligationId);
    if (!claim) reasonCodes.add("SEMANTIC_CLAIM_MISSING");
    else if (!claim.required || claim.proposition !== declaration.statement
      || !claimScopeMatches(claim.scope, declaration.semanticId, declaration.semanticClass)
      || claim.applicability !== "APPLICABLE") reasonCodes.add("SEMANTIC_CLAIM_MISMATCH");

    if (!obligation) reasonCodes.add("SEMANTIC_OBLIGATION_MISSING");
    else if (obligation.claimId !== claimId) reasonCodes.add("SEMANTIC_OBLIGATION_MISMATCH");

    if (claim?.required && claim.proposition === declaration.statement
      && claimScopeMatches(claim.scope, declaration.semanticId, declaration.semanticClass)
      && claim.applicability === "APPLICABLE" && obligation?.claimId === claimId) {
      eligibleObligationIds.push(obligationId);
    }
  }

  if (reasonCodes.size > 0) {
    return projection("EXPAND_SCOPE", impact.affected, requiredObligationIds, [], [...reasonCodes]);
  }

  if (!hasClosureBlockingSemantic) {
    return projection("NORMAL_VERIFICATION_UNCHANGED", impact.affected, [], [], ["NO_CLOSURE_BLOCKING_OBLIGATIONS"]);
  }

  let existingBindings;
  try {
    existingBindings = readGoalExecutableVerifierBindingsV1(contract)?.bindings ?? [];
  } catch {
    return projection("EXPAND_SCOPE", impact.affected, requiredObligationIds, [], ["EXECUTABLE_VERIFIER_BINDING_INVALID"]);
  }
  const bindingsByObligation = new Map(existingBindings.map((binding) => [binding.obligationId, binding]));
  const selectedExistingVerifiers = sortedUnique(eligibleObligationIds)
    .map((obligationId) => bindingsByObligation.get(obligationId))
    .filter((binding): binding is GoalExecutableVerifierBindingV1 => binding !== undefined);
  if (selectedExistingVerifiers.length !== sortedUnique(eligibleObligationIds).length) {
    return projection("EXPAND_SCOPE", impact.affected, requiredObligationIds, [], ["EXECUTABLE_VERIFIER_BINDING_MISSING"]);
  }

  return projection("IMPACT_SCOPED_VERIFICATION", impact.affected, requiredObligationIds, selectedExistingVerifiers);
}
