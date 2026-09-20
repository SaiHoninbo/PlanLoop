import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

/**
 * Versioned, provider-neutral identity for the governance that is allowed to
 * drive one PlanLoop execution Goal.  This is intentionally a small contract
 * over existing Goal/authority/runtime readbacks; it is not a second
 * authority store or an execution engine.
 */
export const PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION = 1 as const;
export const PLANLOOP_GOVERNANCE_BINDING_KIND = "planloop.governance-binding" as const;

export const PLANLOOP_GOVERNANCE_FRESHNESS = ["FRESH", "STALE", "NOT_PROVEN", "AMBIGUOUS"] as const;
export type PlanLoopGovernanceFreshness = typeof PLANLOOP_GOVERNANCE_FRESHNESS[number];

/** Only current, authoritative inputs may establish governance. */
export const PLANLOOP_GOVERNANCE_SOURCE_AUTHORITIES = [
  "PLANLOOP_CONTROL_PLANE",
  "CLOUD_CONTROL_PLANE",
  "CURRENT_HUMAN",
  "HUMAN",
  "ENGINEERING_REALITY_GOVERNANCE",
] as const;
export type PlanLoopGovernanceSourceAuthority = typeof PLANLOOP_GOVERNANCE_SOURCE_AUTHORITIES[number];

/**
 * The precedence inputs that make up the semantic identity.  Values are
 * deliberately descriptive: this contract binds already-authoritative
 * facts and never upgrades a projection into authority.
 */
export interface PlanLoopGovernanceSemanticIdentity {
  readonly goalId: string;
  readonly goalVersionId?: string | null;
  readonly repositoryId?: string | null;
  readonly repositoryBindingId?: string | null;
  readonly worktreeIdentity?: string | null;
  readonly writerCustody?: string | null;
  readonly capabilityScope?: readonly string[];
  readonly runtimeIdentity?: string | null;
  readonly evidenceFreshness?: string | null;
  readonly verifierState?: string | null;
  readonly lifecyclePhase?: string | null;
  readonly checkpoint?: string | null;
  readonly nextExecutableLane?: string | null;
  readonly materialGate?: boolean | string | null;
  readonly humanIntent?: "GO" | "STOP" | "CANCEL" | "NONE" | null;
  /** Additive fields from EngineeringRealityGovernance are preserved here. */
  readonly [key: string]: unknown;
}

export interface PlanLoopGovernanceBinding {
  readonly kind: typeof PLANLOOP_GOVERNANCE_BINDING_KIND;
  readonly contractVersion: typeof PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION;
  /** Same-Goal identity is required so a stale directive cannot switch Goals. */
  readonly goalId: string;
  readonly goalVersionId: string | null;
  /** SHA-256 over canonical semantic governance identity, never a chat digest. */
  readonly contentDigest: string;
  readonly authorityRevision: number;
  readonly observedAt: string;
  readonly freshness: PlanLoopGovernanceFreshness;
  readonly sourceAuthority: PlanLoopGovernanceSourceAuthority;
  readonly semanticIdentity: PlanLoopGovernanceSemanticIdentity;
}

export type PlanLoopGovernanceBindingInput = Omit<PlanLoopGovernanceBinding, "kind" | "contractVersion" | "contentDigest" | "goalVersionId"> & {
  readonly kind?: typeof PLANLOOP_GOVERNANCE_BINDING_KIND;
  readonly contractVersion?: typeof PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION;
  readonly contentDigest?: string;
  readonly goalVersionId?: string | null;
  readonly semanticIdentity?: Partial<PlanLoopGovernanceSemanticIdentity> & { readonly goalId?: string };
};

export interface EngineeringRealityGovernance extends Omit<PlanLoopGovernanceSemanticIdentity, "goalId"> {
  readonly goalId: string;
  readonly authorityRevision: number;
  readonly observedAt?: string;
  readonly freshness?: PlanLoopGovernanceFreshness;
  readonly sourceAuthority?: PlanLoopGovernanceSourceAuthority | string;
}

