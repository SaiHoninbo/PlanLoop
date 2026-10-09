import { readGoalExecutableVerifierBindingsV1 } from "./goalExecutableVerifierBindingV1.js";
import {
  assertUiSourceSemanticBindingReferences,
  parseUiSourceSemanticBindingV1,
  type UiSourceSemanticBindingV1,
} from "./uiSourceSemanticBindingV1.js";

function compareUtf8Bytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON does not support non-finite numbers");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareUtf8Bytes);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error("canonical JSON does not support undefined, bigint, function, or symbol values");
}

/**
 * Additive Goal Contract V2.  V1 deliberately remains in goalBinding.ts and
 * its exact parser is not widened.  This module owns only the new semantic
 * shape and can therefore evolve without changing an existing V1 consumer.
 */
export const GOAL_CONTRACT_SCHEMA_VERSION_V1 = 1 as const;
export const GOAL_CONTRACT_SCHEMA_VERSION_V2 = 2 as const;

export const GOAL_CLAIM_CRITICALITIES = ["CRITICAL", "REQUIRED", "OPTIONAL"] as const;
export type GoalClaimCriticality = typeof GOAL_CLAIM_CRITICALITIES[number];

export const GOAL_CLAIM_APPLICABILITIES = ["APPLICABLE", "NOT_APPLICABLE"] as const;
export type GoalClaimApplicability = typeof GOAL_CLAIM_APPLICABILITIES[number];

export type GoalClaimScope = readonly string[] | Record<string, unknown>;

/** Canonical semantic declaration classes materialized from EngineeringIntent V2. */
export const GOAL_SEMANTIC_CLASSES_V2 = [
  "ACCEPTANCE_REQUIREMENT",
  "INVARIANT",
  "FORBIDDEN_EFFECT",
  "REALITY_REQUIREMENT",
  "CAPABILITY_REQUIREMENT",
  "AUTHORITY_REQUIREMENT",
  "ASSUMPTION",
  "UNCERTAINTY",
] as const;
export type GoalSemanticClassV2 = typeof GOAL_SEMANTIC_CLASSES_V2[number];

/** Stable, source-addressable semantic material carried by GoalContractV2. */
export interface GoalSemanticDeclarationV2 {
  semanticId: string;
  statement: string;
  semanticClass: GoalSemanticClassV2;
  closureBlocking: boolean;
}

/** UI identity for an existing semantic declaration; it carries no product semantics of its own. */
export interface GoalUiSemanticIdentityV2 {
  readonly semanticId: string;
  readonly uiSurfaceId: string;
  readonly stateId?: string;
  readonly transitionId?: string;
  readonly fromStateId?: string;
  readonly toStateId?: string;
}

export interface GoalAcceptanceClaim {
  claimId: string;
  proposition: string;
  scope: GoalClaimScope;
  /** Whether this claim is necessary for closure, independent of importance. */
  required: boolean;
  criticality: GoalClaimCriticality;
  applicability: GoalClaimApplicability;
}

/**
 * Requirements are intentionally typed as bounded data rather than a
 * verifier identity or command.  A runtime may choose a proof strategy later.
 */
export type GoalProofRequirement = string | Record<string, unknown>;

/** Explicitly required, bounded contradiction-search obligation. */
export interface GoalContradictionSearchRequirement {
  requirementId: string;
  surfaceId: string;
  strategyId: string;
}

export interface GoalProofObligation {
  obligationId: string;
  claimId: string;
  acceptableEvidenceClasses: readonly string[];
  freshnessRequirement: GoalProofRequirement;
  independenceRequirement: GoalProofRequirement;
  completenessRequirement: GoalProofRequirement;
  /** Presence declares a required search; absence makes no search-completion claim. */
  requiredContradictionSearches?: readonly GoalContradictionSearchRequirement[];
}

export type AcceptanceClaim = GoalAcceptanceClaim;
export type ProofObligation = GoalProofObligation;

export interface GoalContractPayloadV2 {
  objective: string;
  acceptanceClaims: readonly GoalAcceptanceClaim[];
  proofObligations: readonly GoalProofObligation[];
  constraints: readonly string[];
  nonGoals: readonly string[];
  stopConditions: readonly string[];
  verificationPolicy: Record<string, unknown>;
  invariants?: readonly string[];
  forbiddenEffects?: readonly string[];
  realityRequirements?: readonly string[];
  capabilityRequirements?: readonly string[];
  authorityRequirements?: readonly string[];
  assumptions?: readonly string[];
  uncertainties?: readonly string[];
  semanticDeclarations?: readonly GoalSemanticDeclarationV2[];
  uiSemanticIdentities?: readonly GoalUiSemanticIdentityV2[];
  uiSourceSemanticBinding?: UiSourceSemanticBindingV1;
}
export type GoalContractV2 = GoalContractPayloadV2;

