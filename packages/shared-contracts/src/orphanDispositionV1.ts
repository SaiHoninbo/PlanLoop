import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";

const DIGEST = /^[a-f0-9]{64}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export interface ExecutorProcessIdentityV1 {
  contractVersion: 1;
  pid: number;
  processGroupId: number;
  processStartIdentityDigest: string;
  processGroupIdentityDigest: string;
  hostBootId: string;
  supervisorId: string;
  attestationDigest: string;
  observedAt: string;
}

export interface PersistedExecutorIdentityEvidenceV1 {
  contractVersion: 1;
  phase: "IDENTITY_RECORDED";
  goalId: string;
  jobId: string;
  intentId: string;
  executionRunId: string;
  writerLeaseId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  sessionId: string;
  executorId: string;
  authorityRevision: number;
  leaseEpoch: number;
  fencingToken: number;
  supervisorId: string;
  hostBootId: string;
  scopeDigest: string;
  allowedPathsDigest: string;
  workspace: {
    pathDigest: string;
    device: string;
    inode: string;
    canonicalRemoteDigest: string;
    branch: string;
    baselineHead: string;
    baselineStatusDigest: string;
  };
  process: ExecutorProcessIdentityV1;
  recordedAt: string;
}

export interface OrphanDispositionSupervisorObservationV1 {
  contractVersion: 1;
  attestationDigest: string;
  attestationKeyId: string;
  attestationSignature: string;
  observedAt: string;
  supervisorId: string;
  deviceId: string;
  sessionId: string;
  hostBootId: string;
  jobId: string;
  executionRunId: string;
  writerLeaseId: string;
  repositoryBindingId: string;
  repositoryBaselineDigest: string;
  processState: "ALIVE" | "ABSENT" | "PID_REUSED" | "HOST_REBOOTED" | "UNKNOWN";
  pid: number;
  processGroupId: number;
  processGroupIdentityDigest: string;
  observedProcessStartIdentityDigest: string | null;
  processGroupState: "ACTIVE" | "EMPTY" | "UNKNOWN";
  workspace: {
    pathDigest: string;
    device: string;
    inode: string;
    writeCapability: "AVAILABLE" | "REVOKED" | "UNKNOWN";
    writeRevocationDigest: string | null;
    enumerationComplete: boolean;
    activeWriterProcessCount: number | null;
    snapshotDigest: string | null;
    durablePreservationDigest: string | null;
  };
}

export interface OrphanDispositionRepositoryBaselineV1 {
  observedAt: string;
  repositoryBindingId: string;
  repositoryId: string;
  canonicalRemoteDigest: string;
  branch: string;
  head: string;
  statusDigest: string;
}

export interface OrphanDispositionEvidenceV1 {
  contractVersion: 1;
  source: "PLANLOOP_ORPHAN_RUN_DISPOSITION";
  dispositionId: string;
  issuedAt: string;
  expiresAt: string;
  jobAuthority: { organizationId: string; workspaceId: string; goalVersionId: string; intentRevisionId: string };
  savedExecutorEvidence: PersistedExecutorIdentityEvidenceV1;
  supervisorObservation: OrphanDispositionSupervisorObservationV1;
  repositoryBaseline: OrphanDispositionRepositoryBaselineV1;
  deviceSignature: string;
}

export interface OrphanDispositionAppliedRecordV1 {
  contractVersion: 1;
  source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED";
  dispositionId: string;
  organizationId: string;
  workspaceId: string;
  intentId: string;
  intentRevisionId: string;
  goalId: string;
  goalVersionId: string;
  jobId: string;
  executionRunId: string;
  repositoryId: string;
  repositoryBindingId: string;
  deviceId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  currentEpoch: number;
  currentFencingToken: number;
  fenceRecoveryId: string;
  fenceEventDigest: string;
  dispositionDigest: string;
  appliedAt: string;
  evidence: OrphanDispositionEvidenceV1;
}