export type PlanLoopGovernanceComparison =
  | "CURRENT"
  | "STALE_GOVERNANCE_BINDING"
  | "SUPERSEDED_EXECUTION_SEMANTICS"
  | "GOAL_MISMATCH"
  | "UNTRUSTED_GOVERNANCE_SOURCE"
  | "INVALID_GOVERNANCE_BINDING";

const SHA256 = /^[a-f0-9]{64}$/iu;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const SOURCE_AUTHORITIES = new Set<string>(PLANLOOP_GOVERNANCE_SOURCE_AUTHORITIES);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function normalizedIdentifier(value: unknown, field: string): string {
  assert(typeof value === "string" && IDENTIFIER.test(value), `${field} must be a safe identifier`);
  return value;
}

function normalizedTimestamp(value: unknown, field: string): string {
  assert(typeof value === "string" && Number.isFinite(Date.parse(value)), `${field} must be a valid timestamp`);
  return new Date(value).toISOString();
}

function normalizedAuthorityRevision(value: unknown): number {
  assert(typeof value === "number" && Number.isSafeInteger(value) && value >= 1, "authorityRevision must be a positive integer");
  return value;
}

function normalizedFreshness(value: unknown): PlanLoopGovernanceFreshness {
  assert(typeof value === "string" && (PLANLOOP_GOVERNANCE_FRESHNESS as readonly string[]).includes(value), "freshness is invalid");
  return value as PlanLoopGovernanceFreshness;
}

function normalizedSourceAuthority(value: unknown): PlanLoopGovernanceSourceAuthority {
  assert(typeof value === "string" && SOURCE_AUTHORITIES.has(value), "sourceAuthority is not an authoritative PlanLoop source");
  return value as PlanLoopGovernanceSourceAuthority;
}

function cloneSemanticIdentity(input: PlanLoopGovernanceSemanticIdentity | undefined, fallbackGoalId: string): PlanLoopGovernanceSemanticIdentity {
  const source: Record<string, unknown> = input && typeof input === "object" && !Array.isArray(input)
    ? input as unknown as Record<string, unknown>
    : {};
  const goalId = normalizedIdentifier(source.goalId ?? fallbackGoalId, "semanticIdentity.goalId");
  const result: Record<string, unknown> = { ...source, goalId };
  for (const key of ["goalVersionId", "repositoryId", "repositoryBindingId", "worktreeIdentity", "writerCustody", "runtimeIdentity", "evidenceFreshness", "verifierState", "lifecyclePhase", "checkpoint", "nextExecutableLane"]) {
    if (result[key] !== undefined && result[key] !== null) assert(typeof result[key] === "string" && result[key].length > 0, `semanticIdentity.${key} must be a non-empty string or null`);
    else result[key] = result[key] === null ? null : undefined;
  }
  if (result.capabilityScope !== undefined && result.capabilityScope !== null) {
    assert(Array.isArray(result.capabilityScope), "semanticIdentity.capabilityScope must be an array");
    const values = (result.capabilityScope as unknown[]).map((value, index) => {
      assert(typeof value === "string" && value.trim().length > 0, `semanticIdentity.capabilityScope[${index}] must be a non-empty string`);
      return value;
    });
    assert(new Set(values).size === values.length, "semanticIdentity.capabilityScope contains duplicates");
    result.capabilityScope = [...values].sort();
  }
  if (result.materialGate !== undefined && result.materialGate !== null) {
    assert(typeof result.materialGate === "boolean" || typeof result.materialGate === "string", "semanticIdentity.materialGate is invalid");
  }
  if (result.humanIntent !== undefined && result.humanIntent !== null) {
    assert(typeof result.humanIntent === "string" && ["GO", "STOP", "CANCEL", "NONE"].includes(result.humanIntent), "semanticIdentity.humanIntent is invalid");
  }
  return result as PlanLoopGovernanceSemanticIdentity;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) result[key] = canonicalize(child);
    }
    return result;
  }
  return value;
}

