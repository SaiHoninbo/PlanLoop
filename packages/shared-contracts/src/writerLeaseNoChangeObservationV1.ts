import { createHash } from "node:crypto";
import { canonicalBytesWithHeader } from "./canonical.js";
import { computePayloadDigest } from "./executionCompanionBridge.js";

export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION = 1 as const;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE = "WRITER_LEASE_NO_CHANGE_OBSERVATION" as const;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_DOMAIN = "PLANLOOP_WRITER_LEASE_NO_CHANGE_OBSERVATION_V1" as const;
export const WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_POLICY_V1 = "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1" as const;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PATH_PREFIX = "/v1/goals/" as const;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PATH_SUFFIX = "/writer-lease/no-change-closures" as const;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_PATHS = 2_048;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_IGNORED_PATHS = 4_096;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_GENERATED_METADATA_PATHS = 4_096;

export interface WriterLeaseNoChangeObservationV1WorktreeIdentity {
  pathDigest: string;
  device: string;
  inode: string;
  locationRevision: number;
}

export interface WriterLeaseNoChangeTerminalWorkspaceObservationV1 {
  branchRef: string;
  worktreeStatusDigest: string;
  worktreeState: "CLEAN";
  indexState: "EMPTY";
  currentHead: string;
  workspaceIdentity: {
    pathDigest: string;
    device: string;
    inode: string;
  };
}

export interface WriterLeaseNoChangeObservationV1SourceStatus {
  policyVersion: typeof WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_POLICY_V1;
  gitStatusOutputDigest: string;
  indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
  worktreeState: "CLEAN" | "DIRTY" | "UNKNOWN";
  changedPaths: readonly string[];
  changedPathsDigest: string;
  generatedMetadataPaths: readonly string[];
  generatedMetadataPathsDigest: string;
  untrackedState: "NONE" | "PRESENT" | "UNKNOWN";
  untrackedPaths: readonly string[];
  untrackedPathsDigest: string;
  ignoredPaths: readonly string[];
  ignoredPathsDigest: string;
  submoduleState: "CLEAN" | "DIRTY" | "UNKNOWN";
  submoduleStatusDigest: string;
}

/** A device-signed, candidate-free observation. No candidate or tree digest is part of this contract. */
export interface WriterLeaseNoChangeObservationV1Facts {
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
  worktreeIdentity: WriterLeaseNoChangeObservationV1WorktreeIdentity;
  requestId: string;
  nonce: string;
  issuedAt: string;
  engineeringExecutionJobId: string;
  executionRunId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  writerLeaseDigest: string;
  expectedHead: string;
  terminalProofDigest: string;
  terminalStatus: "completed";
  terminalChangedPathsDigest: string;
  terminalWorkspaceObservationDigest: string;
  sourceStatus: WriterLeaseNoChangeObservationV1SourceStatus;
}

export interface WriterLeaseNoChangeObservationV1Envelope {
  requestVersion: typeof WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION;
  purpose: typeof WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE;
  facts: WriterLeaseNoChangeObservationV1Facts;
  signature: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE = /^[A-Za-z0-9_-]{8,256}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/u;
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/u;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const PATH_CHARS = /^[^\u0000-\u001f\u007f\\]+$/u;

function invalid(field: string): never {
  throw new Error(`WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_INVALID:${field}`);
}

function object(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) invalid(`${field}.keys`);
  return result;
}

function text(value: unknown, field: string, pattern: RegExp, max = 512): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max || value !== value.trim() || !pattern.test(value)) return invalid(field);
  return value;
}

function uuid(value: unknown, field: string): string {
  return text(value, field, UUID, 64).toLowerCase();
}

function positive(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return invalid(field);
  return value;
}

function date(value: unknown, field: string): string {
  const parsed = text(value, field, RFC3339, 64);
  if (!Number.isFinite(Date.parse(parsed))) return invalid(field);
  return parsed;
}

function relativePath(value: unknown, field: string): string {
  const path = text(value, field, PATH_CHARS, 512);
  if (path.startsWith("/") || path.includes("//") || path.normalize("NFC") !== path
    || path.split("/").some(part => part === "." || part === "..")) return invalid(field);
  return path;
}

function isAppleDoubleMetadataPath(path: string): boolean {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  return basename.startsWith("._") && basename.length > 2;
}

