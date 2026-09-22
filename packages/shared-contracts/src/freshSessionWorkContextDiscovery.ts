import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { ENGINEERING_INTENT_STATES, type EngineeringIntentState } from "./engineeringIntent.js";

/** Read-only discovery for a newly authenticated Desktop session. */
export const FRESH_SESSION_DISCOVERY_KIND = "planloop.fresh-session-work-context-discovery" as const;
export const FRESH_SESSION_DISCOVERY_VERSION = 1 as const;

export const FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES = ["NONE", "NEW_ONLY", "OLD_ONLY", "SAME_USER_DUAL_MATCH", "AMBIGUOUS"] as const;
export type FreshSessionDiscoveryIdentityStatus = typeof FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES[number];
export const FRESH_SESSION_DISCOVERY_COMPLETENESS = ["COMPLETE", "PARTIAL", "NOT_PROVEN"] as const;
export type FreshSessionDiscoveryCompleteness = typeof FRESH_SESSION_DISCOVERY_COMPLETENESS[number];
export type FreshSessionDiscoveryWorkspaceResolution = "FIRST_USE_ZERO_WORKSPACE" | "AUTO_BOUND_SINGLE_WORKSPACE" | "EXPLICIT_WORKSPACE_SELECTED" | "AMBIGUOUS_WORKSPACES" | "WORKSPACE_SELECTION_UNRESOLVED";
export type FreshSessionDiscoveryRepositoryResolution = "FIRST_USE_ZERO_REPOSITORY" | "AUTO_BOUND_SINGLE_REPOSITORY" | "EXPLICIT_REPOSITORY_SELECTED" | "AMBIGUOUS_REPOSITORIES" | "REPOSITORY_SELECTION_UNRESOLVED";
export type FreshSessionDiscoveryIntentResolution = "FIRST_USE_ZERO_INTENT" | "AUTO_BOUND_SINGLE_INTENT" | "AMBIGUOUS_INTENTS" | "SESSION_PROJECT_REF_UNRESOLVED" | "REPOSITORY_SELECTION_UNRESOLVED";
export type FreshSessionDiscoveryConflict = "IDENTITY_AMBIGUOUS" | "SAME_USER_DUAL_MATCH" | "WORKSPACE_AMBIGUOUS" | "WORKSPACE_SELECTION_REQUIRED" | "INTENT_AMBIGUOUS" | "PROJECT_REF_UNRESOLVED" | "REPOSITORY_AMBIGUOUS" | "REPOSITORY_SELECTION_REQUIRED" | "SCOPE_INCOMPLETE";

export interface FreshSessionDiscoveryWorkspaceCandidate {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly membershipId: string | null;
  readonly role: string;
  readonly status: "ACTIVE";
  readonly displayName?: string;
}
export interface FreshSessionDiscoveryIntentCandidate {
  readonly intentId: string;
  readonly revision: number;
  readonly state: EngineeringIntentState;
  readonly goalLinked: boolean;
  readonly goalId: string | null;
  readonly updatedAt: string;
}
export interface FreshSessionDiscoveryRepositoryCandidate {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly canonicalAlias: string;
  readonly displayName: string;
  readonly status: "ACTIVE";
}
export interface FreshSessionWorkContextDiscoveryReadback {
  readonly kind: typeof FRESH_SESSION_DISCOVERY_KIND;
  readonly version: typeof FRESH_SESSION_DISCOVERY_VERSION;
  readonly authority: "CLOUD_AUTHORITATIVE";
  readonly source: "CLOUD_CONTROL_PLANE";
  readonly observedAt: string;
  readonly identityResolution: FreshSessionDiscoveryIdentityStatus;
  readonly workspaceResolution: FreshSessionDiscoveryWorkspaceResolution;
  readonly workspaceCandidates: readonly FreshSessionDiscoveryWorkspaceCandidate[];
  readonly selectedWorkspaceId: string | null;
  readonly workspaceScopeCompleteness: FreshSessionDiscoveryCompleteness;
  readonly repositoryResolution: FreshSessionDiscoveryRepositoryResolution;
  readonly repositoryCandidates: readonly FreshSessionDiscoveryRepositoryCandidate[];
  readonly selectedRepositoryId: string | null;
  readonly repositoryScopeCompleteness: FreshSessionDiscoveryCompleteness;
  readonly repositoryId: string | null;
  readonly intentResolution: FreshSessionDiscoveryIntentResolution;
  readonly candidates: readonly FreshSessionDiscoveryIntentCandidate[];
  readonly selectedIntentId: string | null;
  readonly intentScopeCompleteness: FreshSessionDiscoveryCompleteness;
  readonly conflicts: readonly FreshSessionDiscoveryConflict[];
  readonly executionAuthorized: false;
  readonly contentDigest: string;
}

