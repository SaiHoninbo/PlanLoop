import { orphanDispositionRepositoryBaselineDigestV1 } from "@planloop/shared-contracts";

/**
 * Evidence-only contract for deciding whether an unrecoverable execution can
 * be recorded as orphaned. This module never writes Cloud authority, changes a
 * Job, releases a Lease, or grants a successor Lease.
 *
 * Supervisor signatures and Cloud readbacks must be verified by their trusted
 * adapters before calling evaluateOrphanDispositionV1. The evaluator is a
 * deterministic policy check, not an attestation verifier.
 */

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export interface ExecutorProcessIdentityV1 {
  readonly contractVersion: 1;
  readonly pid: number;
  readonly processGroupId: number;
  /** Opaque digest of the OS process start identity; never just the PID. */
  readonly processStartIdentityDigest: string;
  /** Opaque digest of the Supervisor's process-group generation identity. */
  readonly processGroupIdentityDigest: string;
  readonly hostBootId: string;
  readonly supervisorId: string;
  readonly attestationDigest: string;
  readonly observedAt: string;
}

export interface PersistedExecutorIdentityEvidenceV1 {
  readonly contractVersion: 1;
  readonly phase: "STARTING" | "IDENTITY_RECORDED";
  readonly goalId: string;
  readonly jobId: string;
  readonly intentId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly repositoryBindingId: string;
  readonly repositoryId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly executorId: string;
  readonly authorityRevision: number;
  readonly leaseEpoch: number;
  readonly fencingToken: number;
  readonly supervisorId: string;
  readonly hostBootId: string;
  readonly scopeDigest: string;
  readonly allowedPathsDigest: string;
  readonly workspace: {
    readonly pathDigest: string;
    readonly device: string;
    readonly inode: string;
    readonly canonicalRemoteDigest: string;
    readonly branch: string;
    readonly baselineHead: string;
    readonly baselineStatusDigest: string;
  };
  readonly process?: ExecutorProcessIdentityV1;
  readonly recordedAt: string;
}

export interface ExecutorEvidenceCapturePort {
  /** Persist STARTING before the App Server process is created. */
  recordStarting(): Promise<void>;
  /** Persist the Supervisor-provided identity before thread/start is sent. */
  recordProcessIdentity(identity: ExecutorProcessIdentityV1): Promise<void>;
}

export type ExecutorEvidencePolicyV1 =
  | { readonly mode: "CAPTURE_REQUIRED"; readonly capture: ExecutorEvidenceCapturePort }
  | { readonly mode: "UNAVAILABLE"; readonly reasonCode: "SUPERVISOR_ADAPTER_NOT_CONNECTED" | "LEGACY_CALLER" };

export interface ExecutorEvidenceCheckpoint {
  readonly checkpointVersion: 1 | 2;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly updatedAt: string;
  readonly executorEvidence?: PersistedExecutorIdentityEvidenceV1 | null;
}

export interface ExecutorEvidenceCheckpointStore<T extends ExecutorEvidenceCheckpoint = ExecutorEvidenceCheckpoint> {
  read(): Promise<T | null>;
  write(checkpoint: T): Promise<void>;
}

export function validateExecutorProcessIdentityV1(value: unknown): asserts value is ExecutorProcessIdentityV1 {
  if (!isRecord(value) || value.contractVersion !== 1
    || !positiveInteger(value.pid) || !positiveInteger(value.processGroupId)
    || !matches(value.processStartIdentityDigest, SHA256)
    || !matches(value.processGroupIdentityDigest, SHA256)
    || !nonEmpty(value.hostBootId) || !nonEmpty(value.supervisorId)
    || !matches(value.attestationDigest, SHA256)
    || !timestamp(value.observedAt)) {
    throw new Error("INVALID_EXECUTOR_PROCESS_IDENTITY");
  }
}

