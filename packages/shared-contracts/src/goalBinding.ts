import { parseGoalContractV2Payload, canonicalGoalContractV2Bytes, GOAL_CONTRACT_SCHEMA_VERSION_V2, type GoalContractPayloadV2, type GoalContractV2, type GoalAcceptanceClaim, type AcceptanceClaim, type GoalProofObligation, type ProofObligation, type GoalClaimCriticality, type GoalClaimApplicability, type GoalClaimScope, type GoalProofRequirement } from "./goalContractV2.js";
import { GOAL_CANONICAL_STATES, type GoalCanonicalState } from "./goalOperability.js";

export { parseGoalContractV2Payload, parseGoalContractV2, canonicalGoalContractV2Bytes, GOAL_CONTRACT_SCHEMA_VERSION_V1, GOAL_CONTRACT_SCHEMA_VERSION_V2 } from "./goalContractV2.js";
export type { GoalContractPayloadV2, GoalContractV2, GoalAcceptanceClaim, AcceptanceClaim, GoalProofObligation, ProofObligation, GoalClaimCriticality, GoalClaimApplicability, GoalClaimScope, GoalProofRequirement } from "./goalContractV2.js";

export const GOAL_VERSION_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED", "ARCHIVED"] as const;
export type GoalVersionStatus = typeof GOAL_VERSION_STATUSES[number];

export interface GoalVerificationContract {
  verifierId: string;
  verifierVersion: string;
  verifierPolicyVersion: string;
  typedParameters: Record<string, unknown>;
  expectedResult: Record<string, unknown>;
  freeFormCommand: false;
}

export interface GoalAcceptanceCriterion {
  criterionId: string;
  description: string;
  required: boolean;
  verification: GoalVerificationContract;
}

export interface GoalContractPayload {
  objective: string;
  acceptanceCriteria: GoalAcceptanceCriterion[];
  constraints: string[];
  nonGoals: string[];
  stopConditions: string[];
  verificationPolicy: Record<string, unknown>;
}

/** Additive union accepted by versioned GoalVersion boundaries. */
export type VersionedGoalContractPayload = GoalContractPayload | GoalContractPayloadV2;

export function isGoalContractV2Payload(value: VersionedGoalContractPayload): value is GoalContractPayloadV2 {
  return Object.prototype.hasOwnProperty.call(value, "acceptanceClaims");
}

/**
 * Explicit schema dispatch. The legacy parser remains exact and is never
 * widened to accept V2 fields.
 */
export function parseGoalContractPayloadByVersion(input: unknown, contractSchemaVersion: number): VersionedGoalContractPayload {
  if (contractSchemaVersion === 1) return parseGoalContractPayload(input);
  if (contractSchemaVersion === GOAL_CONTRACT_SCHEMA_VERSION_V2) return parseGoalContractV2Payload(input);
  throw new Error(`unsupported Goal contract schema version ${String(contractSchemaVersion)}`);
}

export const parseGoalContractByVersion = parseGoalContractPayloadByVersion;

/**
 * A typed, bounded anchor for same-Goal continuation.  The anchor is carried
 * inside GoalVersion.contractPayload.verificationPolicy so it remains part of
 * the existing immutable GoalVersion contract and therefore of contractDigest.
 *
 * Every identity component is explicit.  Consumers must not derive a
 * predecessor from version ordering, timestamps, or any other current fact.
 */
export const GOAL_PREDECESSOR_ANCHOR_KIND = "SAME_GOAL_PREDECESSOR_ANCHOR" as const;
export const GOAL_PREDECESSOR_ANCHOR_VERSION = 1 as const;

export interface GoalVersionPredecessorAnchor {
  kind: typeof GOAL_PREDECESSOR_ANCHOR_KIND;
  version: typeof GOAL_PREDECESSOR_ANCHOR_VERSION;
  predecessorGoalVersionId: string;
  predecessorGoalRepoBindingId: string;
  custodyId: string;
  revision: number;
  identityDigest: string;
}

export interface GoalVersionBindingRequest {
  workspaceId: string;
  sessionId: string;
  goalId: string;
  goalVersionId: string;
  expectedAuthorityRevision: number;
  repositoryId: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
}

