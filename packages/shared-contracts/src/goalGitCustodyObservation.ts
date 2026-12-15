import { bytesToBase64, canonicalBytesWithHeader } from "./canonical.js";

export const GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION = 1 as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE = "GOAL_GIT_CUSTODY_OBSERVATION" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_DOMAIN = "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_V1" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_METHOD = "POST" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_PATH_PREFIX = "/v1/goals/" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_PATH_SUFFIX = "/git-custody/observations" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_MAX_PATHS = 2_048;

export interface GoalGitCustodyObservationV1WorktreeIdentity {
  pathDigest: string;
  device: string;
  inode: string;
  locationRevision: number;
}

/** Device-signed raw facts. It intentionally contains no Cloud-computed proof booleans. */
export interface GoalGitCustodyObservationV1Facts {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  branch: string;
  head: string;
  statusDigest: string;
  worktreeIdentity: GoalGitCustodyObservationV1WorktreeIdentity;
  requestId: string;
  nonce: string;
  issuedAt: string;
  engineeringExecutionJobId: string;
  executionRunId: string;
  writerLeaseId: string;
  terminalProofDigest: string;
  custodyRevision: number;
  baselineCommit: string;
  /** Git tree OID derived from the exact pre-commit candidate index replay. */
  expectedCommitTreeOid: string;
  escrowDigest: string;
  diffSha256: string;
  changedPathsDigest: string;
  observation: {
    branchRef: string | null;
    worktreeStatusDigest: string | null;
    worktreeState: "CLEAN" | "DIRTY" | "UNKNOWN";
    indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
    currentHead: string | null;
    canonicalHead: string | null;
    remoteHead: string | null;
    committedSha: string | null;
    commitTree: string | null;
    expectedParent: string | null;
    canonicalAncestors: readonly string[];
    remoteAncestors: readonly string[];
    uniqueCommits: readonly string[];
    changedPaths: readonly string[];
    changedPathsDigest: string;
    currentCandidateBytesDigest: string;
    escrowBytesDigest: string;
    escrowStorageClass: "EXTERNAL_DURABLE" | "DISPOSABLE_WORKSPACE" | "UNKNOWN";
    escrowManifestDigest: string | null;
    remoteObservedAt: string | null;
    integrationContainment: "PROVEN" | "NOT_PROVEN" | "UNKNOWN";
    remoteContainment: "PROVEN" | "NOT_PROVEN" | "UNKNOWN";
    retirementObservedAt: string | null;
    retirementReferenceDigest: string | null;
  };
}

export interface GoalGitCustodyObservationV1Envelope {
  requestVersion: typeof GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION;
  purpose: typeof GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE;
  facts: GoalGitCustodyObservationV1Facts;
  signature: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE = /^[A-Za-z0-9_-]{8,256}$/u;
const SHA256 = /^[a-f0-9]{64}$/i;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/u;
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/u;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const PATH_CHARS = /^[^\u0000-\u001f\u007f\\]+$/u;

function invalid(field: string): never {
  throw new Error(`GOAL_GIT_CUSTODY_OBSERVATION_V1_INVALID:${field}`);
}

function object(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) invalid(`${field}.keys`);
  return result;
}

function string(value: unknown, field: string, pattern: RegExp, max = 512): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max || value !== value.trim() || !pattern.test(value)) return invalid(field);
  return value;
}

function uuid(value: unknown, field: string): string {
  return string(value, field, UUID, 64).toLowerCase();
}

function nullableString(value: unknown, field: string, pattern: RegExp, max = 512): string | null {
  return value === null ? null : string(value, field, pattern, max);
}

function date(value: unknown, field: string): string {
  const parsed = string(value, field, RFC3339, 64);
  if (!Number.isFinite(Date.parse(parsed))) return invalid(field);
  return parsed;
}

function integer(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return invalid(field);
  return value;
}

function enumValue<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) return invalid(field);
  return value as T;
}

function path(value: unknown, field: string): string {
  const result = string(value, field, PATH_CHARS, 512);
  if (result.startsWith("/") || result.includes("//") || result.normalize("NFC") !== result || result.split("/").some(part => part === "." || part === "..")) return invalid(field);
  return result;
}

function commitList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > 256) return invalid(field);
  const values = value.map((item, index) => string(item, `${field}[${index}]`, COMMIT, 64).toLowerCase());
  if (new Set(values).size !== values.length) return invalid(`${field}.duplicate`);
  return values;
}

function pathList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > GOAL_GIT_CUSTODY_OBSERVATION_V1_MAX_PATHS) return invalid(field);
  const values = value.map((item, index) => path(item, `${field}[${index}]`));
  if (new Set(values).size !== values.length) return invalid(`${field}.duplicate`);
  return values;
}