export function validatePersistedExecutorIdentityEvidenceV1(value: unknown): asserts value is PersistedExecutorIdentityEvidenceV1 {
  if (!isRecord(value) || value.contractVersion !== 1
    || (value.phase !== "STARTING" && value.phase !== "IDENTITY_RECORDED")
    || !IDENTIFIER.test(String(value.goalId)) || !IDENTIFIER.test(String(value.jobId))
    || !IDENTIFIER.test(String(value.intentId)) || !IDENTIFIER.test(String(value.executionRunId))
    || !IDENTIFIER.test(String(value.writerLeaseId)) || !IDENTIFIER.test(String(value.repositoryBindingId))
    || !IDENTIFIER.test(String(value.repositoryId)) || !IDENTIFIER.test(String(value.deviceId))
    || !IDENTIFIER.test(String(value.sessionId)) || !IDENTIFIER.test(String(value.executorId))
    || !positiveInteger(value.authorityRevision) || !positiveInteger(value.leaseEpoch)
    || !positiveInteger(value.fencingToken) || !nonEmpty(value.supervisorId)
    || !nonEmpty(value.hostBootId) || !matches(value.scopeDigest, SHA256)
    || !matches(value.allowedPathsDigest, SHA256) || !timestamp(value.recordedAt)
    || !isRecord(value.workspace)) {
    throw new Error("INVALID_PERSISTED_EXECUTOR_IDENTITY");
  }
  const workspace = value.workspace;
  if (!matches(workspace.pathDigest, SHA256) || !nonEmpty(workspace.device) || !nonEmpty(workspace.inode)
    || !matches(workspace.canonicalRemoteDigest, SHA256) || !nonEmpty(workspace.branch)
    || !matches(workspace.baselineHead, HEAD) || !matches(workspace.baselineStatusDigest, SHA256)) {
    throw new Error("INVALID_PERSISTED_EXECUTOR_WORKSPACE_IDENTITY");
  }
  if (value.phase === "STARTING") {
    if (Object.prototype.hasOwnProperty.call(value, "process")) throw new Error("STARTING_EXECUTOR_EVIDENCE_HAS_PROCESS");
    return;
  }
  validateExecutorProcessIdentityV1(value.process);
  const process = value.process as ExecutorProcessIdentityV1;
  if (process.supervisorId !== value.supervisorId || process.hostBootId !== value.hostBootId) {
    throw new Error("EXECUTOR_PROCESS_IDENTITY_BINDING_MISMATCH");
  }
}

export async function persistExecutorIdentityStarting<T extends ExecutorEvidenceCheckpoint>(
  store: ExecutorEvidenceCheckpointStore<T>,
  evidence: PersistedExecutorIdentityEvidenceV1,
): Promise<void> {
  validatePersistedExecutorIdentityEvidenceV1(evidence);
  if (evidence.phase !== "STARTING") throw new Error("EXECUTOR_EVIDENCE_STARTING_PHASE_REQUIRED");
  const checkpoint = await store.read();
  if (!checkpoint) throw new Error("EXECUTOR_EVIDENCE_CHECKPOINT_MISSING");
  assertCheckpointIdentity(checkpoint, evidence);
  const previous = checkpoint.executorEvidence;
  if (previous) {
    if (sameExecutionIdentity(previous, evidence) && sameJson(previous, evidence)) return;
    throw new Error("EXECUTOR_EVIDENCE_ACTIVE_RECORD_CONFLICT");
  }
  await store.write({
    ...checkpoint,
    checkpointVersion: 2,
    executorEvidence: evidence,
    updatedAt: evidence.recordedAt,
  } as T);
}

export async function persistExecutorProcessIdentity<T extends ExecutorEvidenceCheckpoint>(
  store: ExecutorEvidenceCheckpointStore<T>,
  evidence: PersistedExecutorIdentityEvidenceV1,
): Promise<void> {
  validatePersistedExecutorIdentityEvidenceV1(evidence);
  if (evidence.phase !== "IDENTITY_RECORDED") throw new Error("EXECUTOR_EVIDENCE_PROCESS_PHASE_REQUIRED");
  const checkpoint = await store.read();
  if (!checkpoint) throw new Error("EXECUTOR_EVIDENCE_CHECKPOINT_MISSING");
  assertCheckpointIdentity(checkpoint, evidence);
  const previous = checkpoint.executorEvidence;
  if (previous?.phase === "IDENTITY_RECORDED" && sameJson(previous, evidence)) return;
  if (!previous || previous.phase !== "STARTING" || !sameExecutionIdentity(previous, evidence)) {
    throw new Error("EXECUTOR_EVIDENCE_STARTING_RECORD_MISSING");
  }
  await store.write({
    ...checkpoint,
    checkpointVersion: 2,
    executorEvidence: evidence,
    updatedAt: evidence.recordedAt,
  } as T);
}