type ReadbackInput = Omit<FreshSessionWorkContextDiscoveryReadback, "contentDigest">;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;

function assert(value: unknown, message: string): void { if (!value) throw new Error(message); }
function digestFor(value: ReadbackInput): string { return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex"); }
function validateInput(input: ReadbackInput & { contentDigest: string }): void {
  assert(input.kind === FRESH_SESSION_DISCOVERY_KIND && input.version === 1, "invalid fresh-session discovery kind");
  assert(input.authority === "CLOUD_AUTHORITATIVE" && input.source === "CLOUD_CONTROL_PLANE", "invalid fresh-session discovery authority");
  assert(typeof input.observedAt === "string" && Number.isFinite(Date.parse(input.observedAt)), "invalid observedAt");
  assert(FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES.includes(input.identityResolution), "invalid identityResolution");
  assert(input.workspaceCandidates.length <= 32 && input.repositoryCandidates.length <= 32 && input.candidates.length <= 32, "fresh-session discovery scope exceeds limit");
  assert(input.workspaceCandidates.every(candidate => UUID.test(candidate.organizationId) && UUID.test(candidate.workspaceId) && (candidate.membershipId === null || UUID.test(candidate.membershipId)) && candidate.status === "ACTIVE" && /^[^\u0000-\u001f\u007f]{1,64}$/u.test(candidate.role)), "invalid workspace candidate");
  assert(input.repositoryCandidates.every(candidate => UUID.test(candidate.organizationId) && UUID.test(candidate.workspaceId) && UUID.test(candidate.repositoryId) && candidate.status === "ACTIVE" && /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(candidate.canonicalAlias)), "invalid repository candidate");
  assert(input.candidates.every(candidate => ID.test(candidate.intentId) && Number.isSafeInteger(candidate.revision) && candidate.revision >= 1 && ENGINEERING_INTENT_STATES.includes(candidate.state) && candidate.goalLinked === (candidate.goalId !== null) && Number.isFinite(Date.parse(candidate.updatedAt))), "invalid Intent candidate");
  assert(input.executionAuthorized === false, "fresh-session discovery cannot authorize execution");
  assert(DIGEST.test(input.contentDigest), "invalid fresh-session discovery digest");
}

export function createFreshSessionWorkContextDiscoveryReadback(input: ReadbackInput): FreshSessionWorkContextDiscoveryReadback {
  const withoutDigest = { ...input } as ReadbackInput;
  validateInput({ ...withoutDigest, contentDigest: "0".repeat(64) });
  return { ...input, contentDigest: digestFor(withoutDigest) };
}

export function parseFreshSessionWorkContextDiscoveryReadback(input: unknown, verifyDigest = true): FreshSessionWorkContextDiscoveryReadback {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("fresh-session discovery must be an object");
  const value = input as FreshSessionWorkContextDiscoveryReadback;
  validateInput(value);
  if (verifyDigest) {
    const { contentDigest: _digest, ...withoutDigest } = value;
    if (digestFor(withoutDigest) !== value.contentDigest) throw new Error("fresh-session discovery contentDigest mismatch");
  }
  return value;
}