export function parseGoalGitCustodyObservationV1(value: unknown): GoalGitCustodyObservationV1Envelope {
  const root = object(value, "envelope", ["requestVersion", "purpose", "facts", "signature"]);
  if (root.requestVersion !== GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION || root.purpose !== GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE) return invalid("envelope.version_or_purpose");
  const factsRoot = object(root.facts, "facts", [
    "organizationId", "workspaceId", "sessionId", "deviceId", "intentId", "repositoryId", "goalId", "goalVersionId", "repositoryBindingId",
    "branch", "head", "statusDigest", "worktreeIdentity", "requestId", "nonce", "issuedAt", "engineeringExecutionJobId", "executionRunId",
    "writerLeaseId", "terminalProofDigest", "custodyRevision", "baselineCommit", "expectedCommitTreeOid", "escrowDigest", "diffSha256", "changedPathsDigest", "observation",
  ]);
  const worktreeRoot = object(factsRoot.worktreeIdentity, "facts.worktreeIdentity", ["pathDigest", "device", "inode", "locationRevision"]);
  const observationRoot = object(factsRoot.observation, "facts.observation", [
    "branchRef", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "canonicalHead", "remoteHead", "committedSha", "commitTree",
    "expectedParent", "canonicalAncestors", "remoteAncestors", "uniqueCommits", "changedPaths", "changedPathsDigest", "currentCandidateBytesDigest",
    "escrowBytesDigest", "escrowStorageClass", "escrowManifestDigest", "remoteObservedAt", "integrationContainment", "remoteContainment",
    "retirementObservedAt", "retirementReferenceDigest",
  ]);
  const facts: GoalGitCustodyObservationV1Facts = {
    organizationId: uuid(factsRoot.organizationId, "facts.organizationId"),
    workspaceId: uuid(factsRoot.workspaceId, "facts.workspaceId"),
    sessionId: uuid(factsRoot.sessionId, "facts.sessionId"),
    deviceId: uuid(factsRoot.deviceId, "facts.deviceId"),
    intentId: string(factsRoot.intentId, "facts.intentId", IDENTIFIER, 256),
    repositoryId: uuid(factsRoot.repositoryId, "facts.repositoryId"),
    goalId: uuid(factsRoot.goalId, "facts.goalId"),
    goalVersionId: uuid(factsRoot.goalVersionId, "facts.goalVersionId"),
    repositoryBindingId: uuid(factsRoot.repositoryBindingId, "facts.repositoryBindingId"),
    branch: string(factsRoot.branch, "facts.branch", BRANCH, 255),
    head: string(factsRoot.head, "facts.head", COMMIT, 64).toLowerCase(),
    statusDigest: string(factsRoot.statusDigest, "facts.statusDigest", SHA256, 64).toLowerCase(),
    worktreeIdentity: {
      pathDigest: string(worktreeRoot.pathDigest, "facts.worktreeIdentity.pathDigest", SHA256, 64).toLowerCase(),
      device: string(worktreeRoot.device, "facts.worktreeIdentity.device", /^\d{1,32}$/u, 32),
      inode: string(worktreeRoot.inode, "facts.worktreeIdentity.inode", /^\d{1,32}$/u, 32),
      locationRevision: integer(worktreeRoot.locationRevision, "facts.worktreeIdentity.locationRevision"),
    },
    requestId: string(factsRoot.requestId, "facts.requestId", IDENTIFIER, 256),
    nonce: string(factsRoot.nonce, "facts.nonce", NONCE, 256),
    issuedAt: date(factsRoot.issuedAt, "facts.issuedAt"),
    engineeringExecutionJobId: uuid(factsRoot.engineeringExecutionJobId, "facts.engineeringExecutionJobId"),
    executionRunId: uuid(factsRoot.executionRunId, "facts.executionRunId"),
    writerLeaseId: string(factsRoot.writerLeaseId, "facts.writerLeaseId", IDENTIFIER, 128),
    terminalProofDigest: string(factsRoot.terminalProofDigest, "facts.terminalProofDigest", SHA256, 64).toLowerCase(),
    custodyRevision: integer(factsRoot.custodyRevision, "facts.custodyRevision"),
    baselineCommit: string(factsRoot.baselineCommit, "facts.baselineCommit", COMMIT, 64).toLowerCase(),
    expectedCommitTreeOid: string(factsRoot.expectedCommitTreeOid, "facts.expectedCommitTreeOid", COMMIT, 64).toLowerCase(),
    escrowDigest: string(factsRoot.escrowDigest, "facts.escrowDigest", SHA256, 64).toLowerCase(),
    diffSha256: string(factsRoot.diffSha256, "facts.diffSha256", SHA256, 64).toLowerCase(),
    changedPathsDigest: string(factsRoot.changedPathsDigest, "facts.changedPathsDigest", SHA256, 64).toLowerCase(),
    observation: {
      branchRef: nullableString(observationRoot.branchRef, "facts.observation.branchRef", BRANCH, 255),
      worktreeStatusDigest: nullableString(observationRoot.worktreeStatusDigest, "facts.observation.worktreeStatusDigest", SHA256, 64)?.toLowerCase() ?? null,
      worktreeState: enumValue(observationRoot.worktreeState, "facts.observation.worktreeState", ["CLEAN", "DIRTY", "UNKNOWN"] as const),
      indexState: enumValue(observationRoot.indexState, "facts.observation.indexState", ["EMPTY", "CONTAMINATED", "UNKNOWN"] as const),
      currentHead: nullableString(observationRoot.currentHead, "facts.observation.currentHead", COMMIT, 64)?.toLowerCase() ?? null,
      canonicalHead: nullableString(observationRoot.canonicalHead, "facts.observation.canonicalHead", COMMIT, 64)?.toLowerCase() ?? null,
      remoteHead: nullableString(observationRoot.remoteHead, "facts.observation.remoteHead", COMMIT, 64)?.toLowerCase() ?? null,
      committedSha: nullableString(observationRoot.committedSha, "facts.observation.committedSha", COMMIT, 64)?.toLowerCase() ?? null,
      commitTree: nullableString(observationRoot.commitTree, "facts.observation.commitTree", COMMIT, 64)?.toLowerCase() ?? null,
      expectedParent: nullableString(observationRoot.expectedParent, "facts.observation.expectedParent", COMMIT, 64)?.toLowerCase() ?? null,
      canonicalAncestors: commitList(observationRoot.canonicalAncestors, "facts.observation.canonicalAncestors"),
      remoteAncestors: commitList(observationRoot.remoteAncestors, "facts.observation.remoteAncestors"),
      uniqueCommits: commitList(observationRoot.uniqueCommits, "facts.observation.uniqueCommits"),
      changedPaths: pathList(observationRoot.changedPaths, "facts.observation.changedPaths"),
      changedPathsDigest: string(observationRoot.changedPathsDigest, "facts.observation.changedPathsDigest", SHA256, 64).toLowerCase(),
      currentCandidateBytesDigest: string(observationRoot.currentCandidateBytesDigest, "facts.observation.currentCandidateBytesDigest", SHA256, 64).toLowerCase(),
      escrowBytesDigest: string(observationRoot.escrowBytesDigest, "facts.observation.escrowBytesDigest", SHA256, 64).toLowerCase(),
      escrowStorageClass: enumValue(observationRoot.escrowStorageClass, "facts.observation.escrowStorageClass", ["EXTERNAL_DURABLE", "DISPOSABLE_WORKSPACE", "UNKNOWN"] as const),
      escrowManifestDigest: nullableString(observationRoot.escrowManifestDigest, "facts.observation.escrowManifestDigest", SHA256, 64)?.toLowerCase() ?? null,
      remoteObservedAt: observationRoot.remoteObservedAt === null ? null : date(observationRoot.remoteObservedAt, "facts.observation.remoteObservedAt"),
      integrationContainment: enumValue(observationRoot.integrationContainment, "facts.observation.integrationContainment", ["PROVEN", "NOT_PROVEN", "UNKNOWN"] as const),
      remoteContainment: enumValue(observationRoot.remoteContainment, "facts.observation.remoteContainment", ["PROVEN", "NOT_PROVEN", "UNKNOWN"] as const),
      retirementObservedAt: observationRoot.retirementObservedAt === null ? null : date(observationRoot.retirementObservedAt, "facts.observation.retirementObservedAt"),
      retirementReferenceDigest: nullableString(observationRoot.retirementReferenceDigest, "facts.observation.retirementReferenceDigest", SHA256, 64)?.toLowerCase() ?? null,
    },
  };
  if (facts.observation.changedPathsDigest !== facts.changedPathsDigest) return invalid("facts.changedPathsDigest_mismatch");
  return {
    requestVersion: GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION,
    purpose: GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE,
    facts,
    signature: string(root.signature, "signature", SIGNATURE, 128),
  };
}