export type OrphanDispositionEvidenceDecisionV1 =
  | { state: "ELIGIBLE" }
  | { state: "INELIGIBLE"; reason: "PROCESS_OR_DESCENDANT_ALIVE" | "WORKSPACE_WRITER_REMAINS" | "WORKSPACE_IDENTITY_MISMATCH" }
  | { state: "NOT_PROVEN"; reason: "EVIDENCE_INVALID" | "CLOCK_INVALID" | "EVIDENCE_STALE" | "EVIDENCE_EXPIRED" | "PROCESS_STATE_UNKNOWN" | "WORKSPACE_REVOCATION_UNPROVEN" | "WORKSPACE_ENUMERATION_INCOMPLETE" | "WORKSPACE_SNAPSHOT_UNPRESERVED" | "BASELINE_STALE" };

const EXECUTOR_KEYS = ["contractVersion", "phase", "goalId", "jobId", "intentId", "executionRunId", "writerLeaseId", "repositoryBindingId", "repositoryId", "deviceId", "sessionId", "executorId", "authorityRevision", "leaseEpoch", "fencingToken", "supervisorId", "hostBootId", "scopeDigest", "allowedPathsDigest", "workspace", "process", "recordedAt"] as const;
const WORKSPACE_KEYS = ["pathDigest", "device", "inode", "canonicalRemoteDigest", "branch", "baselineHead", "baselineStatusDigest"] as const;
const PROCESS_KEYS = ["contractVersion", "pid", "processGroupId", "processStartIdentityDigest", "processGroupIdentityDigest", "hostBootId", "supervisorId", "attestationDigest", "observedAt"] as const;
const SUPERVISOR_KEYS = ["contractVersion", "attestationDigest", "attestationKeyId", "attestationSignature", "observedAt", "supervisorId", "deviceId", "sessionId", "hostBootId", "jobId", "executionRunId", "writerLeaseId", "repositoryBindingId", "repositoryBaselineDigest", "processState", "pid", "processGroupId", "processGroupIdentityDigest", "observedProcessStartIdentityDigest", "processGroupState", "workspace"] as const;
const SUPERVISOR_WORKSPACE_KEYS = ["pathDigest", "device", "inode", "writeCapability", "writeRevocationDigest", "enumerationComplete", "activeWriterProcessCount", "snapshotDigest", "durablePreservationDigest"] as const;
const BASELINE_KEYS = ["observedAt", "repositoryBindingId", "repositoryId", "canonicalRemoteDigest", "branch", "head", "statusDigest"] as const;
const EVIDENCE_KEYS = ["contractVersion", "source", "dispositionId", "issuedAt", "expiresAt", "jobAuthority", "savedExecutorEvidence", "supervisorObservation", "repositoryBaseline", "deviceSignature"] as const;
const APPLIED_KEYS = ["contractVersion", "source", "dispositionId", "organizationId", "workspaceId", "intentId", "intentRevisionId", "goalId", "goalVersionId", "jobId", "executionRunId", "repositoryId", "repositoryBindingId", "deviceId", "writerLeaseId", "writerEpoch", "writerFencingToken", "currentEpoch", "currentFencingToken", "fenceRecoveryId", "fenceEventDigest", "dispositionDigest", "appliedAt", "evidence"] as const;

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !allowed.has(key)) || keys.some(key => !Object.hasOwn(value, key))) {
    throw new Error(`${name} contains missing or unknown fields`);
  }
}

function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function timestamp(value: unknown, name: string): string {
  if (typeof value !== "string" || !TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value)) || new Date(Date.parse(value)).toISOString() !== value) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`${name} is invalid`);
  return value;
}

function text(value: unknown, name: string, max = 512): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || value !== value.trim()) throw new Error(`${name} is invalid`);
  return value;
}