export interface GoalRepoBindingReadback {
  bindingId: string;
  workspaceId: string;
  sessionId: string;
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  legacyActiveGoalRef: string;
  repositoryId: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  authorityRevision: number;
  boundAt: string;
  boundByUserId: string;
}

/**
 * Frozen V1 authoritative readback.  This shape intentionally has no Goal
 * lifecycle status; old Desktop/Companion consumers must continue to receive
 * exactly this object when they negotiate V1.
 */
export interface AuthoritativeGoalRepoBindingReadbackV1 {
  authority: "CLOUD_AUTHORITATIVE";
  source: "cloud_control_plane";
  goal: {
    goalId: string;
    workspaceId: string;
    organizationId: string;
    codexGoalId: string;
    planloopDisposition: "BLOCKED_MATERIAL" | null;
    providerState: "ACTIVE" | "BLOCKED" | "COMPLETE" | null;
  };
  goalVersion: {
    goalVersionId: string;
    goalVersion: number;
    contractDigest: string;
    contractSchemaVersion: number;
  };
  binding: Omit<GoalRepoBindingReadback, "boundByUserId">;
}

/** V2 is explicitly negotiated and adds the canonical lifecycle observation. */
export interface AuthoritativeGoalRepoBindingReadbackV2 extends Omit<AuthoritativeGoalRepoBindingReadbackV1, "goal"> {
  goal: AuthoritativeGoalRepoBindingReadbackV1["goal"] & {
    /** Fresh Cloud lifecycle status. Only ACTIVE may receive mutation admission. */
    status: GoalCanonicalState | "BLOCKED" | "COMPLETE";
  };
}

/** Current consumer-facing readback. V1 remains available only by negotiation. */
export type AuthoritativeGoalRepoBindingReadback = AuthoritativeGoalRepoBindingReadbackV2;

/** Read-only projection of a Goal's physical worktree binding. */
export const GOAL_WORKTREE_BINDING_STATUSES = ["PROVEN", "PARTIAL", "NOT_PROVEN", "STALE", "MISMATCH"] as const;
export type GoalWorktreeBindingStatus = typeof GOAL_WORKTREE_BINDING_STATUSES[number];
export const GOAL_WORKTREE_BINDING_FRESHNESS = ["FRESH", "STALE", "NOT_PROVEN"] as const;
export type GoalWorktreeBindingFreshness = typeof GOAL_WORKTREE_BINDING_FRESHNESS[number];
export const GOAL_WORKTREE_BINDING_PROVENANCE = [
  "CLOUD_CONTROL_PLANE",
  "LOCAL_READONLY_GIT_OBSERVATION",
  "DESKTOP_ATTESTED_OBSERVATION",
  "COMPOSED",
] as const;
export type GoalWorktreeBindingProvenance = typeof GOAL_WORKTREE_BINDING_PROVENANCE[number];

export interface WorktreeIdentityProjection {
  status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  pathDigest: string | null;
  device: string | null;
  inode: string | null;
  locationRevision?: number | null;
}

export interface GoalWorktreeBindingProjection {
  status: GoalWorktreeBindingStatus;
  freshness: GoalWorktreeBindingFreshness;
  provenance: GoalWorktreeBindingProvenance;
  goalId: string | null;
  repositoryId: string | null;
  bindingId: string | null;
  worktreeIdentity: WorktreeIdentityProjection;
  reason: string;
}

export interface GoalWorktreeBindingProjectionInput {
  goalId?: string | null;
  repositoryId?: string | null;
  bindingId?: string | null;
  boundGoalId?: string | null;
  boundRepositoryId?: string | null;
  boundWorktreeIdentity?: WorktreeIdentityProjection | null;
  observedWorktreeIdentity?: WorktreeIdentityProjection | null;
  freshness?: GoalWorktreeBindingFreshness;
  provenance?: GoalWorktreeBindingProvenance;
}