function sortedUniquePaths(value: unknown, field: string, maximum: number): string[] {
  if (!Array.isArray(value) || value.length > maximum) return invalid(field);
  const paths = value.map((item, index) => relativePath(item, `${field}[${index}]`));
  if (new Set(paths).size !== paths.length) return invalid(`${field}.duplicate`);
  const sorted = [...paths].sort();
  if (paths.some((path, index) => path !== sorted[index])) return invalid(`${field}.order`);
  return paths;
}

function enumValue<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) return invalid(field);
  return value as T;
}

export function writerLeaseNoChangePathDigest(
  field: "changedPaths" | "generatedMetadataPaths" | "untrackedPaths" | "ignoredPaths",
  paths: readonly string[],
): string {
  const normalized = [...paths].sort();
  if (new Set(normalized).size !== normalized.length || normalized.some(path => path.normalize("NFC") !== path)) {
    return invalid("paths");
  }
  return computePayloadDigest({ [field]: normalized });
}

export function writerLeaseNoChangeObservationStatusDigest(sourceStatus: WriterLeaseNoChangeObservationV1SourceStatus): string {
  return computePayloadDigest({
    policyVersion: sourceStatus.policyVersion,
    gitStatusOutputDigest: sourceStatus.gitStatusOutputDigest.toLowerCase(),
    indexState: sourceStatus.indexState,
    worktreeState: sourceStatus.worktreeState,
    changedPaths: [...sourceStatus.changedPaths],
    changedPathsDigest: sourceStatus.changedPathsDigest.toLowerCase(),
    generatedMetadataPaths: [...sourceStatus.generatedMetadataPaths],
    generatedMetadataPathsDigest: sourceStatus.generatedMetadataPathsDigest.toLowerCase(),
    untrackedState: sourceStatus.untrackedState,
    untrackedPaths: [...sourceStatus.untrackedPaths],
    untrackedPathsDigest: sourceStatus.untrackedPathsDigest.toLowerCase(),
    ignoredPaths: [...sourceStatus.ignoredPaths],
    ignoredPathsDigest: sourceStatus.ignoredPathsDigest.toLowerCase(),
    submoduleState: sourceStatus.submoduleState,
    submoduleStatusDigest: sourceStatus.submoduleStatusDigest.toLowerCase(),
  });
}

/** Parses the exact clean managed-worktree observation persisted on the terminal Job. */
export function parseWriterLeaseNoChangeTerminalWorkspaceObservation(value: unknown): WriterLeaseNoChangeTerminalWorkspaceObservationV1 {
  const root = object(value, "terminalWorkspaceObservation", [
    "branchRef", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "workspaceIdentity",
  ]);
  const identity = object(root.workspaceIdentity, "terminalWorkspaceObservation.workspaceIdentity", ["pathDigest", "device", "inode"]);
  const observation: WriterLeaseNoChangeTerminalWorkspaceObservationV1 = {
    branchRef: text(root.branchRef, "terminalWorkspaceObservation.branchRef", BRANCH, 255),
    worktreeStatusDigest: text(root.worktreeStatusDigest, "terminalWorkspaceObservation.worktreeStatusDigest", SHA256, 64).toLowerCase(),
    worktreeState: enumValue(root.worktreeState, "terminalWorkspaceObservation.worktreeState", ["CLEAN"] as const),
    indexState: enumValue(root.indexState, "terminalWorkspaceObservation.indexState", ["EMPTY"] as const),
    currentHead: text(root.currentHead, "terminalWorkspaceObservation.currentHead", COMMIT, 64).toLowerCase(),
    workspaceIdentity: {
      pathDigest: text(identity.pathDigest, "terminalWorkspaceObservation.workspaceIdentity.pathDigest", SHA256, 64).toLowerCase(),
      device: text(identity.device, "terminalWorkspaceObservation.workspaceIdentity.device", /^\d{1,32}$/u, 32),
      inode: text(identity.inode, "terminalWorkspaceObservation.workspaceIdentity.inode", /^[1-9]\d{0,31}$/u, 32),
    },
  };
  return observation;
}

/** Digest of the exact clean managed-worktree observation persisted on the terminal Job. */
export function writerLeaseNoChangeTerminalWorkspaceObservationDigest(value: unknown): string {
  return computePayloadDigest(parseWriterLeaseNoChangeTerminalWorkspaceObservation(value));
}