function signature(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{80,128}$/u.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

export function parsePersistedExecutorIdentityEvidenceV1(value: unknown): PersistedExecutorIdentityEvidenceV1 {
  if (!isRecord(value)) throw new Error("executor evidence must be an object");
  exactKeys(value, EXECUTOR_KEYS, "executor evidence");
  if (value.contractVersion !== 1 || value.phase !== "IDENTITY_RECORDED") throw new Error("executor process identity is not recorded");
  if (!isRecord(value.workspace)) throw new Error("executor workspace is invalid");
  exactKeys(value.workspace, WORKSPACE_KEYS, "executor workspace");
  if (!isRecord(value.process)) throw new Error("executor process is invalid");
  exactKeys(value.process, PROCESS_KEYS, "executor process");
  const process: ExecutorProcessIdentityV1 = {
    contractVersion: 1,
    pid: positiveInteger(value.process.pid, "process.pid"),
    processGroupId: positiveInteger(value.process.processGroupId, "process.processGroupId"),
    processStartIdentityDigest: digest(value.process.processStartIdentityDigest, "process.processStartIdentityDigest"),
    processGroupIdentityDigest: digest(value.process.processGroupIdentityDigest, "process.processGroupIdentityDigest"),
    hostBootId: text(value.process.hostBootId, "process.hostBootId"),
    supervisorId: text(value.process.supervisorId, "process.supervisorId"),
    attestationDigest: digest(value.process.attestationDigest, "process.attestationDigest"),
    observedAt: timestamp(value.process.observedAt, "process.observedAt"),
  };
  const workspace = {
    pathDigest: digest(value.workspace.pathDigest, "workspace.pathDigest"), device: text(value.workspace.device, "workspace.device"),
    inode: text(value.workspace.inode, "workspace.inode"), canonicalRemoteDigest: digest(value.workspace.canonicalRemoteDigest, "workspace.canonicalRemoteDigest"),
    branch: text(value.workspace.branch, "workspace.branch"), baselineHead: text(value.workspace.baselineHead, "workspace.baselineHead"),
    baselineStatusDigest: digest(value.workspace.baselineStatusDigest, "workspace.baselineStatusDigest"),
  };
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(workspace.baselineHead)) throw new Error("workspace.baselineHead is invalid");
  const result: PersistedExecutorIdentityEvidenceV1 = {
    contractVersion: 1, phase: "IDENTITY_RECORDED",
    goalId: id(value.goalId, "goalId"), jobId: id(value.jobId, "jobId"), intentId: id(value.intentId, "intentId"),
    executionRunId: id(value.executionRunId, "executionRunId"), writerLeaseId: id(value.writerLeaseId, "writerLeaseId"),
    repositoryBindingId: id(value.repositoryBindingId, "repositoryBindingId"), repositoryId: id(value.repositoryId, "repositoryId"),
    deviceId: id(value.deviceId, "deviceId"), sessionId: id(value.sessionId, "sessionId"), executorId: id(value.executorId, "executorId"),
    authorityRevision: positiveInteger(value.authorityRevision, "authorityRevision"), leaseEpoch: positiveInteger(value.leaseEpoch, "leaseEpoch"),
    fencingToken: positiveInteger(value.fencingToken, "fencingToken"), supervisorId: text(value.supervisorId, "supervisorId"),
    hostBootId: text(value.hostBootId, "hostBootId"), scopeDigest: digest(value.scopeDigest, "scopeDigest"),
    allowedPathsDigest: digest(value.allowedPathsDigest, "allowedPathsDigest"), workspace, process,
    recordedAt: timestamp(value.recordedAt, "recordedAt"),
  };
  if (process.supervisorId !== result.supervisorId || process.hostBootId !== result.hostBootId) throw new Error("executor process identity mismatch");
  return Object.freeze(result);
}