export function goalGitCustodyObservationV1Path(goalId: string): string {
  const id = string(goalId, "goalId", UUID, 64);
  return `${GOAL_GIT_CUSTODY_OBSERVATION_V1_PATH_PREFIX}${id.toLowerCase()}${GOAL_GIT_CUSTODY_OBSERVATION_V1_PATH_SUFFIX}`;
}

export function canonicalGoalGitCustodyObservationV1Bytes(value: GoalGitCustodyObservationV1Facts): Uint8Array {
  const facts = parseGoalGitCustodyObservationV1({
    requestVersion: GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION,
    purpose: GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE,
    facts: value,
    signature: "A".repeat(86),
  }).facts;
  const observation = facts.observation;
  const fields: Array<readonly [string, string]> = [
    ["request_version", String(GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION)],
    ["purpose", GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE],
    ["organization_id", facts.organizationId], ["workspace_id", facts.workspaceId], ["session_id", facts.sessionId], ["device_id", facts.deviceId],
    ["intent_id", facts.intentId], ["repository_id", facts.repositoryId], ["goal_id", facts.goalId], ["goal_version_id", facts.goalVersionId],
    ["repository_binding_id", facts.repositoryBindingId], ["branch", facts.branch], ["head", facts.head], ["status_digest", facts.statusDigest],
    ["worktree_path_digest", facts.worktreeIdentity.pathDigest], ["worktree_device", facts.worktreeIdentity.device],
    ["worktree_inode", facts.worktreeIdentity.inode], ["worktree_location_revision", String(facts.worktreeIdentity.locationRevision)],
    ["request_id", facts.requestId], ["nonce", facts.nonce], ["issued_at", facts.issuedAt],
    ["engineering_execution_job_id", facts.engineeringExecutionJobId], ["execution_run_id", facts.executionRunId],
    ["writer_lease_id", facts.writerLeaseId], ["terminal_proof_digest", facts.terminalProofDigest], ["custody_revision", String(facts.custodyRevision)],
    ["baseline_commit", facts.baselineCommit], ["expected_commit_tree_oid", facts.expectedCommitTreeOid],
    ["escrow_digest", facts.escrowDigest], ["diff_sha256", facts.diffSha256], ["changed_paths_digest", facts.changedPathsDigest],
    ["branch_ref", observation.branchRef ?? "null"], ["worktree_status_digest", observation.worktreeStatusDigest ?? "null"],
    ["worktree_state", observation.worktreeState], ["index_state", observation.indexState], ["current_head", observation.currentHead ?? "null"],
    ["canonical_head", observation.canonicalHead ?? "null"], ["remote_head", observation.remoteHead ?? "null"],
    ["committed_sha", observation.committedSha ?? "null"], ["commit_tree", observation.commitTree ?? "null"],
    ["expected_parent", observation.expectedParent ?? "null"], ["canonical_ancestors", JSON.stringify(observation.canonicalAncestors)],
    ["remote_ancestors", JSON.stringify(observation.remoteAncestors)], ["unique_commits", JSON.stringify(observation.uniqueCommits)],
    ["changed_paths", JSON.stringify(observation.changedPaths)], ["current_candidate_bytes_digest", observation.currentCandidateBytesDigest],
    ["escrow_bytes_digest", observation.escrowBytesDigest], ["escrow_storage_class", observation.escrowStorageClass],
    ["escrow_manifest_digest", observation.escrowManifestDigest ?? "null"], ["remote_observed_at", observation.remoteObservedAt ?? "null"],
    ["integration_containment", observation.integrationContainment], ["remote_containment", observation.remoteContainment],
    ["retirement_observed_at", observation.retirementObservedAt ?? "null"], ["retirement_reference_digest", observation.retirementReferenceDigest ?? "null"],
    ["http_method", GOAL_GIT_CUSTODY_OBSERVATION_V1_METHOD], ["request_path", goalGitCustodyObservationV1Path(facts.goalId)],
  ];
  return canonicalBytesWithHeader(GOAL_GIT_CUSTODY_OBSERVATION_V1_DOMAIN, fields);
}

