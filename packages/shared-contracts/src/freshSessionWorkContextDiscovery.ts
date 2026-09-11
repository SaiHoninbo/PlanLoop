import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { ENGINEERING_INTENT_STATES, type EngineeringIntentState } from "./engineeringIntent.js";

/**
 * Read-only discovery for a newly authenticated session.  This contract is
 * deliberately separate from the existing capability-scoped work-context
 * readback: a fresh session has no ControlSession yet and must not inherit
 * one implicitly.
 */
export const FRESH_SESSION_DISCOVERY_KIND = "planloop.fresh-session-work-context-discovery" as const;
export const FRESH_SESSION_DISCOVERY_VERSION = 1 as const;

export const FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES = [
  "NONE",
  "NEW_ONLY",
  "OLD_ONLY",
  "SAME_USER_DUAL_MATCH",
  "AMBIGUOUS",
] as const;
export type FreshSessionDiscoveryIdentityStatus = typeof FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES[number];

export const FRESH_SESSION_DISCOVERY_WORKSPACE_RESOLUTIONS = [
  "FIRST_USE_ZERO_WORKSPACE",
  "AUTO_BOUND_SINGLE_WORKSPACE",
  "EXPLICIT_WORKSPACE_SELECTED",
  "AMBIGUOUS_WORKSPACES",
  "WORKSPACE_SELECTION_UNRESOLVED",
] as const;
export type FreshSessionDiscoveryWorkspaceResolution = typeof FRESH_SESSION_DISCOVERY_WORKSPACE_RESOLUTIONS[number];

export const FRESH_SESSION_DISCOVERY_INTENT_RESOLUTIONS = [
  "FIRST_USE_ZERO_INTENT",
  "AUTO_BOUND_SINGLE_INTENT",
  "AMBIGUOUS_INTENTS",
  "SESSION_PROJECT_REF_UNRESOLVED",
  "REPOSITORY_SELECTION_UNRESOLVED",
] as const;
export type FreshSessionDiscoveryIntentResolution = typeof FRESH_SESSION_DISCOVERY_INTENT_RESOLUTIONS[number];

export const FRESH_SESSION_DISCOVERY_REPOSITORY_RESOLUTIONS = [
  "FIRST_USE_ZERO_REPOSITORY",
  "AUTO_BOUND_SINGLE_REPOSITORY",
  "EXPLICIT_REPOSITORY_SELECTED",
  "AMBIGUOUS_REPOSITORIES",
  "REPOSITORY_SELECTION_UNRESOLVED",
] as const;
export type FreshSessionDiscoveryRepositoryResolution = typeof FRESH_SESSION_DISCOVERY_REPOSITORY_RESOLUTIONS[number];

export const FRESH_SESSION_DISCOVERY_COMPLETENESS = ["COMPLETE", "PARTIAL", "NOT_PROVEN"] as const;
export type FreshSessionDiscoveryCompleteness = typeof FRESH_SESSION_DISCOVERY_COMPLETENESS[number];