export function parseOrphanDispositionSupervisorObservationV1(value: unknown): OrphanDispositionSupervisorObservationV1 {
  if (!isRecord(value)) throw new Error("supervisor observation must be an object");
  exactKeys(value, SUPERVISOR_KEYS, "supervisor observation");
  if (value.contractVersion !== 1 || !isRecord(value.workspace)) throw new Error("supervisor observation is invalid");
  exactKeys(value.workspace, SUPERVISOR_WORKSPACE_KEYS, "supervisor workspace");
  if (!["ALIVE", "ABSENT", "PID_REUSED", "HOST_REBOOTED", "UNKNOWN"].includes(String(value.processState))
    || !["ACTIVE", "EMPTY", "UNKNOWN"].includes(String(value.processGroupState))
    || !["AVAILABLE", "REVOKED", "UNKNOWN"].includes(String(value.workspace.writeCapability))) throw new Error("supervisor process state is invalid");
  const nullableDigest = (v: unknown, name: string) => v === null ? null : digest(v, name);
  const activeCount = value.workspace.activeWriterProcessCount;
  if (activeCount !== null && (!Number.isSafeInteger(activeCount) || (activeCount as number) < 0)) throw new Error("active writer count is invalid");
  if (typeof value.workspace.enumerationComplete !== "boolean") throw new Error("writer enumeration state is invalid");
  return Object.freeze({
    contractVersion: 1, attestationDigest: digest(value.attestationDigest, "attestationDigest"),
    attestationKeyId: id(value.attestationKeyId, "attestationKeyId"),
    attestationSignature: signature(value.attestationSignature, "attestationSignature"), observedAt: timestamp(value.observedAt, "observedAt"),
    supervisorId: text(value.supervisorId, "supervisorId"), deviceId: id(value.deviceId, "deviceId"), sessionId: id(value.sessionId, "sessionId"),
    hostBootId: text(value.hostBootId, "hostBootId"), jobId: id(value.jobId, "jobId"), executionRunId: id(value.executionRunId, "executionRunId"),
    writerLeaseId: id(value.writerLeaseId, "writerLeaseId"), repositoryBindingId: id(value.repositoryBindingId, "repositoryBindingId"),
    repositoryBaselineDigest: digest(value.repositoryBaselineDigest, "repositoryBaselineDigest"),
    processState: value.processState as OrphanDispositionSupervisorObservationV1["processState"],
    pid: positiveInteger(value.pid, "pid"), processGroupId: positiveInteger(value.processGroupId, "processGroupId"),
    processGroupIdentityDigest: digest(value.processGroupIdentityDigest, "processGroupIdentityDigest"),
    observedProcessStartIdentityDigest: nullableDigest(value.observedProcessStartIdentityDigest, "observedProcessStartIdentityDigest"),
    processGroupState: value.processGroupState as OrphanDispositionSupervisorObservationV1["processGroupState"],
    workspace: Object.freeze({
      pathDigest: digest(value.workspace.pathDigest, "workspace.pathDigest"), device: text(value.workspace.device, "workspace.device"),
      inode: text(value.workspace.inode, "workspace.inode"),
      writeCapability: value.workspace.writeCapability as OrphanDispositionSupervisorObservationV1["workspace"]["writeCapability"],
      writeRevocationDigest: nullableDigest(value.workspace.writeRevocationDigest, "writeRevocationDigest"),
      enumerationComplete: value.workspace.enumerationComplete as boolean,
      activeWriterProcessCount: activeCount as number | null,
      snapshotDigest: nullableDigest(value.workspace.snapshotDigest, "snapshotDigest"),
      durablePreservationDigest: nullableDigest(value.workspace.durablePreservationDigest, "durablePreservationDigest"),
    }),
  });
}

export function parseOrphanDispositionRepositoryBaselineV1(value: unknown): OrphanDispositionRepositoryBaselineV1 {
  if (!isRecord(value)) throw new Error("repository baseline must be an object");
  exactKeys(value, BASELINE_KEYS, "repository baseline");
  const head = text(value.head, "repositoryBaseline.head");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(head)) throw new Error("repository baseline head is invalid");
  return Object.freeze({ observedAt: timestamp(value.observedAt, "repositoryBaseline.observedAt"),
    repositoryBindingId: id(value.repositoryBindingId, "repositoryBindingId"), repositoryId: id(value.repositoryId, "repositoryId"),
    canonicalRemoteDigest: digest(value.canonicalRemoteDigest, "canonicalRemoteDigest"), branch: text(value.branch, "branch"),
    head, statusDigest: digest(value.statusDigest, "statusDigest") });
}

export function orphanDispositionRepositoryBaselineDigestV1(value: unknown): string {
  return sha256(parseOrphanDispositionRepositoryBaselineV1(value));
}