/**
 * V2 custody observation extends immutable V1 device facts with the writer
 * identity, MCP read anchors, and a bounded Companion worktree inventory.
 * Parsing validates shape and cross-field consistency; it does not authenticate
 * the envelope signature or constitute a production observation.
 */
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION = 2 as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE = "GOAL_GIT_CUSTODY_OBSERVATION_V2" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_DOMAIN = "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_V2" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_METHOD = "POST" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_PATH_PREFIX = "/v2/goals/" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_PATH_SUFFIX = "/git-custody/observations" as const;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_MAX_WORKTREES = 2_048;

export interface GoalGitCustodyObservationV2WriterWorktreeIdentity {
  pathDigest: string;
  device: string;
  inode: string;
}

export type GoalGitCustodyObservationV2IdentityStatus = "PROVEN" | "PARTIAL" | "NOT_PROVEN";
export type GoalGitCustodyObservationV2GitProbeStatus = "COMPLETE" | "TIMED_OUT" | "FAILED" | "NOT_A_REPOSITORY" | "NOT_REQUESTED";
export type GoalGitCustodyObservationV2ObservationCoherence = "COHERENT" | "PARTIAL" | "NOT_PROVEN";

/** Structural mirror of MCP ReadObservationAnchors. */
export interface GoalGitCustodyObservationV2ReadObservationAnchors {
  observedAt: string;
  headAnchor: string | null;
  statusDigest: string | null;
  observationId: string | null;
  observationCoherence: GoalGitCustodyObservationV2ObservationCoherence;
  gitProbeStatus: GoalGitCustodyObservationV2GitProbeStatus;
  worktreeIdentity: {
    status: GoalGitCustodyObservationV2IdentityStatus;
    pathDigest: string | null;
    device: string | null;
    inode: string | null;
  };
}

/** Verified, per-worktree Goal/writer authority when the inventory producer has it. */
export interface GoalGitCustodyObservationV2WorktreeBinding {
  repositoryBindingId: string;
  goalId: string;
  goalVersionId: string;
  custodyRevision: number;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  authorityDigest: string;
}

/** Structural V2 mirror of the existing Companion WorktreeInventoryItem. */
export interface GoalGitCustodyObservationV2Worktree {
  head: string | null;
  branchRef: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  statusCompleteness: "COMPLETE" | "PARTIAL";
  cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN";
  stagedPaths: readonly string[];
  unstagedPaths: readonly string[];
  untrackedPaths: readonly string[];
  changedPaths: readonly string[];
  changedPathDigest: string | null;
  owner: "CURRENT_GOAL" | "OTHER_ACTIVE_GOAL" | "UNKNOWN_OWNER";
  bindingStatus: "MATCHED" | "MISMATCH" | "AMBIGUOUS" | "NOT_PROVEN";
  goalId: string | null;
  goalState: "ACTIVE" | "CLOSED" | "UNKNOWN";
  writerCustody: "ACTIVE" | "RELEASED" | "FENCED" | "SUPERSEDED" | "UNPROVEN";
  overlap: "NONE" | "PATH_OVERLAP" | "BRANCH_OVERLAP" | "UNKNOWN";
  retirement: "ELIGIBLE" | "BLOCKED_DIRTY" | "BLOCKED_CUSTODY" | "BLOCKED_UNKNOWN" | "NOT_APPLICABLE";
  canonicalPathDigest: string;
  device: string;
  inode: string;
  rawStatusDigest: string | null;
  identityStatus: GoalGitCustodyObservationV2IdentityStatus;
  binding?: GoalGitCustodyObservationV2WorktreeBinding;
}

/** Bounded read-only inventory. Missing fields are not defaulted. */
export interface GoalGitCustodyObservationV2CompanionInventory {
  contractVersion: 2;
  repositoryPathDigest: string;
  observedAt: string;
  status: "PASS" | "PARTIAL" | "FAIL_CLOSED";
  completeness: "COMPLETE" | "PARTIAL";
  worktrees: readonly GoalGitCustodyObservationV2Worktree[];
}

