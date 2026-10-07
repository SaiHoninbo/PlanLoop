import { canonicalBytesWithHeader } from "./canonical.js";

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