export function parseOrphanDispositionEvidenceV1(value: unknown): OrphanDispositionEvidenceV1 {
  if (!isRecord(value)) throw new Error("orphan disposition evidence must be an object");
  exactKeys(value, EVIDENCE_KEYS, "orphan disposition evidence");
  if (value.contractVersion !== 1 || value.source !== "PLANLOOP_ORPHAN_RUN_DISPOSITION") throw new Error("orphan disposition source is unsupported");
  if (!isRecord(value.jobAuthority)) throw new Error("jobAuthority must be an object");
  exactKeys(value.jobAuthority, ["organizationId", "workspaceId", "goalVersionId", "intentRevisionId"], "jobAuthority");
  const result: OrphanDispositionEvidenceV1 = Object.freeze({
    contractVersion: 1, source: "PLANLOOP_ORPHAN_RUN_DISPOSITION", dispositionId: id(value.dispositionId, "dispositionId"),
    issuedAt: timestamp(value.issuedAt, "issuedAt"), expiresAt: timestamp(value.expiresAt, "expiresAt"),
    jobAuthority: Object.freeze({ organizationId: id(value.jobAuthority.organizationId, "jobAuthority.organizationId"),
      workspaceId: id(value.jobAuthority.workspaceId, "jobAuthority.workspaceId"), goalVersionId: id(value.jobAuthority.goalVersionId, "jobAuthority.goalVersionId"),
      intentRevisionId: id(value.jobAuthority.intentRevisionId, "jobAuthority.intentRevisionId") }),
    savedExecutorEvidence: parsePersistedExecutorIdentityEvidenceV1(value.savedExecutorEvidence),
    supervisorObservation: parseOrphanDispositionSupervisorObservationV1(value.supervisorObservation),
    repositoryBaseline: parseOrphanDispositionRepositoryBaselineV1(value.repositoryBaseline),
    deviceSignature: signature(value.deviceSignature, "deviceSignature"),
  });
  const saved = result.savedExecutorEvidence;
  const supervisor = result.supervisorObservation;
  const baseline = result.repositoryBaseline;
  if (saved.supervisorId !== supervisor.supervisorId || saved.deviceId !== supervisor.deviceId || saved.sessionId !== supervisor.sessionId
    || saved.jobId !== supervisor.jobId || saved.executionRunId !== supervisor.executionRunId || saved.writerLeaseId !== supervisor.writerLeaseId
    || saved.repositoryBindingId !== supervisor.repositoryBindingId || saved.process.pid !== supervisor.pid
    || saved.process.processGroupId !== supervisor.processGroupId || saved.process.processGroupIdentityDigest !== supervisor.processGroupIdentityDigest
    || saved.workspace.pathDigest !== supervisor.workspace.pathDigest || saved.workspace.device !== supervisor.workspace.device
    || saved.workspace.inode !== supervisor.workspace.inode || saved.repositoryBindingId !== baseline.repositoryBindingId
    || saved.repositoryId !== baseline.repositoryId || saved.workspace.canonicalRemoteDigest !== baseline.canonicalRemoteDigest
    || saved.workspace.branch !== baseline.branch || supervisor.repositoryBaselineDigest !== orphanDispositionRepositoryBaselineDigestV1(baseline)
    || saved.process.observedAt > supervisor.observedAt
    || supervisor.observedAt > result.issuedAt || baseline.observedAt > result.issuedAt || result.issuedAt >= result.expiresAt
    || (supervisor.processState === "ABSENT" && supervisor.observedProcessStartIdentityDigest !== null)
    || (supervisor.processState === "PID_REUSED" && (!supervisor.observedProcessStartIdentityDigest
      || supervisor.observedProcessStartIdentityDigest === saved.process.processStartIdentityDigest))
    || (supervisor.processState === "HOST_REBOOTED" && supervisor.hostBootId === saved.hostBootId)
    || (supervisor.processState !== "HOST_REBOOTED" && supervisor.hostBootId !== saved.hostBootId)) {
    throw new Error("orphan disposition evidence identity or time ordering mismatch");
  }
  return result;
}