export interface GoalGitCustodyObservationV2Facts extends GoalGitCustodyObservationV1Facts {
  /** V1 worktreeIdentity remains the repository root identity; this is the distinct isolated writer workspace. */
  writerWorktreeIdentity: GoalGitCustodyObservationV2WriterWorktreeIdentity;
  readObservationAnchors: GoalGitCustodyObservationV2ReadObservationAnchors;
  companionInventory: GoalGitCustodyObservationV2CompanionInventory;
}

export interface GoalGitCustodyObservationV2Envelope {
  requestVersion: typeof GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION;
  purpose: typeof GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE;
  facts: GoalGitCustodyObservationV2Facts;
  signature: string;
}

const DEVICE_OR_INODE = /^\d{1,32}$/u;

function nonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalid(field);
  return value;
}

function sortedPathList(value: unknown, field: string): string[] {
  return pathList(value, field).sort();
}

function parseV2WriterWorktreeIdentity(value: unknown): GoalGitCustodyObservationV2WriterWorktreeIdentity {
  const root = object(value, "facts.writerWorktreeIdentity", ["pathDigest", "device", "inode"]);
  return {
    pathDigest: string(root.pathDigest, "facts.writerWorktreeIdentity.pathDigest", SHA256, 64).toLowerCase(),
    device: string(root.device, "facts.writerWorktreeIdentity.device", DEVICE_OR_INODE, 32),
    inode: string(root.inode, "facts.writerWorktreeIdentity.inode", DEVICE_OR_INODE, 32),
  };
}

function parseV2ReadObservationAnchors(value: unknown): GoalGitCustodyObservationV2ReadObservationAnchors {
  const root = object(value, "facts.readObservationAnchors", [
    "observedAt", "headAnchor", "statusDigest", "observationId", "observationCoherence", "gitProbeStatus", "worktreeIdentity",
  ]);
  const identityRoot = object(root.worktreeIdentity, "facts.readObservationAnchors.worktreeIdentity", ["status", "pathDigest", "device", "inode"]);
  const status = enumValue(identityRoot.status, "facts.readObservationAnchors.worktreeIdentity.status", ["PROVEN", "PARTIAL", "NOT_PROVEN"] as const);
  const identity = {
    status,
    pathDigest: nullableString(identityRoot.pathDigest, "facts.readObservationAnchors.worktreeIdentity.pathDigest", SHA256, 64)?.toLowerCase() ?? null,
    device: nullableString(identityRoot.device, "facts.readObservationAnchors.worktreeIdentity.device", DEVICE_OR_INODE, 32),
    inode: nullableString(identityRoot.inode, "facts.readObservationAnchors.worktreeIdentity.inode", DEVICE_OR_INODE, 32),
  };
  if (status === "PROVEN" && (!identity.pathDigest || !identity.device || !identity.inode)) return invalid("facts.readObservationAnchors.worktreeIdentity.PROVEN_REQUIRES_IDENTITY");
  return {
    observedAt: date(root.observedAt, "facts.readObservationAnchors.observedAt"),
    headAnchor: nullableString(root.headAnchor, "facts.readObservationAnchors.headAnchor", COMMIT, 64)?.toLowerCase() ?? null,
    statusDigest: nullableString(root.statusDigest, "facts.readObservationAnchors.statusDigest", SHA256, 64)?.toLowerCase() ?? null,
    observationId: root.observationId === null ? null : string(root.observationId, "facts.readObservationAnchors.observationId", IDENTIFIER, 256),
    observationCoherence: enumValue(root.observationCoherence, "facts.readObservationAnchors.observationCoherence", ["COHERENT", "PARTIAL", "NOT_PROVEN"] as const),
    gitProbeStatus: enumValue(root.gitProbeStatus, "facts.readObservationAnchors.gitProbeStatus", ["COMPLETE", "TIMED_OUT", "FAILED", "NOT_A_REPOSITORY", "NOT_REQUESTED"] as const),
    worktreeIdentity: identity,
  };
}

function parseV2WorktreeBinding(value: unknown): GoalGitCustodyObservationV2WorktreeBinding {
  const root = object(value, "facts.companionInventory.worktrees.binding", [
    "repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLeaseId", "writerEpoch", "writerFencingToken", "authorityDigest",
  ]);
  return {
    repositoryBindingId: uuid(root.repositoryBindingId, "facts.companionInventory.worktrees.binding.repositoryBindingId"),
    goalId: uuid(root.goalId, "facts.companionInventory.worktrees.binding.goalId"),
    goalVersionId: uuid(root.goalVersionId, "facts.companionInventory.worktrees.binding.goalVersionId"),
    custodyRevision: integer(root.custodyRevision, "facts.companionInventory.worktrees.binding.custodyRevision"),
    writerLeaseId: string(root.writerLeaseId, "facts.companionInventory.worktrees.binding.writerLeaseId", IDENTIFIER, 128),
    writerEpoch: nonNegativeInteger(root.writerEpoch, "facts.companionInventory.worktrees.binding.writerEpoch"),
    writerFencingToken: nonNegativeInteger(root.writerFencingToken, "facts.companionInventory.worktrees.binding.writerFencingToken"),
    authorityDigest: string(root.authorityDigest, "facts.companionInventory.worktrees.binding.authorityDigest", SHA256, 64).toLowerCase(),
  };
}

