import { readGoalExecutableVerifierBindingsV1 } from "./goalExecutableVerifierBindingV1.js";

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
}
export type GoalContractV2 = GoalContractPayloadV2;

const V2_KEYS = [
  "objective", "acceptanceClaims", "proofObligations", "constraints", "nonGoals", "stopConditions", "verificationPolicy",
  "invariants", "forbiddenEffects", "realityRequirements", "capabilityRequirements", "authorityRequirements", "assumptions", "uncertainties",
] as const;
const CLAIM_KEYS = ["claimId", "proposition", "scope", "required", "criticality", "applicability"] as const;
const OBLIGATION_KEYS = ["obligationId", "claimId", "acceptableEvidenceClasses", "freshnessRequirement", "independenceRequirement", "completenessRequirement", "requiredContradictionSearches"] as const;
const CONTRADICTION_SEARCH_REQUIREMENT_KEYS = ["requirementId", "surfaceId", "strategyId"] as const;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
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
  };
}

/** Short alias used by callers that name the version before the payload. */
export const parseGoalContractPayloadV2 = parseGoalContractV2Payload;
export const parseGoalContractV2 = parseGoalContractV2Payload;

export function canonicalGoalContractV2Bytes(payload: GoalContractPayloadV2): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2 }));
}