export function parseWriterLeaseNoChangeObservationV1(value: unknown): WriterLeaseNoChangeObservationV1Envelope {
  const root = object(value, "envelope", ["requestVersion", "purpose", "facts", "signature"]);
  if (root.requestVersion !== WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION
    || root.purpose !== WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE) return invalid("envelope.version_or_purpose");
  const factsRoot = object(root.facts, "facts", [
    "organizationId", "workspaceId", "sessionId", "deviceId", "intentId", "repositoryId", "goalId", "goalVersionId", "repositoryBindingId",
    "branch", "head", "statusDigest", "worktreeIdentity", "requestId", "nonce", "issuedAt", "engineeringExecutionJobId", "executionRunId",
    "writerLeaseId", "writerEpoch", "writerFencingToken", "writerLeaseDigest", "expectedHead", "terminalProofDigest", "terminalStatus",
    "terminalChangedPathsDigest", "terminalWorkspaceObservationDigest", "sourceStatus",
  ]);
  const identity = object(factsRoot.worktreeIdentity, "facts.worktreeIdentity", ["pathDigest", "device", "inode", "locationRevision"]);
  const sourceRoot = object(factsRoot.sourceStatus, "facts.sourceStatus", [
    "policyVersion", "gitStatusOutputDigest", "indexState", "worktreeState", "changedPaths", "changedPathsDigest", "generatedMetadataPaths", "generatedMetadataPathsDigest",
    "untrackedState", "untrackedPaths", "untrackedPathsDigest", "ignoredPaths", "ignoredPathsDigest", "submoduleState", "submoduleStatusDigest",
  ]);
  const changedPaths = sortedUniquePaths(sourceRoot.changedPaths, "facts.sourceStatus.changedPaths", WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_PATHS);
  const generatedMetadataPaths = sortedUniquePaths(sourceRoot.generatedMetadataPaths, "facts.sourceStatus.generatedMetadataPaths", WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_GENERATED_METADATA_PATHS);
  if (generatedMetadataPaths.some(path => !isAppleDoubleMetadataPath(path))) return invalid("facts.sourceStatus.generatedMetadataPaths.kind");
  const untrackedPaths = sortedUniquePaths(sourceRoot.untrackedPaths, "facts.sourceStatus.untrackedPaths", WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_PATHS);
  const ignoredPaths = sortedUniquePaths(sourceRoot.ignoredPaths, "facts.sourceStatus.ignoredPaths", WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_MAX_IGNORED_PATHS);
  const sourceStatus: WriterLeaseNoChangeObservationV1SourceStatus = {
    policyVersion: enumValue(sourceRoot.policyVersion, "facts.sourceStatus.policyVersion", [WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_POLICY_V1] as const),
    gitStatusOutputDigest: text(sourceRoot.gitStatusOutputDigest, "facts.sourceStatus.gitStatusOutputDigest", SHA256, 64).toLowerCase(),
    indexState: enumValue(sourceRoot.indexState, "facts.sourceStatus.indexState", ["EMPTY", "CONTAMINATED", "UNKNOWN"] as const),
    worktreeState: enumValue(sourceRoot.worktreeState, "facts.sourceStatus.worktreeState", ["CLEAN", "DIRTY", "UNKNOWN"] as const),
    changedPaths,
    changedPathsDigest: text(sourceRoot.changedPathsDigest, "facts.sourceStatus.changedPathsDigest", SHA256, 64).toLowerCase(),
    generatedMetadataPaths,
    generatedMetadataPathsDigest: text(sourceRoot.generatedMetadataPathsDigest, "facts.sourceStatus.generatedMetadataPathsDigest", SHA256, 64).toLowerCase(),
    untrackedState: enumValue(sourceRoot.untrackedState, "facts.sourceStatus.untrackedState", ["NONE", "PRESENT", "UNKNOWN"] as const),
    untrackedPaths,
    untrackedPathsDigest: text(sourceRoot.untrackedPathsDigest, "facts.sourceStatus.untrackedPathsDigest", SHA256, 64).toLowerCase(),
    ignoredPaths,
    ignoredPathsDigest: text(sourceRoot.ignoredPathsDigest, "facts.sourceStatus.ignoredPathsDigest", SHA256, 64).toLowerCase(),
    submoduleState: enumValue(sourceRoot.submoduleState, "facts.sourceStatus.submoduleState", ["CLEAN", "DIRTY", "UNKNOWN"] as const),
    submoduleStatusDigest: text(sourceRoot.submoduleStatusDigest, "facts.sourceStatus.submoduleStatusDigest", SHA256, 64).toLowerCase(),
  };
  const expectedChanged = writerLeaseNoChangePathDigest("changedPaths", changedPaths);
  const expectedGeneratedMetadata = writerLeaseNoChangePathDigest("generatedMetadataPaths", generatedMetadataPaths);
  const expectedUntracked = writerLeaseNoChangePathDigest("untrackedPaths", untrackedPaths);
  const expectedIgnored = writerLeaseNoChangePathDigest("ignoredPaths", ignoredPaths);
  const generatedMetadataSet = new Set(generatedMetadataPaths);
  if (sourceStatus.changedPathsDigest !== expectedChanged || sourceStatus.generatedMetadataPathsDigest !== expectedGeneratedMetadata || factsRoot.terminalChangedPathsDigest !== expectedChanged
    || sourceStatus.untrackedPathsDigest !== expectedUntracked || sourceStatus.ignoredPathsDigest !== expectedIgnored
    || changedPaths.some(path => generatedMetadataSet.has(path))
    || untrackedPaths.some(path => generatedMetadataSet.has(path))
    || ignoredPaths.some(path => generatedMetadataSet.has(path))) {
    return invalid("facts.sourceStatus.paths_digest_mismatch");
  }
  const facts: WriterLeaseNoChangeObservationV1Facts = {
    organizationId: uuid(factsRoot.organizationId, "facts.organizationId"),
    workspaceId: uuid(factsRoot.workspaceId, "facts.workspaceId"),
    sessionId: uuid(factsRoot.sessionId, "facts.sessionId"),
    deviceId: uuid(factsRoot.deviceId, "facts.deviceId"),
    intentId: text(factsRoot.intentId, "facts.intentId", IDENTIFIER, 256),
    repositoryId: uuid(factsRoot.repositoryId, "facts.repositoryId"),
    goalId: uuid(factsRoot.goalId, "facts.goalId"),
    goalVersionId: uuid(factsRoot.goalVersionId, "facts.goalVersionId"),
    repositoryBindingId: uuid(factsRoot.repositoryBindingId, "facts.repositoryBindingId"),
    branch: text(factsRoot.branch, "facts.branch", BRANCH, 255),
    head: text(factsRoot.head, "facts.head", COMMIT, 64).toLowerCase(),
    statusDigest: text(factsRoot.statusDigest, "facts.statusDigest", SHA256, 64).toLowerCase(),
    worktreeIdentity: {
      pathDigest: text(identity.pathDigest, "facts.worktreeIdentity.pathDigest", SHA256, 64).toLowerCase(),
      device: text(identity.device, "facts.worktreeIdentity.device", /^\d{1,32}$/u, 32),
      inode: text(identity.inode, "facts.worktreeIdentity.inode", /^\d{1,32}$/u, 32),
      locationRevision: positive(identity.locationRevision, "facts.worktreeIdentity.locationRevision"),
    },
    requestId: text(factsRoot.requestId, "facts.requestId", IDENTIFIER, 256),
    nonce: text(factsRoot.nonce, "facts.nonce", NONCE, 256),
    issuedAt: date(factsRoot.issuedAt, "facts.issuedAt"),
    engineeringExecutionJobId: uuid(factsRoot.engineeringExecutionJobId, "facts.engineeringExecutionJobId"),
    executionRunId: uuid(factsRoot.executionRunId, "facts.executionRunId"),
    writerLeaseId: text(factsRoot.writerLeaseId, "facts.writerLeaseId", IDENTIFIER, 128),
    writerEpoch: positive(factsRoot.writerEpoch, "facts.writerEpoch"),
    writerFencingToken: positive(factsRoot.writerFencingToken, "facts.writerFencingToken"),
    writerLeaseDigest: text(factsRoot.writerLeaseDigest, "facts.writerLeaseDigest", SHA256, 64).toLowerCase(),
    expectedHead: text(factsRoot.expectedHead, "facts.expectedHead", COMMIT, 64).toLowerCase(),
    terminalProofDigest: text(factsRoot.terminalProofDigest, "facts.terminalProofDigest", SHA256, 64).toLowerCase(),
    terminalStatus: enumValue(factsRoot.terminalStatus, "facts.terminalStatus", ["completed"] as const),
    terminalChangedPathsDigest: text(factsRoot.terminalChangedPathsDigest, "facts.terminalChangedPathsDigest", SHA256, 64).toLowerCase(),
    terminalWorkspaceObservationDigest: text(factsRoot.terminalWorkspaceObservationDigest, "facts.terminalWorkspaceObservationDigest", SHA256, 64).toLowerCase(),
    sourceStatus,
  };
  if (facts.statusDigest !== writerLeaseNoChangeObservationStatusDigest(facts.sourceStatus)
    || facts.head !== facts.expectedHead || facts.sourceStatus.changedPaths.length !== 0
    || facts.sourceStatus.untrackedPaths.length !== 0 || facts.sourceStatus.untrackedState !== "NONE"
    || facts.sourceStatus.indexState !== "EMPTY" || facts.sourceStatus.worktreeState !== "CLEAN"
    || facts.sourceStatus.submoduleState !== "CLEAN") return invalid("facts.no_change_claim_mismatch");
  return {
    requestVersion: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION,
    purpose: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE,
    facts,
    signature: text(root.signature, "signature", SIGNATURE, 128),
  };
}