const V2_WORKTREE_REQUIRED_KEYS = [
  "head", "branchRef", "detached", "bare", "locked", "prunable", "statusCompleteness", "cleanliness",
  "stagedPaths", "unstagedPaths", "untrackedPaths", "changedPaths", "changedPathDigest", "owner", "bindingStatus",
  "goalId", "goalState", "writerCustody", "overlap", "retirement", "canonicalPathDigest", "device", "inode", "rawStatusDigest", "identityStatus",
] as const;
const V2_WORKTREE_ALLOWED_KEYS = [...V2_WORKTREE_REQUIRED_KEYS, "binding"] as const;

function parseV2Worktree(value: unknown, index: number): GoalGitCustodyObservationV2Worktree {
  const field = "facts.companionInventory.worktrees[" + index + "]";
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const raw = value as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (V2_WORKTREE_REQUIRED_KEYS.some(key => !Object.prototype.hasOwnProperty.call(raw, key))
    || keys.some(key => !V2_WORKTREE_ALLOWED_KEYS.includes(key as typeof V2_WORKTREE_ALLOWED_KEYS[number]))) return invalid(field + ".keys");
  const statusCompleteness = enumValue(raw.statusCompleteness, field + ".statusCompleteness", ["COMPLETE", "PARTIAL"] as const);
  const changedPathDigest = nullableString(raw.changedPathDigest, field + ".changedPathDigest", SHA256, 64)?.toLowerCase() ?? null;
  const rawStatusDigest = nullableString(raw.rawStatusDigest, field + ".rawStatusDigest", SHA256, 64)?.toLowerCase() ?? null;
  const result: GoalGitCustodyObservationV2Worktree = {
    head: nullableString(raw.head, field + ".head", COMMIT, 64)?.toLowerCase() ?? null,
    branchRef: nullableString(raw.branchRef, field + ".branchRef", BRANCH, 255),
    detached: (() => { if (typeof raw.detached !== "boolean") return invalid(field + ".detached"); return raw.detached; })(),
    bare: (() => { if (typeof raw.bare !== "boolean") return invalid(field + ".bare"); return raw.bare; })(),
    locked: (() => { if (typeof raw.locked !== "boolean") return invalid(field + ".locked"); return raw.locked; })(),
    prunable: (() => { if (typeof raw.prunable !== "boolean") return invalid(field + ".prunable"); return raw.prunable; })(),
    statusCompleteness,
    cleanliness: enumValue(raw.cleanliness, field + ".cleanliness", ["CLEAN", "DIRTY", "UNKNOWN"] as const),
    stagedPaths: sortedPathList(raw.stagedPaths, field + ".stagedPaths"),
    unstagedPaths: sortedPathList(raw.unstagedPaths, field + ".unstagedPaths"),
    untrackedPaths: sortedPathList(raw.untrackedPaths, field + ".untrackedPaths"),
    changedPaths: sortedPathList(raw.changedPaths, field + ".changedPaths"),
    changedPathDigest,
    owner: enumValue(raw.owner, field + ".owner", ["CURRENT_GOAL", "OTHER_ACTIVE_GOAL", "UNKNOWN_OWNER"] as const),
    bindingStatus: enumValue(raw.bindingStatus, field + ".bindingStatus", ["MATCHED", "MISMATCH", "AMBIGUOUS", "NOT_PROVEN"] as const),
    goalId: raw.goalId === null ? null : string(raw.goalId, field + ".goalId", IDENTIFIER, 256),
    goalState: enumValue(raw.goalState, field + ".goalState", ["ACTIVE", "CLOSED", "UNKNOWN"] as const),
    writerCustody: enumValue(raw.writerCustody, field + ".writerCustody", ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"] as const),
    overlap: enumValue(raw.overlap, field + ".overlap", ["NONE", "PATH_OVERLAP", "BRANCH_OVERLAP", "UNKNOWN"] as const),
    retirement: enumValue(raw.retirement, field + ".retirement", ["ELIGIBLE", "BLOCKED_DIRTY", "BLOCKED_CUSTODY", "BLOCKED_UNKNOWN", "NOT_APPLICABLE"] as const),
    canonicalPathDigest: string(raw.canonicalPathDigest, field + ".canonicalPathDigest", SHA256, 64).toLowerCase(),
    device: string(raw.device, field + ".device", DEVICE_OR_INODE, 32),
    inode: string(raw.inode, field + ".inode", DEVICE_OR_INODE, 32),
    rawStatusDigest,
    identityStatus: enumValue(raw.identityStatus, field + ".identityStatus", ["PROVEN", "PARTIAL", "NOT_PROVEN"] as const),
    ...(Object.prototype.hasOwnProperty.call(raw, "binding") ? { binding: parseV2WorktreeBinding(raw.binding) } : {}),
  };
  if (statusCompleteness === "COMPLETE" && (!rawStatusDigest || !changedPathDigest)) return invalid(field + ".COMPLETE_REQUIRES_RAW_STATUS_AND_PATH_DIGEST");
  if (result.identityStatus === "PROVEN" && !result.head) return invalid(field + ".PROVEN_REQUIRES_HEAD");
  if (result.binding !== undefined && result.bindingStatus !== "MATCHED") return invalid(field + ".binding_REQUIRES_MATCHED_STATUS");
  if (result.binding !== undefined && result.goalId !== null && result.binding.goalId !== result.goalId) return invalid(field + ".binding_goalId_mismatch");
  return result;
}

function parseV2CompanionInventory(value: unknown): GoalGitCustodyObservationV2CompanionInventory {
  const root = object(value, "facts.companionInventory", ["contractVersion", "repositoryPathDigest", "observedAt", "status", "completeness", "worktrees"]);
  if (root.contractVersion !== 2) return invalid("facts.companionInventory.contractVersion");
  if (!Array.isArray(root.worktrees) || root.worktrees.length > GOAL_GIT_CUSTODY_OBSERVATION_V2_MAX_WORKTREES) return invalid("facts.companionInventory.worktrees");
  const worktrees = root.worktrees.map((item, index) => parseV2Worktree(item, index)).sort((left, right) =>
    left.canonicalPathDigest < right.canonicalPathDigest ? -1 : left.canonicalPathDigest > right.canonicalPathDigest ? 1 : 0,
  );
  if (new Set(worktrees.map(item => item.canonicalPathDigest)).size !== worktrees.length) return invalid("facts.companionInventory.worktrees.canonicalPathDigest_duplicate");
  const status = enumValue(root.status, "facts.companionInventory.status", ["PASS", "PARTIAL", "FAIL_CLOSED"] as const);
  const completeness = enumValue(root.completeness, "facts.companionInventory.completeness", ["COMPLETE", "PARTIAL"] as const);
  if ((status === "PASS") !== (completeness === "COMPLETE")) return invalid("facts.companionInventory.status_completeness_mismatch");
  if (completeness === "COMPLETE" && worktrees.some(item => item.statusCompleteness !== "COMPLETE")) return invalid("facts.companionInventory.COMPLETE_has_partial_worktree");
  return {
    contractVersion: 2,
    repositoryPathDigest: string(root.repositoryPathDigest, "facts.companionInventory.repositoryPathDigest", SHA256, 64).toLowerCase(),
    observedAt: date(root.observedAt, "facts.companionInventory.observedAt"),
    status,
    completeness,
    worktrees,
  };
}

const GOAL_GIT_CUSTODY_OBSERVATION_V1_FACT_KEYS = [
  "organizationId", "workspaceId", "sessionId", "deviceId", "intentId", "repositoryId", "goalId", "goalVersionId", "repositoryBindingId",
  "branch", "head", "statusDigest", "worktreeIdentity", "requestId", "nonce", "issuedAt", "engineeringExecutionJobId", "executionRunId",
  "writerLeaseId", "terminalProofDigest", "custodyRevision", "baselineCommit", "expectedCommitTreeOid", "escrowDigest", "diffSha256", "changedPathsDigest", "observation",
] as const;
const GOAL_GIT_CUSTODY_OBSERVATION_V2_FACT_KEYS = [
  ...GOAL_GIT_CUSTODY_OBSERVATION_V1_FACT_KEYS, "writerWorktreeIdentity", "readObservationAnchors", "companionInventory",
] as const;

export function parseGoalGitCustodyObservationV2(value: unknown): GoalGitCustodyObservationV2Envelope {
  const root = object(value, "v2Envelope", ["requestVersion", "purpose", "facts", "signature"]);
  if (root.requestVersion !== GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION || root.purpose !== GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE) return invalid("v2Envelope.version_or_purpose");
  const signature = string(root.signature, "v2Envelope.signature", SIGNATURE, 128);
  const factsRoot = object(root.facts, "v2Facts", GOAL_GIT_CUSTODY_OBSERVATION_V2_FACT_KEYS);
  const v1Projection = Object.fromEntries(GOAL_GIT_CUSTODY_OBSERVATION_V1_FACT_KEYS.map(key => [key, factsRoot[key]]));
  const v1 = parseGoalGitCustodyObservationV1({
    requestVersion: GOAL_GIT_CUSTODY_OBSERVATION_V1_VERSION,
    purpose: GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE,
    facts: v1Projection,
    signature: "A".repeat(86),
  }).facts;
  const writerRoot = object(factsRoot.writerWorktreeIdentity, "facts.writerWorktreeIdentity", ["pathDigest", "device", "inode"]);
  const writerWorktreeIdentity: GoalGitCustodyObservationV2WriterWorktreeIdentity = {
    pathDigest: string(writerRoot.pathDigest, "facts.writerWorktreeIdentity.pathDigest", SHA256, 64).toLowerCase(),
    device: string(writerRoot.device, "facts.writerWorktreeIdentity.device", DEVICE_OR_INODE, 32),
    inode: string(writerRoot.inode, "facts.writerWorktreeIdentity.inode", DEVICE_OR_INODE, 32),
  };
  if (writerWorktreeIdentity.pathDigest === v1.worktreeIdentity.pathDigest) return invalid("facts.writerWorktreeIdentity_MUST_BE_DISTINCT_FROM_REPOSITORY");
  const readObservationAnchors = parseV2ReadObservationAnchors(factsRoot.readObservationAnchors);
  const readIdentity = readObservationAnchors.worktreeIdentity;
  if (readIdentity.pathDigest !== null && readIdentity.pathDigest !== writerWorktreeIdentity.pathDigest) return invalid("facts.readObservationAnchors.pathDigest_mismatch");
  if (readIdentity.device !== null && readIdentity.device !== writerWorktreeIdentity.device) return invalid("facts.readObservationAnchors.device_mismatch");
  if (readIdentity.inode !== null && readIdentity.inode !== writerWorktreeIdentity.inode) return invalid("facts.readObservationAnchors.inode_mismatch");
  if (readObservationAnchors.gitProbeStatus === "COMPLETE") {
    if (readObservationAnchors.observationCoherence !== "COHERENT" || readIdentity.status !== "PROVEN"
      || readObservationAnchors.headAnchor === null || readObservationAnchors.statusDigest === null) return invalid("facts.readObservationAnchors.COMPLETE_requires_coherent_identity_and_anchors");
    if (v1.observation.currentHead === null || readObservationAnchors.headAnchor !== v1.observation.currentHead) return invalid("facts.readObservationAnchors.terminal_currentHead_mismatch");
  }
  const companionInventory = parseV2CompanionInventory(factsRoot.companionInventory);
  if (companionInventory.repositoryPathDigest !== v1.worktreeIdentity.pathDigest) return invalid("facts.companionInventory.repositoryPathDigest_mismatch");
  const writerMatches = companionInventory.worktrees.filter(item => item.canonicalPathDigest === writerWorktreeIdentity.pathDigest
    && item.device === writerWorktreeIdentity.device && item.inode === writerWorktreeIdentity.inode);
  if (writerMatches.length > 1) return invalid("facts.companionInventory.writer_identity_ambiguous");
  if (companionInventory.completeness === "COMPLETE" && writerMatches.length !== 1) return invalid("facts.companionInventory.writer_identity_missing");
  const writerWorktree = writerMatches[0];
  if (writerWorktree && writerWorktree.head !== null && v1.observation.currentHead !== null
    && writerWorktree.head !== v1.observation.currentHead) return invalid("facts.companionInventory.writer_currentHead_mismatch");
  if (companionInventory.completeness === "COMPLETE" && (v1.observation.currentHead === null || writerWorktree?.head !== v1.observation.currentHead)) {
    return invalid("facts.companionInventory.COMPLETE_requires_terminal_currentHead");
  }
  if (writerWorktree && readObservationAnchors.statusDigest !== null && writerWorktree.rawStatusDigest !== null
    && readObservationAnchors.statusDigest !== writerWorktree.rawStatusDigest) return invalid("facts.companionInventory.MCP_COMPANION_raw_status_mismatch");
  if (companionInventory.completeness === "COMPLETE" && readObservationAnchors.gitProbeStatus === "COMPLETE"
    && (writerWorktree?.rawStatusDigest === null || readObservationAnchors.statusDigest !== writerWorktree?.rawStatusDigest)) {
    return invalid("facts.companionInventory.COMPLETE_requires_same_raw_status");
  }
  if (writerWorktree?.binding) {
    if (writerWorktree.binding.repositoryBindingId !== v1.repositoryBindingId
      || writerWorktree.binding.goalId !== v1.goalId
      || writerWorktree.binding.goalVersionId !== v1.goalVersionId
      || writerWorktree.binding.custodyRevision !== v1.custodyRevision
      || writerWorktree.binding.writerLeaseId !== v1.writerLeaseId) return invalid("facts.companionInventory.writer_binding_V1_mismatch");
  }
  return {
    requestVersion: GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION,
    purpose: GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE,
    facts: {
      ...v1,
      writerWorktreeIdentity,
      readObservationAnchors,
      companionInventory,
    },
    signature,
  };
}

export function goalGitCustodyObservationV2Path(goalId: string): string {
  const id = string(goalId, "goalId", UUID, 64);
  return `${GOAL_GIT_CUSTODY_OBSERVATION_V2_PATH_PREFIX}${id.toLowerCase()}${GOAL_GIT_CUSTODY_OBSERVATION_V2_PATH_SUFFIX}`;
}

/** Canonical bytes are V2-domain separated and embed the unchanged V1 canonical facts. */
export function canonicalGoalGitCustodyObservationV2Bytes(value: GoalGitCustodyObservationV2Facts): Uint8Array {
  const parsed = parseGoalGitCustodyObservationV2({
    requestVersion: GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION,
    purpose: GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE,
    facts: value,
    signature: "A".repeat(86),
  }).facts;
  const v1Facts = Object.fromEntries(GOAL_GIT_CUSTODY_OBSERVATION_V1_FACT_KEYS.map(key => [key, parsed[key]])) as unknown as GoalGitCustodyObservationV1Facts;
  const v1BytesBase64 = bytesToBase64(canonicalGoalGitCustodyObservationV1Bytes(v1Facts));
  const fields: Array<readonly [string, string]> = [
    ["request_version", String(GOAL_GIT_CUSTODY_OBSERVATION_V2_VERSION)],
    ["purpose", GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE],
    ["v1_canonical_facts_base64", v1BytesBase64],
    ["writer_worktree_identity", JSON.stringify(parsed.writerWorktreeIdentity)],
    ["mcp_read_observation_anchors", JSON.stringify(parsed.readObservationAnchors)],
    ["companion_inventory_contract_version", String(parsed.companionInventory.contractVersion)],
    ["companion_inventory_repository_path_digest", parsed.companionInventory.repositoryPathDigest],
    ["companion_inventory_observed_at", parsed.companionInventory.observedAt],
    ["companion_inventory_status", parsed.companionInventory.status],
    ["companion_inventory_completeness", parsed.companionInventory.completeness],
    ["companion_inventory_worktrees", JSON.stringify(parsed.companionInventory.worktrees)],
    ["http_method", GOAL_GIT_CUSTODY_OBSERVATION_V2_METHOD],
    ["request_path", goalGitCustodyObservationV2Path(parsed.goalId)],
  ];
  return canonicalBytesWithHeader(GOAL_GIT_CUSTODY_OBSERVATION_V2_DOMAIN, fields);
}