function worktreeIdentityEqual(left: WorktreeIdentityProjection, right: WorktreeIdentityProjection): boolean {
  const validDigest = (value: string | null): value is string => /^[a-f0-9]{64}$/iu.test(value ?? "");
  const revisionsMatch = left.locationRevision === undefined || left.locationRevision === null
    ? right.locationRevision === undefined || right.locationRevision === null
    : right.locationRevision === left.locationRevision;
  return left.status === "PROVEN"
    && right.status === "PROVEN"
    && validDigest(left.pathDigest)
    && validDigest(right.pathDigest)
    && left.pathDigest.toLowerCase() === right.pathDigest.toLowerCase()
    && (left.device === null || right.device === null || left.device === right.device)
    && (left.inode === null || right.inode === null || left.inode === right.inode)
    && revisionsMatch;
}

function worktreeIdentityComplete(value: WorktreeIdentityProjection | null | undefined, requireFilesystemTuple = true): value is WorktreeIdentityProjection {
  return value?.status === "PROVEN"
    && /^[a-f0-9]{64}$/iu.test(value.pathDigest ?? "")
    && (!requireFilesystemTuple || (value.device !== null && value.device.length > 0 && value.inode !== null && value.inode.length > 0))
    && (value.locationRevision === undefined || value.locationRevision === null || (Number.isSafeInteger(value.locationRevision) && value.locationRevision >= 1));
}

/** Resolve Goal → repository → worktree without inferring identity from path or branch text. */
export function projectGoalWorktreeBinding(input: GoalWorktreeBindingProjectionInput): GoalWorktreeBindingProjection {
  const goalId = input.goalId ?? null;
  const repositoryId = input.repositoryId ?? null;
  const bindingId = input.bindingId ?? null;
  const freshness = input.freshness ?? "NOT_PROVEN";
  const provenance = input.provenance ?? "COMPOSED";
  const observed = input.observedWorktreeIdentity ?? { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null };
  const base = { goalId, repositoryId, bindingId, freshness, provenance, worktreeIdentity: observed };
  if (!goalId || !repositoryId) return { ...base, status: "NOT_PROVEN", reason: "Goal or repository identity is unavailable." };
  if (!bindingId || !input.boundGoalId || !input.boundRepositoryId) return { ...base, status: "NOT_PROVEN", reason: "Authoritative Goal/repository binding is unavailable." };
  if (input.boundGoalId !== goalId) return { ...base, status: "MISMATCH", reason: "Goal/repository binding points at a different Goal." };
  if (input.boundRepositoryId !== repositoryId) return { ...base, status: "MISMATCH", reason: "Goal/repository binding points at a different repository." };
  if (freshness === "STALE") return { ...base, status: "STALE", reason: "The binding or worktree observation is stale." };
  if (freshness !== "FRESH") return { ...base, status: "NOT_PROVEN", reason: "Fresh binding observation is not proven." };
  if (!worktreeIdentityComplete(input.boundWorktreeIdentity, false)) return { ...base, status: "PARTIAL", reason: "The authoritative binding has no complete proven worktree identity." };
  if (observed.status === "PARTIAL") return { ...base, status: "PARTIAL", reason: "The current worktree identity is only partially observed." };
  if (observed.status !== "PROVEN") return { ...base, status: "NOT_PROVEN", reason: "The current worktree identity is not proven." };
  if (!worktreeIdentityComplete(observed)) return { ...base, status: "NOT_PROVEN", reason: "The current worktree identity is incomplete." };
  if (input.boundWorktreeIdentity.locationRevision !== undefined && input.boundWorktreeIdentity.locationRevision !== null && (observed.locationRevision === undefined || observed.locationRevision === null)) {
    return { ...base, status: "NOT_PROVEN", reason: "The current worktree observation lacks the bound location revision." };
  }
  if (!worktreeIdentityEqual(input.boundWorktreeIdentity, observed)) return { ...base, status: "MISMATCH", reason: "Observed worktree identity does not match the Goal-bound worktree." };
  return { ...base, status: "PROVEN", reason: "Goal, repository, and worktree identities match under a fresh observation." };
}