/** Build the existing-checkpoint capture port used by the managed Codex host. */
export function createCheckpointExecutorEvidenceCapture<T extends ExecutorEvidenceCheckpoint>(
  store: ExecutorEvidenceCheckpointStore<T>,
  startingEvidence: PersistedExecutorIdentityEvidenceV1,
): ExecutorEvidenceCapturePort {
  validatePersistedExecutorIdentityEvidenceV1(startingEvidence);
  if (startingEvidence.phase !== "STARTING") throw new Error("EXECUTOR_EVIDENCE_STARTING_PHASE_REQUIRED");
  return Object.freeze({
    recordStarting: () => persistExecutorIdentityStarting(store, startingEvidence),
    recordProcessIdentity: async (identity: ExecutorProcessIdentityV1) => {
      validateExecutorProcessIdentityV1(identity);
      if (identity.supervisorId !== startingEvidence.supervisorId || identity.hostBootId !== startingEvidence.hostBootId) {
        throw new Error("EXECUTOR_PROCESS_IDENTITY_BINDING_MISMATCH");
      }
      await persistExecutorProcessIdentity(store, {
        ...startingEvidence,
        phase: "IDENTITY_RECORDED",
        process: identity,
        recordedAt: identity.observedAt,
      });
    },
  });
}

export type OrphanDispositionVerdictStatus = "ELIGIBLE_FOR_DISPOSITION" | "INELIGIBLE" | "NOT_PROVEN";

export interface OrphanDispositionVerdictV1 {
  readonly status: OrphanDispositionVerdictStatus;
  readonly reasonCode: string;
}

export interface OrphanDispositionJobObservationV1 {
  readonly jobId: string;
  readonly intentId: string;
  readonly goalId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly repositoryBindingId: string;
  readonly repositoryBaselineDigest: string;
  readonly status: "RUNNING" | "COMPLETED" | "FAILED" | "INTERRUPTED" | "CANCELLED";
  readonly terminalEvidenceSource: "NONE" | "CODEX_TURN" | "ORPHAN_DISPOSITION";
  readonly dispositionState: "NONE" | "IN_PROGRESS" | "APPLIED";
}

export interface OrphanDispositionSupervisorObservationV1 {
  readonly contractVersion: 1;
  readonly attestationDigest: string | null;
  readonly attestationKeyId: string;
  readonly attestationSignature: string;
  readonly observedAt: string;
  readonly supervisorId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly hostBootId: string;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly repositoryBindingId: string;
  readonly repositoryBaselineDigest: string;
  readonly processState: "ALIVE" | "ABSENT" | "PID_REUSED" | "HOST_REBOOTED" | "UNKNOWN";
  readonly pid: number;
  readonly processGroupId: number;
  readonly processGroupIdentityDigest: string;
  readonly observedProcessStartIdentityDigest: string | null;
  readonly processGroupState: "ACTIVE" | "EMPTY" | "UNKNOWN";
  readonly workspace: {
    readonly pathDigest: string;
    readonly device: string;
    readonly inode: string;
    readonly writeCapability: "AVAILABLE" | "REVOKED" | "UNKNOWN";
    readonly writeRevocationDigest: string | null;
    readonly enumerationComplete: boolean;
    readonly activeWriterProcessCount: number | null;
    readonly snapshotDigest: string | null;
    readonly durablePreservationDigest: string | null;
  };
}

