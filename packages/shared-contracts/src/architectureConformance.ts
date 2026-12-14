import { createHash } from "node:crypto";

/**
 * Typed, provider-neutral architecture invariants and their pure conformance
 * evaluation.  This module is deliberately a value-level contract only: it
 * does not discover source files, grant authority, or persist state.
 */

export const ARCHITECTURE_CONFORMANCE_STATES = ["CONFORMANT", "ARCHITECTURE_DRIFT", "NOT_PROVEN"] as const;
export type ArchitectureConformanceState = typeof ARCHITECTURE_CONFORMANCE_STATES[number];

export const ARCHITECTURE_FIT_STATES = ["PASS", "FAIL", "NOT_PROVEN"] as const;
export type ArchitectureFitState = typeof ARCHITECTURE_FIT_STATES[number];

export const LEGACY_IMPLEMENTATION_STATES = ["PRESENT", "ABSENT", "NOT_PROVEN"] as const;
export type LegacyImplementationState = typeof LEGACY_IMPLEMENTATION_STATES[number];

export interface ArchitectureInvariant {
  readonly invariantId: string;
  readonly requiredCapability: string;
  readonly requiredOwner: string;
  readonly forbiddenOwners: readonly string[];
  readonly requiredRole: string | null;
  readonly forbiddenRoles: readonly string[];
}

export interface PrimitiveOwnerObservation {
  readonly capability: string;
  readonly owner: string | null;
  readonly role: string | null;
  readonly provenance: string | null;
}

export interface PrimitiveOwnerFit {
  readonly invariantId: string;
  readonly capabilityFit: ArchitectureFitState;
  readonly ownerFit: ArchitectureFitState;
  readonly reasons: readonly string[];
}

export interface ArchitectureConformanceResult {
  readonly architectureConformance: ArchitectureConformanceState;
  readonly legacyImplementation: LegacyImplementationState;
  readonly primitiveOwnerFit: readonly PrimitiveOwnerFit[];
}

export function architectureInvariantProjectionDigest(input: {
  readonly contractSchemaVersion: number;
  readonly contractDigest: string;
  readonly architectureInvariants: readonly ArchitectureInvariant[] | null | undefined;
}): string {
  return createHash("sha256").update(JSON.stringify({
    contractSchemaVersion: input.contractSchemaVersion,
    contractDigest: input.contractDigest.toLowerCase(),
    architectureInvariants: input.architectureInvariants ?? null,
  })).digest("hex");
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function validId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function normalizeInvariant(value: ArchitectureInvariant, index: number): ArchitectureInvariant {
  if (!validId(value.invariantId) || !validId(value.requiredCapability) || !validId(value.requiredOwner)) {
    throw new Error(`architectureInvariants[${index}] identity is invalid`);
  }
  if (value.requiredRole !== null && !validId(value.requiredRole)) throw new Error(`architectureInvariants[${index}].requiredRole is invalid`);
  if (!Array.isArray(value.forbiddenOwners) || value.forbiddenOwners.some(owner => !validId(owner))) throw new Error(`architectureInvariants[${index}].forbiddenOwners is invalid`);
  if (!Array.isArray(value.forbiddenRoles) || value.forbiddenRoles.some(role => !validId(role))) throw new Error(`architectureInvariants[${index}].forbiddenRoles is invalid`);
  if (value.forbiddenOwners.includes(value.requiredOwner)) throw new Error(`architectureInvariants[${index}] forbids its required owner`);
  if (value.requiredRole !== null && value.forbiddenRoles.includes(value.requiredRole)) throw new Error(`architectureInvariants[${index}] forbids its required role`);
  return {
    invariantId: value.invariantId,
    requiredCapability: value.requiredCapability,
    requiredOwner: value.requiredOwner,
    forbiddenOwners: uniqueSorted(value.forbiddenOwners),
    requiredRole: value.requiredRole,
    forbiddenRoles: uniqueSorted(value.forbiddenRoles),
  };
}

/** Strict parser for the bounded GoalVersion V2 architecture invariant list. */
export function parseArchitectureInvariants(input: unknown): ArchitectureInvariant[] {
  if (!Array.isArray(input)) throw new Error("architectureInvariants must be an array");
  const seen = new Set<string>();
  return input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`architectureInvariants[${index}] must be an object`);
    const value = raw as Record<string, unknown>;
    const keys = ["invariantId", "requiredCapability", "requiredOwner", "forbiddenOwners", "requiredRole", "forbiddenRoles"];
    for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`architectureInvariants[${index}] contains unknown field ${key}`);
    for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`architectureInvariants[${index}].${key} is required`);
    const invariant = normalizeInvariant({
      invariantId: value.invariantId as string,
      requiredCapability: value.requiredCapability as string,
      requiredOwner: value.requiredOwner as string,
      forbiddenOwners: value.forbiddenOwners as string[],
      requiredRole: value.requiredRole as string | null,
      forbiddenRoles: value.forbiddenRoles as string[],
    }, index);
    if (seen.has(invariant.invariantId)) throw new Error(`architectureInvariants contains duplicate ${invariant.invariantId}`);
    seen.add(invariant.invariantId);
    return invariant;
  });
}