function semanticPayload(binding: Pick<PlanLoopGovernanceBinding, "kind" | "contractVersion" | "goalId" | "goalVersionId" | "authorityRevision" | "sourceAuthority" | "semanticIdentity">): Record<string, unknown> {
  return canonicalize({
    kind: binding.kind,
    contractVersion: binding.contractVersion,
    goalId: binding.goalId,
    goalVersionId: binding.goalVersionId,
    authorityRevision: binding.authorityRevision,
    sourceAuthority: binding.sourceAuthority,
    semanticIdentity: binding.semanticIdentity,
  }) as Record<string, unknown>;
}

function digestSemanticPayload(payload: Record<string, unknown>): string {
  return createHash("sha256").update(Buffer.from(canonicalContractBytes("PLANLOOP_GOVERNANCE_BINDING", [["semantic_identity", JSON.stringify(payload)]]))).digest("hex");
}

export function planLoopGovernanceBindingDigest(binding: Pick<PlanLoopGovernanceBinding, "kind" | "contractVersion" | "goalId" | "goalVersionId" | "authorityRevision" | "sourceAuthority" | "semanticIdentity">): string {
  return digestSemanticPayload(semanticPayload(binding));
}

export function isTrustedPlanLoopGovernanceSource(value: unknown): value is PlanLoopGovernanceSourceAuthority {
  return typeof value === "string" && SOURCE_AUTHORITIES.has(value);
}

export function createPlanLoopGovernanceBinding(input: PlanLoopGovernanceBindingInput): PlanLoopGovernanceBinding {
  if (input.kind !== undefined && input.kind !== PLANLOOP_GOVERNANCE_BINDING_KIND) throw new Error("PlanLoopGovernanceBinding kind is unsupported");
  if (input.contractVersion !== undefined && input.contractVersion !== PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION) throw new Error("PlanLoopGovernanceBinding contractVersion is unsupported");
  const goalId = normalizedIdentifier(input.goalId, "goalId");
  const semanticIdentity = cloneSemanticIdentity(input.semanticIdentity, goalId);
  assert(semanticIdentity.goalId === goalId, "semanticIdentity.goalId must match goalId");
  if (Object.prototype.hasOwnProperty.call(semanticIdentity, "authorityRevision")) {
    assert(semanticIdentity.authorityRevision === input.authorityRevision, "semanticIdentity.authorityRevision must match authorityRevision");
  }
  const goalVersionId = input.goalVersionId === undefined || input.goalVersionId === null
    ? (typeof semanticIdentity.goalVersionId === "string" ? semanticIdentity.goalVersionId : null)
    : normalizedIdentifier(input.goalVersionId, "goalVersionId");
  const binding = {
    kind: PLANLOOP_GOVERNANCE_BINDING_KIND,
    contractVersion: PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION,
    goalId,
    goalVersionId,
    authorityRevision: normalizedAuthorityRevision(input.authorityRevision),
    observedAt: normalizedTimestamp(input.observedAt, "observedAt"),
    freshness: normalizedFreshness(input.freshness),
    sourceAuthority: normalizedSourceAuthority(input.sourceAuthority),
    semanticIdentity: { ...semanticIdentity, ...(goalVersionId === null ? {} : { goalVersionId }) },
  } as const;
  const contentDigest = planLoopGovernanceBindingDigest(binding);
  if (input.contentDigest !== undefined) {
    assert(SHA256.test(input.contentDigest) && input.contentDigest.toLowerCase() === contentDigest, "contentDigest does not match semantic governance identity");
  }
  return Object.freeze({ ...binding, contentDigest });
}

const BINDING_KEYS = new Set(["kind", "contractVersion", "goalId", "goalVersionId", "contentDigest", "authorityRevision", "observedAt", "freshness", "sourceAuthority", "semanticIdentity"]);