const V2_KEYS = [
  "objective", "acceptanceClaims", "proofObligations", "constraints", "nonGoals", "stopConditions", "verificationPolicy",
  "invariants", "forbiddenEffects", "realityRequirements", "capabilityRequirements", "authorityRequirements", "assumptions", "uncertainties",
  "semanticDeclarations", "uiSemanticIdentities", "uiSourceSemanticBinding",
] as const;
const CLAIM_KEYS = ["claimId", "proposition", "scope", "required", "criticality", "applicability"] as const;
const OBLIGATION_KEYS = ["obligationId", "claimId", "acceptableEvidenceClasses", "freshnessRequirement", "independenceRequirement", "completenessRequirement", "requiredContradictionSearches"] as const;
const CONTRADICTION_SEARCH_REQUIREMENT_KEYS = ["requirementId", "surfaceId", "strategyId"] as const;
const SEMANTIC_DECLARATION_KEYS = ["semanticId", "statement", "semanticClass", "closureBlocking"] as const;
const UI_SEMANTIC_IDENTITY_KEYS = ["semanticId", "uiSurfaceId"] as const;
const UI_SEMANTIC_IDENTITY_OPTIONAL_KEYS = ["stateId", "transitionId", "fromStateId", "toStateId"] as const;
const STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function exactWithOptional(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  name: string,
): void {
  exact(value, [...requiredKeys, ...optionalKeys], name);
  for (const key of requiredKeys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function text(value: unknown, name: string, max = 4096): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) throw new Error(`${name} must be bounded and non-empty`);
  return normalized;
}