export const FRESH_SESSION_DISCOVERY_CONFLICTS = [
  "IDENTITY_AMBIGUOUS",
  "SAME_USER_DUAL_MATCH",
  "WORKSPACE_AMBIGUOUS",
  "WORKSPACE_SELECTION_REQUIRED",
  "INTENT_AMBIGUOUS",
  "PROJECT_REF_UNRESOLVED",
  "REPOSITORY_AMBIGUOUS",
  "REPOSITORY_SELECTION_REQUIRED",
  "SCOPE_INCOMPLETE",
] as const;
export type FreshSessionDiscoveryConflict = typeof FRESH_SESSION_DISCOVERY_CONFLICTS[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;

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

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(root: Record<string, unknown>, keys: readonly string[], name: string): void {
  const expected = new Set(keys);
  for (const key of Object.keys(root)) if (!expected.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(root, key)) throw new Error(`${name}.${key} is required`);
}

function text(value: unknown, name: string, pattern = ID): string {
  if (typeof value !== "string" || !pattern.test(value) || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function nullableUuid(value: unknown, name: string): string | null {
  return value === null ? null : text(value, name, UUID);
}

function timestamp(value: unknown, name: string): string {
  if (typeof value !== "string" || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${name} is invalid`);
  return value;
}

function digestFor(value: ReadbackInput): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function createFreshSessionWorkContextDiscoveryReadback(input: ReadbackInput): FreshSessionWorkContextDiscoveryReadback {
  const parsed = parseFreshSessionWorkContextDiscoveryReadback({ ...input, contentDigest: "0".repeat(64) }, false);
  const { contentDigest: _ignored, ...withoutDigest } = parsed;
  return { ...parsed, contentDigest: digestFor(withoutDigest) };
}

export function parseFreshSessionWorkContextDiscoveryReadback(input: unknown, verifyDigest = true): FreshSessionWorkContextDiscoveryReadback {
  const root = record(input, "FreshSessionWorkContextDiscoveryReadback");
  exact(root, [
    "kind", "version", "authority", "source", "observedAt", "identityResolution",
    "workspaceResolution", "workspaceCandidates", "selectedWorkspaceId", "workspaceScopeCompleteness",
    "repositoryResolution", "repositoryCandidates", "selectedRepositoryId", "repositoryScopeCompleteness",
    "repositoryId", "intentResolution", "candidates", "selectedIntentId", "intentScopeCompleteness",
    "conflicts", "executionAuthorized", "contentDigest",
  ], "FreshSessionWorkContextDiscoveryReadback");
  if (root.kind !== FRESH_SESSION_DISCOVERY_KIND || root.version !== FRESH_SESSION_DISCOVERY_VERSION || root.authority !== "CLOUD_AUTHORITATIVE" || root.source !== "CLOUD_CONTROL_PLANE") throw new Error("invalid fresh-session discovery authority");
  const observedAt = timestamp(root.observedAt, "observedAt");
  if (!(FRESH_SESSION_DISCOVERY_IDENTITY_STATUSES as readonly string[]).includes(String(root.identityResolution))) throw new Error("identityResolution is invalid");
  if (!(FRESH_SESSION_DISCOVERY_WORKSPACE_RESOLUTIONS as readonly string[]).includes(String(root.workspaceResolution))) throw new Error("workspaceResolution is invalid");
  if (!(FRESH_SESSION_DISCOVERY_COMPLETENESS as readonly string[]).includes(String(root.workspaceScopeCompleteness))) throw new Error("workspaceScopeCompleteness is invalid");
  if (!(FRESH_SESSION_DISCOVERY_COMPLETENESS as readonly string[]).includes(String(root.intentScopeCompleteness))) throw new Error("intentScopeCompleteness is invalid");
  const repositoryId = nullableUuid(root.repositoryId, "repositoryId");
  const selectedWorkspaceId = nullableUuid(root.selectedWorkspaceId, "selectedWorkspaceId");
  if (!(FRESH_SESSION_DISCOVERY_REPOSITORY_RESOLUTIONS as readonly string[]).includes(String(root.repositoryResolution))) throw new Error("repositoryResolution is invalid");
  if (!(FRESH_SESSION_DISCOVERY_COMPLETENESS as readonly string[]).includes(String(root.repositoryScopeCompleteness))) throw new Error("repositoryScopeCompleteness is invalid");
  const selectedRepositoryId = nullableUuid(root.selectedRepositoryId, "selectedRepositoryId");
  if (!Array.isArray(root.repositoryCandidates) || root.repositoryCandidates.length > 32) throw new Error("repositoryCandidates is invalid");
  const repositoryIds = new Set<string>();
  const repositoryCandidates = root.repositoryCandidates.map((raw, index) => {
    const candidate = record(raw, `repositoryCandidates[${index}]`);
    exact(candidate, ["organizationId", "workspaceId", "repositoryId", "canonicalAlias", "displayName", "status"], `repositoryCandidates[${index}]`);
    if (candidate.status !== "ACTIVE") throw new Error(`repositoryCandidates[${index}].status is invalid`);
    const candidateRepositoryId = text(candidate.repositoryId, `repositoryCandidates[${index}].repositoryId`, UUID);
    if (repositoryIds.has(candidateRepositoryId)) throw new Error(`repositoryCandidates[${index}].repositoryId is duplicated`);
    repositoryIds.add(candidateRepositoryId);
    return {
      organizationId: text(candidate.organizationId, `repositoryCandidates[${index}].organizationId`, UUID),
      workspaceId: text(candidate.workspaceId, `repositoryCandidates[${index}].workspaceId`, UUID),
      repositoryId: candidateRepositoryId,
      canonicalAlias: text(candidate.canonicalAlias, `repositoryCandidates[${index}].canonicalAlias`, /^[a-z0-9][a-z0-9._-]{0,63}$/u),
      displayName: text(candidate.displayName, `repositoryCandidates[${index}].displayName`, /^.{1,256}$/u),
      status: "ACTIVE" as const,
    };
  });
  if (!Array.isArray(root.workspaceCandidates) || root.workspaceCandidates.length > 32) throw new Error("workspaceCandidates is invalid");
  const workspaceIds = new Set<string>();
  const workspaceCandidates = root.workspaceCandidates.map((raw, index) => {
    const candidate = record(raw, `workspaceCandidates[${index}]`);
    const keys = ["organizationId", "workspaceId", "membershipId", "role", "status", "displayName"] as const;
    for (const key of Object.keys(candidate)) if (!keys.includes(key as typeof keys[number])) throw new Error(`workspaceCandidates[${index}] contains unknown field ${key}`);
    for (const key of keys.slice(0, 5)) if (!Object.prototype.hasOwnProperty.call(candidate, key)) throw new Error(`workspaceCandidates[${index}].${key} is required`);
    if (candidate.status !== "ACTIVE") throw new Error(`workspaceCandidates[${index}].status is invalid`);
    const displayName = candidate.displayName === undefined ? undefined : text(candidate.displayName, `workspaceCandidates[${index}].displayName`, /^.{1,256}$/u);
    const workspaceId = text(candidate.workspaceId, `workspaceCandidates[${index}].workspaceId`, UUID);
    if (workspaceIds.has(workspaceId)) throw new Error(`workspaceCandidates[${index}].workspaceId is duplicated`);
    workspaceIds.add(workspaceId);
    return {
      organizationId: text(candidate.organizationId, `workspaceCandidates[${index}].organizationId`, UUID),
      workspaceId,
      membershipId: candidate.membershipId === null ? null : text(candidate.membershipId, `workspaceCandidates[${index}].membershipId`, UUID),
      role: text(candidate.role, `workspaceCandidates[${index}].role`, /^.{1,64}$/u),
      status: "ACTIVE" as const,
      ...(displayName === undefined ? {} : { displayName }),
    };
  });
  const candidates = (() => {
    if (!Array.isArray(root.candidates) || root.candidates.length > 32) throw new Error("candidates is invalid");
    const intentIds = new Set<string>();
    return root.candidates.map((raw, index) => {
      const candidate = record(raw, `candidates[${index}]`);
      exact(candidate, ["intentId", "revision", "state", "goalLinked", "goalId", "updatedAt"], `candidates[${index}]`);
      const intentId = text(candidate.intentId, `candidates[${index}].intentId`);
      if (intentIds.has(intentId)) throw new Error(`candidates[${index}].intentId is duplicated`);
      intentIds.add(intentId);
      if (typeof candidate.revision !== "number" || !Number.isInteger(candidate.revision) || candidate.revision < 1) throw new Error(`candidates[${index}].revision is invalid`);
      if (!(ENGINEERING_INTENT_STATES as readonly string[]).includes(String(candidate.state))) throw new Error(`candidates[${index}].state is invalid`);
      if (typeof candidate.goalLinked !== "boolean") throw new Error(`candidates[${index}].goalLinked is invalid`);
      const goalId = nullableUuid(candidate.goalId, `candidates[${index}].goalId`);
      if (candidate.goalLinked !== (goalId !== null)) throw new Error(`candidates[${index}].goal linkage is contradictory`);
      return { intentId, revision: candidate.revision, state: candidate.state as EngineeringIntentState, goalLinked: candidate.goalLinked, goalId, updatedAt: timestamp(candidate.updatedAt, `candidates[${index}].updatedAt`) };
    });
  })();
  const selectedIntentId = root.selectedIntentId === null ? null : text(root.selectedIntentId, "selectedIntentId");
  if (root.executionAuthorized !== false) throw new Error("fresh-session discovery cannot authorize execution");
  if (["NONE", "AMBIGUOUS", "SAME_USER_DUAL_MATCH"].includes(String(root.identityResolution)) && workspaceCandidates.length !== 0) throw new Error("ambiguous identity cannot expose workspace candidates");
  if (["NONE", "AMBIGUOUS", "SAME_USER_DUAL_MATCH"].includes(String(root.identityResolution)) && repositoryCandidates.length !== 0) throw new Error("ambiguous identity cannot expose repository candidates");
  if (["NONE", "AMBIGUOUS", "SAME_USER_DUAL_MATCH"].includes(String(root.identityResolution)) && selectedWorkspaceId !== null) throw new Error("ambiguous identity cannot select a workspace");
  if (["NONE", "AMBIGUOUS", "SAME_USER_DUAL_MATCH"].includes(String(root.identityResolution)) && root.workspaceScopeCompleteness !== "NOT_PROVEN") throw new Error("unresolved identity cannot claim complete workspace scope");
  if (root.workspaceResolution === "AUTO_BOUND_SINGLE_WORKSPACE" && (workspaceCandidates.length !== 1 || selectedWorkspaceId !== workspaceCandidates[0]?.workspaceId)) throw new Error("single-workspace resolution must select its only candidate");
  if (root.workspaceResolution === "FIRST_USE_ZERO_WORKSPACE" && workspaceCandidates.length !== 0) throw new Error("zero-workspace resolution cannot contain candidates");
  if (root.workspaceResolution === "AMBIGUOUS_WORKSPACES" && workspaceCandidates.length < 2) throw new Error("ambiguous workspace resolution requires multiple candidates");
  if (root.workspaceResolution === "EXPLICIT_WORKSPACE_SELECTED" && (selectedWorkspaceId === null || !workspaceIds.has(selectedWorkspaceId))) throw new Error("explicit workspace resolution must select a listed workspace");
  if (root.workspaceResolution === "WORKSPACE_SELECTION_UNRESOLVED" && selectedWorkspaceId !== null) throw new Error("unresolved workspace resolution cannot select a workspace");
  if ((root.workspaceResolution === "FIRST_USE_ZERO_WORKSPACE" || root.workspaceResolution === "AMBIGUOUS_WORKSPACES") && selectedWorkspaceId !== null) throw new Error("workspace selection contradicts resolution");
  if (root.workspaceResolution === "AUTO_BOUND_SINGLE_WORKSPACE" && root.workspaceScopeCompleteness !== "COMPLETE") throw new Error("single-workspace resolution requires complete workspace scope");
  if (root.repositoryResolution === "AUTO_BOUND_SINGLE_REPOSITORY" && (repositoryCandidates.length !== 1 || selectedRepositoryId !== repositoryCandidates[0]?.repositoryId)) throw new Error("single-repository resolution must select its only candidate");
  if (root.repositoryResolution === "AUTO_BOUND_SINGLE_REPOSITORY" && root.repositoryScopeCompleteness !== "COMPLETE") throw new Error("single-repository resolution requires complete repository scope");
  if (root.repositoryResolution === "FIRST_USE_ZERO_REPOSITORY" && repositoryCandidates.length !== 0) throw new Error("zero-repository resolution cannot contain candidates");
  if (root.repositoryResolution === "AMBIGUOUS_REPOSITORIES" && repositoryCandidates.length < 2) throw new Error("ambiguous repository resolution requires multiple candidates");
  if (root.repositoryResolution === "EXPLICIT_REPOSITORY_SELECTED" && (selectedRepositoryId === null || !repositoryIds.has(selectedRepositoryId))) throw new Error("explicit repository resolution must select a listed repository");
  if (root.repositoryResolution === "REPOSITORY_SELECTION_UNRESOLVED" && selectedRepositoryId !== null) throw new Error("unresolved repository resolution cannot select a repository");
  if (root.repositoryResolution !== "AUTO_BOUND_SINGLE_REPOSITORY" && root.repositoryResolution !== "EXPLICIT_REPOSITORY_SELECTED" && selectedRepositoryId !== null) throw new Error("non-single repository resolution cannot select a repository");
  if (repositoryId !== null && selectedRepositoryId === null) throw new Error("repositoryId requires a selectedRepositoryId");
  if (repositoryId !== null && selectedRepositoryId !== null && repositoryId !== selectedRepositoryId) throw new Error("repositoryId must match selectedRepositoryId");
  if (selectedWorkspaceId !== null && repositoryCandidates.some(candidate => candidate.workspaceId !== selectedWorkspaceId)) throw new Error("repository candidates must belong to the selected workspace");
  // A repository candidate always carries a workspace identity.  Exposing it
  // before the workspace is selected would leak cross-workspace metadata and
  // invite a caller to bind the wrong work context, even when the scope is
  // marked NOT_PROVEN.  Keep the candidate set empty until selection is
  // deterministic.
  if (selectedWorkspaceId === null && repositoryCandidates.length !== 0) throw new Error("repository candidates require a selected workspace");
  if (selectedWorkspaceId === null && root.repositoryScopeCompleteness === "COMPLETE") throw new Error("repository scope cannot be complete without a selected workspace");
  if (selectedWorkspaceId === null && root.intentScopeCompleteness === "COMPLETE") throw new Error("Intent scope cannot be complete without a selected workspace");
  if (root.intentResolution === "AUTO_BOUND_SINGLE_INTENT" && (candidates.length !== 1 || selectedIntentId !== candidates[0]?.intentId)) throw new Error("single-intent resolution must select its only candidate");
  if (root.intentResolution === "AUTO_BOUND_SINGLE_INTENT" && root.intentScopeCompleteness !== "COMPLETE") throw new Error("single-intent resolution requires complete Intent scope");
  if (root.intentResolution !== "AUTO_BOUND_SINGLE_INTENT" && selectedIntentId !== null) throw new Error("non-single intent resolution cannot select an Intent");
  if (root.intentResolution === "FIRST_USE_ZERO_INTENT" && candidates.length !== 0) throw new Error("zero-intent resolution cannot contain candidates");
  if (root.intentResolution === "AMBIGUOUS_INTENTS" && candidates.length < 2) throw new Error("ambiguous intent resolution requires multiple candidates");
  if (root.intentResolution === "AMBIGUOUS_INTENTS" && candidates.length > 0 && root.intentScopeCompleteness === "NOT_PROVEN") throw new Error("ambiguous intent resolution requires a proven or partial Intent scope");
  if (selectedWorkspaceId === null && candidates.length !== 0) throw new Error("Intent candidates require a selected workspace");
  if (root.intentResolution === "SESSION_PROJECT_REF_UNRESOLVED" && candidates.length !== 0) throw new Error("unresolved project reference cannot contain candidates");
  if (root.intentResolution === "REPOSITORY_SELECTION_UNRESOLVED" && candidates.length !== 0) throw new Error("unresolved repository selection cannot contain Intent candidates");
  if (!Array.isArray(root.conflicts) || root.conflicts.some(value => !(FRESH_SESSION_DISCOVERY_CONFLICTS as readonly string[]).includes(String(value)))) throw new Error("conflicts is invalid");
  const parsed: FreshSessionWorkContextDiscoveryReadback = {
    kind: FRESH_SESSION_DISCOVERY_KIND,
    version: FRESH_SESSION_DISCOVERY_VERSION,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt,
    identityResolution: root.identityResolution as FreshSessionDiscoveryIdentityStatus,
    workspaceResolution: root.workspaceResolution as FreshSessionDiscoveryWorkspaceResolution,
    workspaceCandidates,
    selectedWorkspaceId,
    workspaceScopeCompleteness: root.workspaceScopeCompleteness as FreshSessionDiscoveryCompleteness,
    repositoryResolution: root.repositoryResolution as FreshSessionDiscoveryRepositoryResolution,
    repositoryCandidates,
    selectedRepositoryId,
    repositoryScopeCompleteness: root.repositoryScopeCompleteness as FreshSessionDiscoveryCompleteness,
    repositoryId,
    intentResolution: root.intentResolution as FreshSessionDiscoveryIntentResolution,
    candidates,
    selectedIntentId,
    intentScopeCompleteness: root.intentScopeCompleteness as FreshSessionDiscoveryCompleteness,
    conflicts: [...new Set(root.conflicts as FreshSessionDiscoveryConflict[])],
    executionAuthorized: false,
    contentDigest: typeof root.contentDigest === "string" ? root.contentDigest.toLowerCase() : "",
  };
  if (!DIGEST.test(parsed.contentDigest)) throw new Error("contentDigest is invalid");
  const { contentDigest: _ignored, ...withoutDigest } = parsed;
  if (verifyDigest && digestFor(withoutDigest) !== parsed.contentDigest) throw new Error("fresh-session discovery contentDigest mismatch");
  return parsed;
}