const VERIFIED_SUPERVISOR_OBSERVATION: unique symbol = Symbol("verifiedSupervisorObservation");
export type VerifiedOrphanDispositionSupervisorObservationV1 = OrphanDispositionSupervisorObservationV1 & {
  readonly [VERIFIED_SUPERVISOR_OBSERVATION]: true;
};
export type OrphanDispositionSupervisorSignatureVerifier = (observation: OrphanDispositionSupervisorObservationV1) => boolean;

/** The verifier must validate the signature against the registered device/Supervisor key. */
export function verifyOrphanDispositionSupervisorObservationV1(
  observation: OrphanDispositionSupervisorObservationV1,
  verifySignature: OrphanDispositionSupervisorSignatureVerifier,
): VerifiedOrphanDispositionSupervisorObservationV1 | null {
  if (!isRecord(observation) || observation.contractVersion !== 1
    || !matches(observation.attestationDigest, SHA256) || !nonEmpty(observation.attestationKeyId)
    || !matches(observation.repositoryBaselineDigest, SHA256)
    || !nonEmpty(observation.attestationSignature) || typeof verifySignature !== "function") return null;
  let verified = false;
  try { verified = verifySignature(observation); } catch { return null; }
  if (!verified) return null;
  return Object.freeze({ ...observation, [VERIFIED_SUPERVISOR_OBSERVATION]: true }) as VerifiedOrphanDispositionSupervisorObservationV1;
}

export interface OrphanDispositionLeaseCustodyV1 {
  readonly observedAt: string;
  readonly readStatus: "FRESH" | "STALE" | "UNAVAILABLE";
  readonly status: "ACTIVE" | "EXPIRED" | "FENCED" | "NOT_FOUND";
  readonly writerAuthority: "ACTIVE" | "RELEASED" | "UNPROVEN";
  readonly jobId: string;
  readonly executionRunId: string;
  readonly leaseId: string;
  readonly repositoryBindingId: string;
  readonly sessionId: string;
  readonly scopeDigest: string;
  readonly allowedPathsDigest: string;
  readonly ownerDeviceId: string;
  readonly epoch: number;
  readonly fencingToken: number;
  readonly currentEpoch: number | null;
  readonly currentFencingToken: number | null;
  readonly otherActiveWriterCount: number | null;
}

export interface OrphanDispositionRepositoryBaselineV1 {
  readonly observedAt: string;
  readonly readStatus: "FRESH" | "STALE" | "UNAVAILABLE";
  readonly repositoryBindingId: string;
  readonly repositoryId: string;
  readonly canonicalRemoteDigest: string;
  readonly branch: string;
  readonly head: string;
  readonly statusDigest: string;
}

export interface EvaluateOrphanDispositionInputV1 {
  readonly now: string;
  readonly maxObservationAgeMs?: number;
  readonly saved: PersistedExecutorIdentityEvidenceV1 | null;
  readonly job: OrphanDispositionJobObservationV1;
  readonly supervisor: VerifiedOrphanDispositionSupervisorObservationV1 | null;
  readonly leaseCustody: OrphanDispositionLeaseCustodyV1 | null;
  readonly repositoryBaseline: OrphanDispositionRepositoryBaselineV1 | null;
}

/** Pure, read-only eligibility classification. It never applies a disposition. */
export function evaluateOrphanDispositionV1(input: EvaluateOrphanDispositionInputV1): OrphanDispositionVerdictV1 {
  try {
    return evaluateOrphanDispositionV1Unchecked(input);
  } catch {
    return verdict("NOT_PROVEN", "EVIDENCE_SHAPE_INVALID");
  }
}