function list(value: unknown, name: string, maxItems = 256): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${name} must be a bounded array`);
  return value.map((entry, index) => text(entry, `${name}[${index}]`, 2048));
}

function boundedRequirement(value: unknown, name: string): GoalProofRequirement {
  if (typeof value === "string") return text(value, name, 1024);
  const root = record(value, name);
  if (Object.keys(root).length > 32) throw new Error(`${name} has too many fields`);
  // Requirements are data, but reject unsafe values before they become part
  // of a digest.  canonicalJson performs the recursive finite-value check.
  canonicalJson(root);
  return root;
}

function scope(value: unknown, name: string): GoalClaimScope {
  if (Array.isArray(value)) return list(value, name, 128);
  const root = record(value, name);
  if (Object.keys(root).length > 64) throw new Error(`${name} has too many fields`);
  canonicalJson(root);
  return root;
}

function criticality(value: unknown, name: string): GoalClaimCriticality {
  if (typeof value !== "string") throw new Error(`${name} is invalid`);
  const normalized = value.trim().toUpperCase() as GoalClaimCriticality;
  if (!(GOAL_CLAIM_CRITICALITIES as readonly string[]).includes(normalized)) throw new Error(`${name} is invalid`);
  return normalized;
}

function applicability(value: unknown, name: string): GoalClaimApplicability {
  if (value === true) return "APPLICABLE";
  if (value === false) return "NOT_APPLICABLE";
  if (typeof value !== "string") throw new Error(`${name} is invalid`);
  const normalized = value.trim().toUpperCase() as GoalClaimApplicability;
  if (!(GOAL_CLAIM_APPLICABILITIES as readonly string[]).includes(normalized)) throw new Error(`${name} is invalid`);
  return normalized;
}

function optionalLists(root: Record<string, unknown>): Pick<GoalContractPayloadV2, "invariants" | "forbiddenEffects" | "realityRequirements" | "capabilityRequirements" | "authorityRequirements" | "assumptions" | "uncertainties"> {
  const fields = ["invariants", "forbiddenEffects", "realityRequirements", "capabilityRequirements", "authorityRequirements", "assumptions", "uncertainties"] as const;
  const result: Record<string, readonly string[]> = {};
  for (const field of fields) if (root[field] !== undefined) result[field] = list(root[field], field);
  return result as Pick<GoalContractPayloadV2, "invariants" | "forbiddenEffects" | "realityRequirements" | "capabilityRequirements" | "authorityRequirements" | "assumptions" | "uncertainties">;
}

function semanticDeclarations(value: unknown): GoalSemanticDeclarationV2[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error("semanticDeclarations must be a bounded array");
  const ids = new Set<string>();
  const parsed = value.map((raw, index) => {
    const item = record(raw, `semanticDeclarations[${index}]`);
    exact(item, SEMANTIC_DECLARATION_KEYS, `semanticDeclarations[${index}]`);
    const semanticId = text(item.semanticId, `semanticDeclarations[${index}].semanticId`, 128);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(semanticId)) throw new Error(`semanticDeclarations[${index}].semanticId is invalid`);
    if (ids.has(semanticId)) throw new Error(`duplicate semantic declaration ${semanticId}`);
    ids.add(semanticId);
    if (typeof item.semanticClass !== "string" || !(GOAL_SEMANTIC_CLASSES_V2 as readonly string[]).includes(item.semanticClass)) {
      throw new Error(`semanticDeclarations[${index}].semanticClass is invalid`);
    }
    if (typeof item.closureBlocking !== "boolean") throw new Error(`semanticDeclarations[${index}].closureBlocking must be boolean`);
    return {
      semanticId,
      statement: text(item.statement, `semanticDeclarations[${index}].statement`),
      semanticClass: item.semanticClass as GoalSemanticClassV2,
      closureBlocking: item.closureBlocking,
    };
  });
  return parsed.sort((left, right) => compareUtf8Bytes(left.semanticId, right.semanticId));
}

/** Parse and canonically order UI identities that reference semantic declarations. */
export function parseGoalUiSemanticIdentitiesV2(value: unknown): GoalUiSemanticIdentityV2[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error("uiSemanticIdentities must be a bounded array");
  const stateIdentityKeys = new Set<string>();
  const transitionIdentityKeys = new Set<string>();
  const parsed = value.map((raw, index) => {
    const name = `uiSemanticIdentities[${index}]`;
    const item = record(raw, name);
    exactWithOptional(item, UI_SEMANTIC_IDENTITY_KEYS, UI_SEMANTIC_IDENTITY_OPTIONAL_KEYS, name);
    const parseId = (candidate: unknown, field: string): string => {
      const result = text(candidate, `${name}.${field}`, 128);
      if (!STABLE_ID_PATTERN.test(result)) throw new Error(`${name}.${field} is invalid`);
      return result;
    };
    const hasTransitionId = Object.prototype.hasOwnProperty.call(item, "transitionId");
    const hasFromStateId = Object.prototype.hasOwnProperty.call(item, "fromStateId");
    const hasToStateId = Object.prototype.hasOwnProperty.call(item, "toStateId");
    if (hasTransitionId !== hasFromStateId || hasTransitionId !== hasToStateId) {
      throw new Error(`${name} transitionId, fromStateId, and toStateId must be provided together`);
    }
    const identity: GoalUiSemanticIdentityV2 = {
      semanticId: parseId(item.semanticId, "semanticId"),
      uiSurfaceId: parseId(item.uiSurfaceId, "uiSurfaceId"),
      ...(Object.prototype.hasOwnProperty.call(item, "stateId") ? { stateId: parseId(item.stateId, "stateId") } : {}),
      ...(hasTransitionId ? {
        transitionId: parseId(item.transitionId, "transitionId"),
        fromStateId: parseId(item.fromStateId, "fromStateId"),
        toStateId: parseId(item.toStateId, "toStateId"),
      } : {}),
    };
    if (identity.transitionId !== undefined) {
      const key = `${identity.uiSurfaceId}\u0000${identity.transitionId}`;
      if (transitionIdentityKeys.has(key)) throw new Error(`duplicate UI transition identity ${identity.uiSurfaceId}/${identity.transitionId}`);
      transitionIdentityKeys.add(key);
    } else {
      const key = `${identity.uiSurfaceId}\u0000${identity.semanticId}\u0000${identity.stateId ?? ""}`;
      if (stateIdentityKeys.has(key)) throw new Error(`duplicate UI surface semantic identity ${identity.uiSurfaceId}/${identity.semanticId}`);
      stateIdentityKeys.add(key);
    }
    return identity;
  });
  return parsed.sort((left, right) =>
    compareUtf8Bytes(left.uiSurfaceId, right.uiSurfaceId)
      || compareUtf8Bytes(left.semanticId, right.semanticId)
      || compareUtf8Bytes(left.stateId ?? "", right.stateId ?? "")
      || compareUtf8Bytes(left.transitionId ?? "", right.transitionId ?? ""));
}

function assertUiSemanticIdentityReferences(
  identities: readonly GoalUiSemanticIdentityV2[] | undefined,
  declarations: readonly GoalSemanticDeclarationV2[] | undefined,
): void {
  if (!identities?.length) return;
  if (!declarations?.length) throw new Error("uiSemanticIdentities require semanticDeclarations");
  const semanticIds = new Set(declarations.map((declaration) => declaration.semanticId));
  for (const identity of identities) {
    if (!semanticIds.has(identity.semanticId)) throw new Error(`uiSemanticIdentities references unknown semanticId ${identity.semanticId}`);
  }
}

function assertSemanticClosureConsistency(
  declarations: readonly GoalSemanticDeclarationV2[] | undefined,
  claims: readonly GoalAcceptanceClaim[],
  obligations: readonly GoalProofObligation[],
): void {
  if (!declarations) return;
  for (const declaration of declarations) {
    if (!declaration.closureBlocking) continue;
    const claimId = `semantic:${declaration.semanticId}`;
    const claim = claims.find((candidate) => candidate.claimId === claimId);
    const claimScope = claim?.scope;
    const claimScopeRecord = claimScope && !Array.isArray(claimScope)
      ? claimScope as Record<string, unknown>
      : null;
    if (!claim
      || claim.required !== true
      || claim.proposition !== declaration.statement
      || !claimScopeRecord
      || claimScopeRecord.semanticId !== declaration.semanticId
      || claimScopeRecord.semanticClass !== declaration.semanticClass) {
      throw new Error(`closure-blocking semantic declaration ${declaration.semanticId} requires its matching required acceptance claim`);
    }
    const obligationId = `semantic:${declaration.semanticId}:proof`;
    const obligation = obligations.find((candidate) => candidate.obligationId === obligationId);
    if (!obligation || obligation.claimId !== claimId) {
      throw new Error(`closure-blocking semantic declaration ${declaration.semanticId} requires its matching proof obligation`);
    }
  }
}

export function parseGoalContractV2Payload(input: unknown): GoalContractPayloadV2 {
  const root = record(input, "contractPayloadV2");
  exact(root, V2_KEYS, "contractPayloadV2");
  const acceptanceClaims = root.acceptanceClaims;
  if (!Array.isArray(acceptanceClaims) || acceptanceClaims.length > 512) throw new Error("acceptanceClaims must be a bounded array");
  const claims = acceptanceClaims.map((raw, index) => {
    const item = record(raw, `acceptanceClaims[${index}]`);
    exact(item, CLAIM_KEYS, `acceptanceClaims[${index}]`);
    return {
      claimId: text(item.claimId, `acceptanceClaims[${index}].claimId`, 256),
      proposition: text(item.proposition, `acceptanceClaims[${index}].proposition`),
      scope: scope(item.scope, `acceptanceClaims[${index}].scope`),
      required: (() => {
        if (typeof item.required !== "boolean") throw new Error(`acceptanceClaims[${index}].required must be boolean`);
        return item.required;
      })(),
      criticality: criticality(item.criticality, `acceptanceClaims[${index}].criticality`),
      applicability: applicability(item.applicability, `acceptanceClaims[${index}].applicability`),
    } satisfies GoalAcceptanceClaim;
  });
  const ids = new Set<string>();
  for (const claim of claims) {
    if (ids.has(claim.claimId)) throw new Error(`duplicate acceptance claim ${claim.claimId}`);
    ids.add(claim.claimId);
  }
  const rawObligations = root.proofObligations;
  if (!Array.isArray(rawObligations) || rawObligations.length > 512) throw new Error("proofObligations must be a bounded array");
  const obligationIds = new Set<string>();
  const contradictionRequirementIds = new Set<string>();
  const proofObligations = rawObligations.map((raw, index) => {
    const item = record(raw, `proofObligations[${index}]`);
    exact(item, OBLIGATION_KEYS, `proofObligations[${index}]`);
    const obligationId = text(item.obligationId, `proofObligations[${index}].obligationId`, 256);
    if (obligationIds.has(obligationId)) throw new Error(`duplicate proof obligation ${obligationId}`);
    obligationIds.add(obligationId);
    const claimId = text(item.claimId, `proofObligations[${index}].claimId`, 256);
    if (!ids.has(claimId)) throw new Error(`proof obligation references unknown claim ${claimId}`);
    let requiredContradictionSearches: GoalContradictionSearchRequirement[] | undefined;
    if (item.requiredContradictionSearches !== undefined) {
      if (!Array.isArray(item.requiredContradictionSearches) || item.requiredContradictionSearches.length > 32) {
        throw new Error(`proofObligations[${index}].requiredContradictionSearches must be a bounded array`);
      }
      requiredContradictionSearches = item.requiredContradictionSearches.map((rawRequirement, requirementIndex) => {
        const requirement = record(rawRequirement, `proofObligations[${index}].requiredContradictionSearches[${requirementIndex}]`);
        exact(requirement, CONTRADICTION_SEARCH_REQUIREMENT_KEYS, `proofObligations[${index}].requiredContradictionSearches[${requirementIndex}]`);
        const requirementId = text(requirement.requirementId, `proofObligations[${index}].requiredContradictionSearches[${requirementIndex}].requirementId`, 256);
        if (contradictionRequirementIds.has(requirementId)) throw new Error(`duplicate contradiction search requirement ${requirementId}`);
        contradictionRequirementIds.add(requirementId);
        return {
          requirementId,
          surfaceId: text(requirement.surfaceId, `proofObligations[${index}].requiredContradictionSearches[${requirementIndex}].surfaceId`, 256),
          strategyId: text(requirement.strategyId, `proofObligations[${index}].requiredContradictionSearches[${requirementIndex}].strategyId`, 256),
        };
      });
    }
    return {
      obligationId,
      claimId,
      acceptableEvidenceClasses: (() => {
        const classes = list(item.acceptableEvidenceClasses, `proofObligations[${index}].acceptableEvidenceClasses`, 128);
        if (classes.length === 0) throw new Error(`proofObligations[${index}].acceptableEvidenceClasses must not be empty`);
        return classes;
      })(),
      freshnessRequirement: boundedRequirement(item.freshnessRequirement, `proofObligations[${index}].freshnessRequirement`),
      independenceRequirement: boundedRequirement(item.independenceRequirement, `proofObligations[${index}].independenceRequirement`),
      completenessRequirement: boundedRequirement(item.completenessRequirement, `proofObligations[${index}].completenessRequirement`),
      ...(requiredContradictionSearches === undefined ? {} : { requiredContradictionSearches }),
    } satisfies GoalProofObligation;
  });
  const verificationPolicy = record(root.verificationPolicy, "verificationPolicy");
  canonicalJson(verificationPolicy);
  const declarations = root.semanticDeclarations === undefined ? undefined : semanticDeclarations(root.semanticDeclarations);
  const uiIdentities = root.uiSemanticIdentities === undefined ? undefined : parseGoalUiSemanticIdentitiesV2(root.uiSemanticIdentities);
  const uiSourceSemanticBinding = root.uiSourceSemanticBinding === undefined
    ? undefined
    : parseUiSourceSemanticBindingV1(root.uiSourceSemanticBinding);
  assertUiSemanticIdentityReferences(uiIdentities, declarations);
  assertUiSourceSemanticBindingReferences(uiSourceSemanticBinding, uiIdentities);
  assertSemanticClosureConsistency(declarations, claims, proofObligations);
  // Validate only the explicitly named extension. Semantic-only V2 remains
  // valid and makes no executable-verifier claim.
  readGoalExecutableVerifierBindingsV1({ acceptanceClaims: claims, proofObligations, verificationPolicy });
  return {
    objective: text(root.objective, "objective"),
    acceptanceClaims: claims,
    proofObligations,
    constraints: list(root.constraints, "constraints"),
    nonGoals: list(root.nonGoals, "nonGoals"),
    stopConditions: list(root.stopConditions, "stopConditions"),
    verificationPolicy,
    ...optionalLists(root),
    ...(declarations === undefined ? {} : { semanticDeclarations: declarations }),
    ...(uiIdentities === undefined ? {} : { uiSemanticIdentities: uiIdentities }),
    ...(uiSourceSemanticBinding === undefined ? {} : { uiSourceSemanticBinding }),
  };
}

/** Short alias used by callers that name the version before the payload. */
export const parseGoalContractPayloadV2 = parseGoalContractV2Payload;
export const parseGoalContractV2 = parseGoalContractV2Payload;

export function canonicalGoalContractV2Bytes(payload: GoalContractPayloadV2): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2 }));
}