export function evaluateOrphanDispositionEvidenceV1(
  value: unknown,
  now: Date,
  maxObservationAgeMs = 60_000,
  maxEvidenceLifetimeMs = 120_000,
): OrphanDispositionEvidenceDecisionV1 {
  let evidence: OrphanDispositionEvidenceV1;
  try { evidence = parseOrphanDispositionEvidenceV1(value); }
  catch { return { state: "NOT_PROVEN", reason: "EVIDENCE_INVALID" }; }
  if (!Number.isFinite(now.getTime()) || !Number.isSafeInteger(maxObservationAgeMs) || maxObservationAgeMs < 1_000
    || !Number.isSafeInteger(maxEvidenceLifetimeMs) || maxEvidenceLifetimeMs < maxObservationAgeMs || maxEvidenceLifetimeMs > 10 * 60_000) {
    return { state: "NOT_PROVEN", reason: "CLOCK_INVALID" };
  }
  const nowMs = now.getTime();
  const issued = Date.parse(evidence.issuedAt);
  const expires = Date.parse(evidence.expiresAt);
  if (issued > nowMs) return { state: "NOT_PROVEN", reason: "CLOCK_INVALID" };
  if (nowMs - issued > maxObservationAgeMs) return { state: "NOT_PROVEN", reason: "EVIDENCE_STALE" };
  if (expires <= nowMs) return { state: "NOT_PROVEN", reason: "EVIDENCE_EXPIRED" };
  if (expires - issued > maxEvidenceLifetimeMs) return { state: "NOT_PROVEN", reason: "CLOCK_INVALID" };
  const supervisor = evidence.supervisorObservation;
  const baseline = evidence.repositoryBaseline;
  if (Date.parse(supervisor.observedAt) > nowMs || Date.parse(baseline.observedAt) > nowMs) return { state: "NOT_PROVEN", reason: "CLOCK_INVALID" };
  if (nowMs - Date.parse(supervisor.observedAt) > maxObservationAgeMs || nowMs - Date.parse(baseline.observedAt) > maxObservationAgeMs) {
    return { state: "NOT_PROVEN", reason: "BASELINE_STALE" };
  }
  if (supervisor.processState === "ALIVE" || supervisor.processGroupState === "ACTIVE") return { state: "INELIGIBLE", reason: "PROCESS_OR_DESCENDANT_ALIVE" };
  if (supervisor.processState === "UNKNOWN" || supervisor.processGroupState === "UNKNOWN") return { state: "NOT_PROVEN", reason: "PROCESS_STATE_UNKNOWN" };
  if (supervisor.processState !== "ABSENT" && supervisor.processState !== "PID_REUSED" && supervisor.processState !== "HOST_REBOOTED") {
    return { state: "NOT_PROVEN", reason: "PROCESS_STATE_UNKNOWN" };
  }
  if (supervisor.processGroupState !== "EMPTY") return { state: "NOT_PROVEN", reason: "PROCESS_STATE_UNKNOWN" };
  if (supervisor.workspace.writeCapability === "AVAILABLE") return { state: "INELIGIBLE", reason: "WORKSPACE_WRITER_REMAINS" };
  if (supervisor.workspace.writeCapability !== "REVOKED" || !supervisor.workspace.writeRevocationDigest) {
    return { state: "NOT_PROVEN", reason: "WORKSPACE_REVOCATION_UNPROVEN" };
  }
  if (!supervisor.workspace.enumerationComplete || supervisor.workspace.activeWriterProcessCount === null) {
    return { state: "NOT_PROVEN", reason: "WORKSPACE_ENUMERATION_INCOMPLETE" };
  }
  if (supervisor.workspace.activeWriterProcessCount > 0) return { state: "INELIGIBLE", reason: "WORKSPACE_WRITER_REMAINS" };
  if (supervisor.workspace.activeWriterProcessCount !== 0) return { state: "NOT_PROVEN", reason: "WORKSPACE_ENUMERATION_INCOMPLETE" };
  if (!supervisor.workspace.snapshotDigest || !supervisor.workspace.durablePreservationDigest
    || supervisor.workspace.snapshotDigest !== supervisor.workspace.durablePreservationDigest) {
    return { state: "NOT_PROVEN", reason: "WORKSPACE_SNAPSHOT_UNPRESERVED" };
  }
  const saved = evidence.savedExecutorEvidence;
  if (supervisor.processState !== "HOST_REBOOTED" && supervisor.hostBootId !== saved.hostBootId) {
    return { state: "INELIGIBLE", reason: "WORKSPACE_IDENTITY_MISMATCH" };
  }
  if (supervisor.repositoryBaselineDigest !== orphanDispositionRepositoryBaselineDigestV1(baseline)) return { state: "INELIGIBLE", reason: "WORKSPACE_IDENTITY_MISMATCH" };
  if (supervisor.processState === "HOST_REBOOTED" && supervisor.hostBootId === saved.hostBootId) {
    return { state: "INELIGIBLE", reason: "WORKSPACE_IDENTITY_MISMATCH" };
  }
  return { state: "ELIGIBLE" };
}