const object = (value: unknown, name: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
};
const exact = (value: Record<string, unknown>, allowed: readonly string[], name: string): void => {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
};
const stringField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value;
};
const uuidField = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result)) throw new Error(`${name} must be a UUID`);
  return result.toLowerCase();
};
const sha256Field = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/^[a-f0-9]{64}$/i.test(result)) throw new Error(`${name} must be a SHA-256 digest`);
  return result.toLowerCase();
};
const timestampField = (value: unknown, name: string): string => {
  const result = stringField(value, name);
  if (!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(result) || !Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an offset timestamp`);
  return new Date(result).toISOString();
};

/** Parse the explicit same-Goal predecessor anchor carried by verificationPolicy. */
export function parseGoalVersionPredecessorAnchor(input: unknown): GoalVersionPredecessorAnchor {
  const root = object(input, "verificationPolicy.predecessorAnchor");
  exact(root, ["kind", "version", "predecessorGoalVersionId", "predecessorGoalRepoBindingId", "custodyId", "revision", "identityDigest"], "verificationPolicy.predecessorAnchor");
  if (root.kind !== GOAL_PREDECESSOR_ANCHOR_KIND) throw new Error("unsupported predecessor anchor kind");
  if (root.version !== GOAL_PREDECESSOR_ANCHOR_VERSION) throw new Error("unsupported predecessor anchor version");
  if (!Number.isSafeInteger(root.revision) || (root.revision as number) < 1) throw new Error("predecessor anchor revision must be a positive safe integer");
  return {
    kind: GOAL_PREDECESSOR_ANCHOR_KIND,
    version: GOAL_PREDECESSOR_ANCHOR_VERSION,
    predecessorGoalVersionId: uuidField(root.predecessorGoalVersionId, "predecessorGoalVersionId"),
    predecessorGoalRepoBindingId: uuidField(root.predecessorGoalRepoBindingId, "predecessorGoalRepoBindingId"),
    custodyId: uuidField(root.custodyId, "custodyId"),
    revision: root.revision as number,
    identityDigest: sha256Field(root.identityDigest, "identityDigest"),
  };
}

/** Return the explicit predecessor anchor, if one was supplied in a policy. */
export function predecessorAnchorFromVerificationPolicy(policy: Record<string, unknown>): GoalVersionPredecessorAnchor | null {
  if (!Object.prototype.hasOwnProperty.call(policy, "predecessorAnchor")) return null;
  return parseGoalVersionPredecessorAnchor(policy.predecessorAnchor);
}

export function parseGoalContractPayload(input: unknown): GoalContractPayload {
  const root = object(input, "contractPayload");
  exact(root, ["objective", "acceptanceCriteria", "constraints", "nonGoals", "stopConditions", "verificationPolicy"], "contractPayload");
  const acceptance = root.acceptanceCriteria;
  if (!Array.isArray(acceptance)) throw new Error("acceptanceCriteria must be an array");
  const criteria = acceptance.map((raw, index) => {
    const item = object(raw, `acceptanceCriteria[${index}]`);
    exact(item, ["criterionId", "description", "required", "verification"], `acceptanceCriteria[${index}]`);
    if (typeof item.required !== "boolean") throw new Error(`acceptanceCriteria[${index}].required must be boolean`);
    const verification = object(item.verification, `acceptanceCriteria[${index}].verification`);
    exact(verification, ["verifierId", "verifierVersion", "verifierPolicyVersion", "typedParameters", "expectedResult", "freeFormCommand"], "verification");
    if (verification.freeFormCommand !== false) throw new Error("freeFormCommand must be false");
    return {
      criterionId: stringField(item.criterionId, "criterionId"),
      description: stringField(item.description, "description"),
      required: item.required,
      verification: {
        verifierId: stringField(verification.verifierId, "verifierId"),
        verifierVersion: stringField(verification.verifierVersion, "verifierVersion"),
        verifierPolicyVersion: stringField(verification.verifierPolicyVersion, "verifierPolicyVersion"),
        typedParameters: object(verification.typedParameters, "typedParameters"),
        expectedResult: object(verification.expectedResult, "expectedResult"),
        freeFormCommand: false as const,
      },
    };
  });
  const list = (value: unknown, name: string): string[] => {
    if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
    return value.map((entry, index) => stringField(entry, `${name}[${index}]`));
  };
  const verificationPolicy = object(root.verificationPolicy, "verificationPolicy");
  // Parse and canonicalize the optional anchor at the contract boundary.  A
  // malformed, unknown, or unsupported typed anchor must never be persisted as
  // an untyped policy value.
  const predecessorAnchor = predecessorAnchorFromVerificationPolicy(verificationPolicy);
  return {
    objective: stringField(root.objective, "objective"),
    acceptanceCriteria: criteria,
    constraints: list(root.constraints, "constraints"),
    nonGoals: list(root.nonGoals, "nonGoals"),
    stopConditions: list(root.stopConditions, "stopConditions"),
    verificationPolicy: predecessorAnchor
      ? { ...verificationPolicy, predecessorAnchor }
      : verificationPolicy,
  };
}

export function canonicalGoalContractBytes(payload: GoalContractPayload): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion: 1 }));
}

function compareUtf8Bytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

function canonicalJsonValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON does not support non-finite numbers");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareUtf8Bytes);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`).join(",")}}`;
  }
  throw new Error("canonical JSON does not support undefined, bigint, function, or symbol values");
}

export function canonicalJson(value: unknown): string {
  return canonicalJsonValue(value);
}

export function canonicalGoalVersionBytes(payload: VersionedGoalContractPayload, contractSchemaVersion: number): Uint8Array {
  if (!Number.isInteger(contractSchemaVersion) || contractSchemaVersion < 1) throw new Error("contractSchemaVersion must be a positive integer");
  if (contractSchemaVersion === 2) {
    // The byte helper historically accepted a typed payload plus an arbitrary
    // schema number for digest vectors. Keep that utility compatible while the
    // explicit parser dispatch remains strict for persistence boundaries.
    if (isGoalContractV2Payload(payload)) return canonicalGoalContractV2Bytes(parseGoalContractV2Payload(payload));
    return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion }));
  }
  if (contractSchemaVersion === 1) {
    const parsed = parseGoalContractPayload(payload);
    return new TextEncoder().encode(canonicalJson({ contractPayload: parsed, contractSchemaVersion: 1 }));
  }
  return new TextEncoder().encode(canonicalJson({ contractPayload: payload, contractSchemaVersion }));
}

export function parseGoalVersionStatus(value: unknown): GoalVersionStatus {
  if (typeof value !== "string" || !(GOAL_VERSION_STATUSES as readonly string[]).includes(value)) throw new Error("invalid GoalVersion status");
  return value as GoalVersionStatus;
}

export function parseGoalVersionBindingRequest(input: unknown): GoalVersionBindingRequest {
  const value = object(input, "bindingRequest");
  const keys = ["workspaceId", "sessionId", "goalId", "goalVersionId", "expectedAuthorityRevision", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest"] as const;
  exact(value, keys, "bindingRequest");
  if (!Number.isInteger(value.expectedAuthorityRevision) || (value.expectedAuthorityRevision as number) < 1) throw new Error("expectedAuthorityRevision must be a positive integer");
  return { workspaceId: stringField(value.workspaceId, "workspaceId"), sessionId: stringField(value.sessionId, "sessionId"), goalId: stringField(value.goalId, "goalId"), goalVersionId: stringField(value.goalVersionId, "goalVersionId"), expectedAuthorityRevision: value.expectedAuthorityRevision as number, repositoryId: stringField(value.repositoryId, "repositoryId"), canonicalRemoteIdentity: stringField(value.canonicalRemoteIdentity, "canonicalRemoteIdentity"), branch: stringField(value.branch, "branch"), inheritedHead: stringField(value.inheritedHead, "inheritedHead"), inheritedStatusDigest: stringField(value.inheritedStatusDigest, "inheritedStatusDigest") };
}

const GOAL_REPO_BINDING_READBACK_KEYS = ["bindingId", "workspaceId", "sessionId", "goalId", "goalVersionId", "goalVersion", "legacyActiveGoalRef", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision", "boundAt", "boundByUserId"] as const;
const AUTHORITATIVE_BINDING_READBACK_KEYS = ["bindingId", "workspaceId", "sessionId", "goalId", "goalVersionId", "goalVersion", "legacyActiveGoalRef", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision", "boundAt"] as const;

export function parseGoalRepoBindingReadback(input: unknown): GoalRepoBindingReadback {
  const value = object(input, "goalRepoBindingReadback");
  exact(value, GOAL_REPO_BINDING_READBACK_KEYS, "goalRepoBindingReadback");
  if (!Number.isInteger(value.goalVersion) || (value.goalVersion as number) < 1) throw new Error("goalVersion must be a positive integer");
  if (!Number.isInteger(value.authorityRevision) || (value.authorityRevision as number) < 1) throw new Error("authorityRevision must be a positive integer");
  const boundAt = stringField(value.boundAt, "boundAt");
  if (!Number.isFinite(Date.parse(boundAt))) throw new Error("boundAt must be an ISO date");
  return { bindingId: stringField(value.bindingId, "bindingId"), workspaceId: stringField(value.workspaceId, "workspaceId"), sessionId: stringField(value.sessionId, "sessionId"), goalId: stringField(value.goalId, "goalId"), goalVersionId: stringField(value.goalVersionId, "goalVersionId"), goalVersion: value.goalVersion as number, legacyActiveGoalRef: stringField(value.legacyActiveGoalRef, "legacyActiveGoalRef"), repositoryId: stringField(value.repositoryId, "repositoryId"), canonicalRemoteIdentity: stringField(value.canonicalRemoteIdentity, "canonicalRemoteIdentity"), branch: stringField(value.branch, "branch"), inheritedHead: stringField(value.inheritedHead, "inheritedHead"), inheritedStatusDigest: stringField(value.inheritedStatusDigest, "inheritedStatusDigest"), authorityRevision: value.authorityRevision as number, boundAt, boundByUserId: stringField(value.boundByUserId, "boundByUserId") };
}

function parseAuthoritativeGoalRepoBindingReadbackCore(input: unknown, includeLifecycleStatus: boolean): AuthoritativeGoalRepoBindingReadbackV1 | AuthoritativeGoalRepoBindingReadbackV2 {
  const value = object(input, "authoritativeGoalRepoBindingReadback");
  exact(value, ["authority", "source", "goal", "goalVersion", "binding"], "authoritativeGoalRepoBindingReadback");
  if (value.authority !== "CLOUD_AUTHORITATIVE" || value.source !== "cloud_control_plane") throw new Error("invalid authoritative readback authority");
  const goal = object(value.goal, "goal");
  exact(goal, includeLifecycleStatus
    ? ["goalId", "workspaceId", "organizationId", "codexGoalId", "status", "planloopDisposition", "providerState"]
    : ["goalId", "workspaceId", "organizationId", "codexGoalId", "planloopDisposition", "providerState"], "goal");
  if (includeLifecycleStatus && (typeof goal.status !== "string" || !(GOAL_CANONICAL_STATES as readonly string[]).includes(goal.status) && !["BLOCKED", "COMPLETE"].includes(goal.status))) throw new Error("goal.status is invalid");
  if (goal.planloopDisposition !== null && goal.planloopDisposition !== "BLOCKED_MATERIAL") throw new Error("goal.planloopDisposition is invalid");
  if (goal.providerState !== null && !["ACTIVE", "BLOCKED", "COMPLETE"].includes(goal.providerState as string)) throw new Error("goal.providerState is invalid");
  const goalVersion = object(value.goalVersion, "goalVersion");
  exact(goalVersion, ["goalVersionId", "goalVersion", "contractDigest", "contractSchemaVersion"], "goalVersion");
  if (!Number.isInteger(goalVersion.goalVersion) || (goalVersion.goalVersion as number) < 1) throw new Error("goalVersion.goalVersion must be positive");
  const contractDigest = sha256Field(goalVersion.contractDigest, "goalVersion.contractDigest");
  if (!Number.isInteger(goalVersion.contractSchemaVersion) || (goalVersion.contractSchemaVersion as number) < 1) throw new Error("goalVersion.contractSchemaVersion must be positive");
  const rawBinding = object(value.binding, "binding");
  exact(rawBinding, AUTHORITATIVE_BINDING_READBACK_KEYS, "binding");
  const binding = { bindingId: uuidField(rawBinding.bindingId, "binding.bindingId"), workspaceId: uuidField(rawBinding.workspaceId, "binding.workspaceId"), sessionId: uuidField(rawBinding.sessionId, "binding.sessionId"), goalId: uuidField(rawBinding.goalId, "binding.goalId"), goalVersionId: uuidField(rawBinding.goalVersionId, "binding.goalVersionId"), goalVersion: rawBinding.goalVersion, legacyActiveGoalRef: stringField(rawBinding.legacyActiveGoalRef, "binding.legacyActiveGoalRef"), repositoryId: uuidField(rawBinding.repositoryId, "binding.repositoryId"), canonicalRemoteIdentity: stringField(rawBinding.canonicalRemoteIdentity, "binding.canonicalRemoteIdentity"), branch: stringField(rawBinding.branch, "binding.branch"), inheritedHead: stringField(rawBinding.inheritedHead, "binding.inheritedHead"), inheritedStatusDigest: sha256Field(rawBinding.inheritedStatusDigest, "binding.inheritedStatusDigest"), authorityRevision: rawBinding.authorityRevision, boundAt: timestampField(rawBinding.boundAt, "binding.boundAt") };
  if (!Number.isInteger(binding.goalVersion) || (binding.goalVersion as number) < 1 || !Number.isInteger(binding.authorityRevision) || (binding.authorityRevision as number) < 1) throw new Error("binding numeric fields are invalid");
  const goalId = uuidField(goal.goalId, "goal.goalId");
  const workspaceId = uuidField(goal.workspaceId, "goal.workspaceId");
  const organizationId = uuidField(goal.organizationId, "goal.organizationId");
  const goalVersionId = uuidField(goalVersion.goalVersionId, "goalVersion.goalVersionId");
  if (binding.goalId !== goalId || binding.workspaceId !== workspaceId || binding.goalVersionId !== goalVersionId || binding.goalVersion !== goalVersion.goalVersion || binding.legacyActiveGoalRef !== goal.codexGoalId) throw new Error("authoritative Goal and binding identities do not match");
  const common = { authority: "CLOUD_AUTHORITATIVE" as const, source: "cloud_control_plane" as const, goal: { goalId, workspaceId, organizationId, codexGoalId: stringField(goal.codexGoalId, "goal.codexGoalId"), planloopDisposition: goal.planloopDisposition as "BLOCKED_MATERIAL" | null, providerState: goal.providerState as "ACTIVE" | "BLOCKED" | "COMPLETE" | null }, goalVersion: { goalVersionId, goalVersion: goalVersion.goalVersion as number, contractDigest, contractSchemaVersion: goalVersion.contractSchemaVersion as number }, binding: binding as Omit<GoalRepoBindingReadback, "boundByUserId"> };
  if (!includeLifecycleStatus) return common;
  return { ...common, goal: { ...common.goal, status: goal.status as AuthoritativeGoalRepoBindingReadbackV2["goal"]["status"] } };
}

/** Parse the immutable legacy V1 shape; an added `status` is rejected. */
export function parseAuthoritativeGoalRepoBindingReadbackV1(input: unknown): AuthoritativeGoalRepoBindingReadbackV1 {
  return parseAuthoritativeGoalRepoBindingReadbackCore(input, false) as AuthoritativeGoalRepoBindingReadbackV1;
}

/** Parse the explicitly negotiated V2 shape with lifecycle status. */
export function parseAuthoritativeGoalRepoBindingReadbackV2(input: unknown): AuthoritativeGoalRepoBindingReadbackV2 {
  return parseAuthoritativeGoalRepoBindingReadbackCore(input, true) as AuthoritativeGoalRepoBindingReadbackV2;
}

/** Current parser is V2; callers needing V1 must choose the V1 parser. */
export function parseAuthoritativeGoalRepoBindingReadback(input: unknown): AuthoritativeGoalRepoBindingReadbackV2 {
  return parseAuthoritativeGoalRepoBindingReadbackV2(input);
}