export function writerLeaseNoChangeObservationV1Path(goalId: string): string {
  return `${WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PATH_PREFIX}${uuid(goalId, "goalId")}${WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PATH_SUFFIX}`;
}

export function canonicalWriterLeaseNoChangeObservationV1Bytes(value: WriterLeaseNoChangeObservationV1Facts): Uint8Array {
  const facts = parseWriterLeaseNoChangeObservationV1({
    requestVersion: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION,
    purpose: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE,
    facts: value,
    signature: "A".repeat(86),
  }).facts;
  const status = facts.sourceStatus;
  const fields: Array<readonly [string, string]> = [
    ["request_version", String(WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_VERSION)],
    ["purpose", WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE],
    ["organization_id", facts.organizationId], ["workspace_id", facts.workspaceId], ["session_id", facts.sessionId], ["device_id", facts.deviceId],
    ["intent_id", facts.intentId], ["repository_id", facts.repositoryId], ["goal_id", facts.goalId], ["goal_version_id", facts.goalVersionId],
    ["repository_binding_id", facts.repositoryBindingId], ["branch", facts.branch], ["head", facts.head], ["status_digest", facts.statusDigest],
    ["worktree_path_digest", facts.worktreeIdentity.pathDigest], ["worktree_device", facts.worktreeIdentity.device],
    ["worktree_inode", facts.worktreeIdentity.inode], ["worktree_location_revision", String(facts.worktreeIdentity.locationRevision)],
    ["request_id", facts.requestId], ["nonce", facts.nonce], ["issued_at", facts.issuedAt],
    ["engineering_execution_job_id", facts.engineeringExecutionJobId], ["execution_run_id", facts.executionRunId],
    ["writer_lease_id", facts.writerLeaseId], ["writer_epoch", String(facts.writerEpoch)],
    ["writer_fencing_token", String(facts.writerFencingToken)], ["writer_lease_digest", facts.writerLeaseDigest],
    ["expected_head", facts.expectedHead], ["terminal_proof_digest", facts.terminalProofDigest],
    ["terminal_status", facts.terminalStatus], ["terminal_changed_paths_digest", facts.terminalChangedPathsDigest],
    ["terminal_workspace_observation_digest", facts.terminalWorkspaceObservationDigest],
    ["status_policy_version", status.policyVersion], ["git_status_output_digest", status.gitStatusOutputDigest],
    ["index_state", status.indexState], ["worktree_state", status.worktreeState],
    ["changed_paths", JSON.stringify(status.changedPaths)], ["changed_paths_digest", status.changedPathsDigest],
    ["generated_metadata_paths", JSON.stringify(status.generatedMetadataPaths)], ["generated_metadata_paths_digest", status.generatedMetadataPathsDigest],
    ["untracked_state", status.untrackedState], ["untracked_paths", JSON.stringify(status.untrackedPaths)], ["untracked_paths_digest", status.untrackedPathsDigest],
    ["ignored_paths", JSON.stringify(status.ignoredPaths)], ["ignored_paths_digest", status.ignoredPathsDigest],
    ["submodule_state", status.submoduleState], ["submodule_status_digest", status.submoduleStatusDigest],
    ["http_method", "POST"], ["request_path", writerLeaseNoChangeObservationV1Path(facts.goalId)],
  ];
  return canonicalBytesWithHeader(WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_DOMAIN, fields);
}

export function writerLeaseNoChangeObservationV1EnvelopeDigest(value: WriterLeaseNoChangeObservationV1Envelope): string {
  const parsed = parseWriterLeaseNoChangeObservationV1(value);
  return createHash("sha256").update(canonicalWriterLeaseNoChangeObservationV1Bytes(parsed.facts)).update(parsed.signature).digest("hex");
}