export function parseOrphanDispositionAppliedRecordV1(value: unknown): OrphanDispositionAppliedRecordV1 {
  if (!isRecord(value)) throw new Error("applied orphan disposition must be an object");
  exactKeys(value, APPLIED_KEYS, "applied orphan disposition");
  if (value.contractVersion !== 1 || value.source !== "PLANLOOP_ORPHAN_DISPOSITION_APPLIED") throw new Error("applied orphan disposition source is unsupported");
  const evidence = parseOrphanDispositionEvidenceV1(value.evidence);
  const record: OrphanDispositionAppliedRecordV1 = {
    contractVersion: 1, source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED", dispositionId: id(value.dispositionId, "dispositionId"),
    organizationId: id(value.organizationId, "organizationId"), workspaceId: id(value.workspaceId, "workspaceId"),
    intentId: id(value.intentId, "intentId"), intentRevisionId: id(value.intentRevisionId, "intentRevisionId"),
    goalId: id(value.goalId, "goalId"), goalVersionId: id(value.goalVersionId, "goalVersionId"), jobId: id(value.jobId, "jobId"),
    executionRunId: id(value.executionRunId, "executionRunId"), repositoryId: id(value.repositoryId, "repositoryId"),
    repositoryBindingId: id(value.repositoryBindingId, "repositoryBindingId"), deviceId: id(value.deviceId, "deviceId"),
    writerLeaseId: id(value.writerLeaseId, "writerLeaseId"), writerEpoch: positiveInteger(value.writerEpoch, "writerEpoch"),
    writerFencingToken: positiveInteger(value.writerFencingToken, "writerFencingToken"), currentEpoch: positiveInteger(value.currentEpoch, "currentEpoch"),
    currentFencingToken: positiveInteger(value.currentFencingToken, "currentFencingToken"), fenceRecoveryId: id(value.fenceRecoveryId, "fenceRecoveryId"),
    fenceEventDigest: digest(value.fenceEventDigest, "fenceEventDigest"), dispositionDigest: digest(value.dispositionDigest, "dispositionDigest"),
    appliedAt: timestamp(value.appliedAt, "appliedAt"), evidence,
  };
  const saved = evidence.savedExecutorEvidence;
  if (record.dispositionId !== evidence.dispositionId || record.organizationId !== evidence.jobAuthority.organizationId
    || record.workspaceId !== evidence.jobAuthority.workspaceId || record.intentId !== saved.intentId
    || record.intentRevisionId !== evidence.jobAuthority.intentRevisionId || record.goalId !== saved.goalId
    || record.goalVersionId !== evidence.jobAuthority.goalVersionId
    || record.jobId !== saved.jobId || record.executionRunId !== saved.executionRunId || record.repositoryId !== saved.repositoryId
    || record.repositoryBindingId !== saved.repositoryBindingId || record.deviceId !== saved.deviceId || record.writerLeaseId !== saved.writerLeaseId
    || record.writerEpoch !== saved.leaseEpoch || record.writerFencingToken !== saved.fencingToken
    || record.currentEpoch <= record.writerEpoch || record.currentFencingToken <= record.writerFencingToken
    || record.dispositionDigest !== orphanDispositionEvidenceDigestV1(evidence)) {
    throw new Error("applied orphan disposition identity or custody proof mismatch");
  }
  return Object.freeze(record);
}

export function canonicalOrphanDispositionEvidenceBytesV1(value: unknown): Uint8Array {
  const evidence = parseOrphanDispositionEvidenceV1(value);
  const { deviceSignature: _deviceSignature, ...signedPayload } = evidence;
  return Buffer.from(canonicalJson(signedPayload), "utf8");
}

export function canonicalOrphanDispositionSupervisorBytesV1(value: unknown): Uint8Array {
  const observation = parseOrphanDispositionSupervisorObservationV1(value);
  const { attestationDigest: _attestationDigest, attestationSignature: _attestationSignature, ...signedPayload } = observation;
  return Buffer.from(canonicalJson(signedPayload), "utf8");
}

export function orphanDispositionEvidenceDigestV1(value: unknown): string {
  return createHash("sha256").update(canonicalOrphanDispositionEvidenceBytesV1(value)).digest("hex");
}

export function orphanDispositionSupervisorDigestV1(value: unknown): string {
  return createHash("sha256").update(canonicalOrphanDispositionSupervisorBytesV1(value)).digest("hex");
}