function evaluateOrphanDispositionV1Unchecked(input: EvaluateOrphanDispositionInputV1): OrphanDispositionVerdictV1 {
  if (!timestamp(input.now)) return verdict("NOT_PROVEN", "EVALUATION_CLOCK_INVALID");
  const now = Date.parse(input.now);
  const maxAge = input.maxObservationAgeMs ?? 60_000;
  if (!Number.isSafeInteger(maxAge) || maxAge < 1_000 || maxAge > 15 * 60_000) return verdict("NOT_PROVEN", "OBSERVATION_AGE_POLICY_INVALID");
  if (!input.saved) return verdict("NOT_PROVEN", "EXECUTOR_IDENTITY_NOT_PERSISTED");
  try { validatePersistedExecutorIdentityEvidenceV1(input.saved); } catch { return verdict("NOT_PROVEN", "EXECUTOR_IDENTITY_INVALID"); }
  const saved = input.saved;
  if (saved.phase !== "IDENTITY_RECORDED" || !saved.process) return verdict("NOT_PROVEN", "PROCESS_IDENTITY_NOT_PERSISTED");

  const job = input.job;
  if (!sameJobIdentity(saved, job)) return verdict("INELIGIBLE", "JOB_RUN_LEASE_IDENTITY_MISMATCH");
  if (job.terminalEvidenceSource !== "NONE" || job.status !== "RUNNING") return verdict("INELIGIBLE", "JOB_ALREADY_TERMINAL_OR_NOT_RUNNING");
  if (job.dispositionState === "APPLIED") return verdict("INELIGIBLE", "ORPHAN_DISPOSITION_ALREADY_APPLIED");
  if (job.dispositionState === "IN_PROGRESS") return verdict("NOT_PROVEN", "ORPHAN_DISPOSITION_IN_PROGRESS");

  const supervisor = input.supervisor;
  if (!supervisor) return verdict("NOT_PROVEN", "SUPERVISOR_OBSERVATION_UNAVAILABLE");
  if (supervisor[VERIFIED_SUPERVISOR_OBSERVATION] !== true) return verdict("NOT_PROVEN", "SUPERVISOR_ATTESTATION_UNVERIFIED");
  if (!fresh(supervisor.observedAt, now, maxAge)) return verdict("NOT_PROVEN", "SUPERVISOR_OBSERVATION_STALE");
  if (supervisor.jobId !== saved.jobId || supervisor.executionRunId !== saved.executionRunId
    || supervisor.writerLeaseId !== saved.writerLeaseId || supervisor.repositoryBindingId !== saved.repositoryBindingId
    || supervisor.deviceId !== saved.deviceId || supervisor.sessionId !== saved.sessionId
    || supervisor.pid !== saved.process.pid || supervisor.processGroupId !== saved.process.processGroupId
    || supervisor.processGroupIdentityDigest !== saved.process.processGroupIdentityDigest
    || supervisor.supervisorId !== saved.supervisorId) return verdict("INELIGIBLE", "SUPERVISOR_IDENTITY_MISMATCH");
  if (!matchesWorkspace(supervisor.workspace, saved.workspace)) return verdict("INELIGIBLE", "SUPERVISOR_WORKSPACE_IDENTITY_MISMATCH");
  if (supervisor.processState === "ALIVE" || supervisor.processGroupState === "ACTIVE") return verdict("INELIGIBLE", "EXECUTOR_OR_DESCENDANT_STILL_ALIVE");
  if (supervisor.processState === "UNKNOWN" || supervisor.processGroupState === "UNKNOWN") return verdict("NOT_PROVEN", "EXECUTOR_PROCESS_TREE_STATE_UNKNOWN");
  if (supervisor.processState === "HOST_REBOOTED" && supervisor.hostBootId === saved.hostBootId) return verdict("INELIGIBLE", "HOST_BOOT_ID_DID_NOT_CHANGE");
  if (supervisor.processState !== "HOST_REBOOTED" && supervisor.hostBootId !== saved.hostBootId) return verdict("INELIGIBLE", "UNATTESTED_HOST_BOOT_CHANGE");
  if (supervisor.processState === "ABSENT" && supervisor.observedProcessStartIdentityDigest !== null) return verdict("NOT_PROVEN", "ABSENT_PROCESS_HAS_CONTRADICTORY_START_IDENTITY");
  if (supervisor.processState === "PID_REUSED"
    && (!matches(supervisor.observedProcessStartIdentityDigest, SHA256)
      || supervisor.observedProcessStartIdentityDigest === saved.process.processStartIdentityDigest)) {
    return verdict("NOT_PROVEN", "PID_REUSE_NOT_DISTINGUISHED");
  }
  if (supervisor.processState !== "ABSENT" && supervisor.processState !== "PID_REUSED" && supervisor.processState !== "HOST_REBOOTED") {
    return verdict("NOT_PROVEN", "PROCESS_DEATH_NOT_PROVEN");
  }
  if (supervisor.workspace.writeCapability === "AVAILABLE") return verdict("INELIGIBLE", "WORKSPACE_WRITE_CAPABILITY_REMAINS");
  if (supervisor.workspace.writeCapability !== "REVOKED" || !matches(supervisor.workspace.writeRevocationDigest, SHA256)) {
    return verdict("NOT_PROVEN", "WORKSPACE_WRITE_CAPABILITY_REVOCATION_UNPROVEN");
  }
  if (!supervisor.workspace.enumerationComplete || supervisor.workspace.activeWriterProcessCount === null) {
    return verdict("NOT_PROVEN", "WORKSPACE_WRITER_ENUMERATION_INCOMPLETE");
  }
  if (supervisor.workspace.activeWriterProcessCount > 0) return verdict("INELIGIBLE", "OTHER_WORKTREE_WRITER_ACTIVE");
  if (supervisor.workspace.activeWriterProcessCount < 0) return verdict("NOT_PROVEN", "WORKSPACE_WRITER_COUNT_INVALID");
  if (!matches(supervisor.workspace.snapshotDigest, SHA256)
    || !matches(supervisor.workspace.durablePreservationDigest, SHA256)) return verdict("NOT_PROVEN", "WORKSPACE_SNAPSHOT_NOT_PRESERVED");
  if (supervisor.workspace.snapshotDigest !== supervisor.workspace.durablePreservationDigest) {
    return verdict("INELIGIBLE", "WORKSPACE_SNAPSHOT_PRESERVATION_MISMATCH");
  }

  const custody = input.leaseCustody;
  if (!custody || custody.readStatus !== "FRESH" || !fresh(custody.observedAt, now, maxAge)) return verdict("NOT_PROVEN", "CLOUD_CUSTODY_READBACK_NOT_FRESH");
  if (custody.jobId !== saved.jobId || custody.executionRunId !== saved.executionRunId
    || custody.leaseId !== saved.writerLeaseId || custody.repositoryBindingId !== saved.repositoryBindingId
    || custody.ownerDeviceId !== saved.deviceId || custody.sessionId !== saved.sessionId || custody.scopeDigest !== saved.scopeDigest
    || custody.allowedPathsDigest !== saved.allowedPathsDigest || custody.epoch !== saved.leaseEpoch
    || custody.fencingToken !== saved.fencingToken) return verdict("INELIGIBLE", "CLOUD_LEASE_IDENTITY_MISMATCH");
  if (custody.status === "ACTIVE" || custody.otherActiveWriterCount !== null && custody.otherActiveWriterCount > 0) {
    return verdict("INELIGIBLE", "ACTIVE_CLOUD_WRITER_REMAINS");
  }
  if (custody.status !== "FENCED" || custody.writerAuthority !== "RELEASED"
    || custody.currentEpoch === null || custody.currentFencingToken === null
    || custody.currentEpoch <= custody.epoch || custody.currentFencingToken <= custody.fencingToken) {
    return verdict("NOT_PROVEN", "LEASE_NOT_FRESHLY_FENCED");
  }
  if (custody.otherActiveWriterCount !== 0) return verdict("NOT_PROVEN", "OTHER_CLOUD_WRITERS_UNENUMERATED");

  const baseline = input.repositoryBaseline;
  if (!baseline || baseline.readStatus !== "FRESH" || !fresh(baseline.observedAt, now, maxAge)) {
    return verdict("NOT_PROVEN", "REPOSITORY_BASELINE_NOT_FRESH");
  }
  if (baseline.repositoryBindingId !== saved.repositoryBindingId || baseline.repositoryId !== saved.repositoryId
    || baseline.canonicalRemoteDigest !== saved.workspace.canonicalRemoteDigest || baseline.branch !== saved.workspace.branch) {
    return verdict("INELIGIBLE", "REPOSITORY_BASELINE_IDENTITY_MISMATCH");
  }
  const baselineIdentity = {
    observedAt: baseline.observedAt,
    repositoryBindingId: baseline.repositoryBindingId,
    repositoryId: baseline.repositoryId,
    canonicalRemoteDigest: baseline.canonicalRemoteDigest,
    branch: baseline.branch,
    head: baseline.head,
    statusDigest: baseline.statusDigest,
  };
  const baselineDigest = orphanDispositionRepositoryBaselineDigestV1(baselineIdentity);
  if (!matches(job.repositoryBaselineDigest, SHA256) || job.repositoryBaselineDigest !== baselineDigest) {
    return verdict("INELIGIBLE", "JOB_REPOSITORY_BASELINE_MISMATCH");
  }
  if (supervisor.repositoryBaselineDigest !== baselineDigest) {
    return verdict("INELIGIBLE", "SUPERVISOR_REPOSITORY_BASELINE_MISMATCH");
  }
  if (!matches(baseline.head, HEAD) || !matches(baseline.statusDigest, SHA256)) return verdict("NOT_PROVEN", "REPOSITORY_BASELINE_INVALID");

  return verdict("ELIGIBLE_FOR_DISPOSITION", "ALL_REQUIRED_EVIDENCE_VERIFIED");
}