function evaluateInvariant(invariant: ArchitectureInvariant, observations: readonly PrimitiveOwnerObservation[]): PrimitiveOwnerFit {
  const candidates = observations.filter(observation => observation.capability === invariant.requiredCapability);
  if (candidates.length === 0) return {
    invariantId: invariant.invariantId,
    capabilityFit: "NOT_PROVEN",
    ownerFit: "NOT_PROVEN",
    reasons: ["required primitive capability was not observed"],
  };
  const capabilityFit: ArchitectureFitState = "PASS";
  const forbiddenObservation = candidates.some(candidate =>
    (candidate.owner !== null && invariant.forbiddenOwners.includes(candidate.owner))
    || (candidate.role !== null && invariant.forbiddenRoles.includes(candidate.role)));
  const matchingOwners = candidates.filter(candidate => candidate.owner === invariant.requiredOwner);
  const unknownOwnerFact = candidates.some(candidate => candidate.owner === null)
    || candidates.some(candidate => candidate.role === null
      && (invariant.forbiddenRoles.length > 0
        || (candidate.owner === invariant.requiredOwner && invariant.requiredRole !== null)));
  const matchingOwner = matchingOwners.some(candidate =>
    (invariant.requiredRole === null || candidate.role === invariant.requiredRole)
    && !invariant.forbiddenRoles.includes(candidate.role ?? ""));
  const ownerFit: ArchitectureFitState = forbiddenObservation
    ? "FAIL"
    : unknownOwnerFact ? "NOT_PROVEN"
      : matchingOwner ? "PASS" : "FAIL";
  const reasons = ownerFit === "PASS"
    ? ["observed capability and owner satisfy the invariant"]
    : forbiddenObservation
      ? ["a forbidden owner or role was observed"]
      : ownerFit === "NOT_PROVEN"
        ? ["capability was observed but the owner or required role is not proven"]
        : ["capability exists but no observed owner/role satisfies the invariant"];
  return { invariantId: invariant.invariantId, capabilityFit, ownerFit, reasons };
}

/**
 * Evaluate owner fit without inferring from capability presence. Missing
 * observations remain NOT_PROVEN; a known wrong owner is ARCHITECTURE_DRIFT.
 */
export function evaluateArchitectureConformance(input: {
  readonly invariants: readonly ArchitectureInvariant[];
  readonly observations?: readonly PrimitiveOwnerObservation[];
  readonly legacyImplementation?: LegacyImplementationState;
}): ArchitectureConformanceResult {
  const invariants = input.invariants.map(normalizeInvariant);
  const observations = input.observations ?? [];
  const primitiveOwnerFit = invariants.map(invariant => evaluateInvariant(invariant, observations));
  const architectureConformance = primitiveOwnerFit.some(item => item.ownerFit === "FAIL")
    ? "ARCHITECTURE_DRIFT" as const
    : primitiveOwnerFit.some(item => item.capabilityFit === "NOT_PROVEN" || item.ownerFit === "NOT_PROVEN")
      ? "NOT_PROVEN" as const
      : "CONFORMANT" as const;
  return {
    architectureConformance,
    legacyImplementation: input.legacyImplementation ?? "NOT_PROVEN",
    primitiveOwnerFit,
  };
}