export function parsePlanLoopGovernanceBinding(value: unknown): PlanLoopGovernanceBinding {
  assert(value && typeof value === "object" && !Array.isArray(value), "PlanLoopGovernanceBinding must be an object");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) assert(BINDING_KEYS.has(key), `PlanLoopGovernanceBinding contains unknown field ${key}`);
  for (const key of ["kind", "contractVersion", "goalId", "goalVersionId", "contentDigest", "authorityRevision", "observedAt", "freshness", "sourceAuthority", "semanticIdentity"]) assert(Object.prototype.hasOwnProperty.call(raw, key), `PlanLoopGovernanceBinding is missing ${key}`);
  assert(raw.kind === PLANLOOP_GOVERNANCE_BINDING_KIND, "PlanLoopGovernanceBinding kind is unsupported");
  assert(raw.contractVersion === PLANLOOP_GOVERNANCE_BINDING_CONTRACT_VERSION, "PlanLoopGovernanceBinding contractVersion is unsupported");
  assert(typeof raw.contentDigest === "string" && SHA256.test(raw.contentDigest), "PlanLoopGovernanceBinding contentDigest is invalid");
  const binding = createPlanLoopGovernanceBinding({
    goalId: normalizedIdentifier(raw.goalId, "goalId"),
    goalVersionId: raw.goalVersionId === null ? null : normalizedIdentifier(raw.goalVersionId, "goalVersionId"),
    authorityRevision: raw.authorityRevision as number,
    observedAt: raw.observedAt as string,
    freshness: raw.freshness as PlanLoopGovernanceFreshness,
    sourceAuthority: raw.sourceAuthority as PlanLoopGovernanceSourceAuthority,
    semanticIdentity: raw.semanticIdentity as PlanLoopGovernanceSemanticIdentity,
    contentDigest: raw.contentDigest,
  });
  return binding;
}

export function tryParsePlanLoopGovernanceBinding(value: unknown): PlanLoopGovernanceBinding | null {
  try {
    return parsePlanLoopGovernanceBinding(value);
  } catch {
    return null;
  }
}

export function comparePlanLoopGovernanceBindings(
  directive: PlanLoopGovernanceBinding | null,
  current: PlanLoopGovernanceBinding | null,
): PlanLoopGovernanceComparison {
  if (!directive || !current) return "INVALID_GOVERNANCE_BINDING";
  if (!isTrustedPlanLoopGovernanceSource(directive.sourceAuthority) || !isTrustedPlanLoopGovernanceSource(current.sourceAuthority)) return "UNTRUSTED_GOVERNANCE_SOURCE";
  if (directive.goalId !== current.goalId) return "GOAL_MISMATCH";
  if (current.freshness !== "FRESH") return "STALE_GOVERNANCE_BINDING";
  if (directive.contentDigest === current.contentDigest && directive.authorityRevision === current.authorityRevision) return "CURRENT";
  const oldSemantic = directive.semanticIdentity;
  const newSemantic = current.semanticIdentity;
  const changedExecutionSemantics = oldSemantic.nextExecutableLane !== newSemantic.nextExecutableLane
    || oldSemantic.materialGate !== newSemantic.materialGate
    || oldSemantic.humanIntent !== newSemantic.humanIntent;
  return changedExecutionSemantics ? "SUPERSEDED_EXECUTION_SEMANTICS" : "STALE_GOVERNANCE_BINDING";
}

export function engineeringRealityGovernanceToBinding(input: EngineeringRealityGovernance): PlanLoopGovernanceBinding {
  const value = input as unknown as Record<string, unknown>;
  return createPlanLoopGovernanceBinding({
    goalId: input.goalId,
    goalVersionId: typeof value.goalVersionId === "string" ? value.goalVersionId : null,
    authorityRevision: input.authorityRevision,
    observedAt: typeof value.observedAt === "string" ? value.observedAt : new Date().toISOString(),
    freshness: (value.freshness ?? "FRESH") as PlanLoopGovernanceFreshness,
    sourceAuthority: (value.sourceAuthority ?? "ENGINEERING_REALITY_GOVERNANCE") as PlanLoopGovernanceSourceAuthority,
    semanticIdentity: input,
  });
}