function assertCheckpointIdentity(checkpoint: ExecutorEvidenceCheckpoint, evidence: PersistedExecutorIdentityEvidenceV1): void {
  if (checkpoint.goalId !== evidence.goalId || checkpoint.repositoryId !== evidence.repositoryId) {
    throw new Error("EXECUTOR_EVIDENCE_CHECKPOINT_IDENTITY_MISMATCH");
  }
}

function sameExecutionIdentity(left: PersistedExecutorIdentityEvidenceV1, right: PersistedExecutorIdentityEvidenceV1): boolean {
  return left.jobId === right.jobId && left.intentId === right.intentId && left.goalId === right.goalId
    && left.executionRunId === right.executionRunId && left.writerLeaseId === right.writerLeaseId
    && left.repositoryBindingId === right.repositoryBindingId && left.repositoryId === right.repositoryId
    && left.deviceId === right.deviceId && left.sessionId === right.sessionId && left.executorId === right.executorId
    && left.authorityRevision === right.authorityRevision && left.leaseEpoch === right.leaseEpoch
    && left.fencingToken === right.fencingToken && left.supervisorId === right.supervisorId
    && left.hostBootId === right.hostBootId && left.scopeDigest === right.scopeDigest
    && left.allowedPathsDigest === right.allowedPathsDigest && sameJson(left.workspace, right.workspace);
}

function sameJobIdentity(saved: PersistedExecutorIdentityEvidenceV1, job: OrphanDispositionJobObservationV1): boolean {
  return saved.jobId === job.jobId && saved.intentId === job.intentId && saved.goalId === job.goalId
    && saved.executionRunId === job.executionRunId && saved.writerLeaseId === job.writerLeaseId
    && saved.repositoryBindingId === job.repositoryBindingId;
}

function sameJson(left: unknown, right: unknown): boolean {
  return stableSerialize(left) === stableSerialize(right);
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (isRecord(value)) return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function matchesWorkspace(observed: OrphanDispositionSupervisorObservationV1["workspace"], saved: PersistedExecutorIdentityEvidenceV1["workspace"]): boolean {
  return observed.pathDigest === saved.pathDigest && observed.device === saved.device && observed.inode === saved.inode;
}

function fresh(value: string, now: number, maxAgeMs: number): boolean {
  if (!timestamp(value)) return false;
  const at = Date.parse(value);
  return at <= now && now - at <= maxAgeMs;
}

function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !TIMESTAMP.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && value.length <= 512;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function verdict(status: OrphanDispositionVerdictStatus, reasonCode: string): OrphanDispositionVerdictV1 {
  return { status, reasonCode };
}
