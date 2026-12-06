import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { orphanDispositionRepositoryBaselineDigestV1 } from "@planloop/shared-contracts";
import { FileContinuationCheckpointStore, type ContinuationCheckpoint } from "../src/continuationEngine.js";
import {
  createCheckpointExecutorEvidenceCapture,
  evaluateOrphanDispositionV1,
  verifyOrphanDispositionSupervisorObservationV1,
  type ExecutorEvidenceCheckpoint,
  type ExecutorEvidenceCheckpointStore,
  type ExecutorProcessIdentityV1,
  type OrphanDispositionJobObservationV1,
  type OrphanDispositionLeaseCustodyV1,
  type OrphanDispositionRepositoryBaselineV1,
  type OrphanDispositionSupervisorObservationV1,
  type PersistedExecutorIdentityEvidenceV1,
} from "../src/orphanDispositionEvidence.js";

const NOW = "2026-11-12T03:00:00.000Z";
const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const HEAD = "c".repeat(40);

const saved: PersistedExecutorIdentityEvidenceV1 = {
  contractVersion: 1,
  phase: "IDENTITY_RECORDED",
  goalId: "goal-1",
  jobId: "job-1",
  intentId: "intent-1",
  executionRunId: "run-1",
  writerLeaseId: "lease-1",
  repositoryBindingId: "binding-1",
  repositoryId: "repo-1",
  deviceId: "device-1",
  sessionId: "session-1",
  executorId: "executor-1",
  authorityRevision: 4,
  leaseEpoch: 2,
  fencingToken: 7,
  supervisorId: "supervisor-1",
  hostBootId: "boot-1",
  scopeDigest: DIGEST_A,
  allowedPathsDigest: DIGEST_B,
  workspace: {
    pathDigest: DIGEST_A,
    device: "100",
    inode: "200",
    canonicalRemoteDigest: DIGEST_B,
    branch: "goal/one",
    baselineHead: HEAD,
    baselineStatusDigest: DIGEST_A,
  },
  process: {
    contractVersion: 1,
    pid: 1234,
    processGroupId: 1234,
    processStartIdentityDigest: DIGEST_A,
    processGroupIdentityDigest: DIGEST_B,
    hostBootId: "boot-1",
    supervisorId: "supervisor-1",
    attestationDigest: DIGEST_A,
    observedAt: NOW,
  },
  recordedAt: NOW,
};

const job: OrphanDispositionJobObservationV1 = {
  jobId: saved.jobId,
  intentId: saved.intentId,
  goalId: saved.goalId,
  executionRunId: saved.executionRunId,
  writerLeaseId: saved.writerLeaseId,
  repositoryBindingId: saved.repositoryBindingId,
  repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1({
    observedAt: NOW, repositoryBindingId: saved.repositoryBindingId, repositoryId: saved.repositoryId,
    canonicalRemoteDigest: saved.workspace.canonicalRemoteDigest, branch: saved.workspace.branch, head: HEAD, statusDigest: DIGEST_B,
  }),
  status: "RUNNING",
  terminalEvidenceSource: "NONE",
  dispositionState: "NONE",
};

const baseline: OrphanDispositionRepositoryBaselineV1 = {
  observedAt: NOW,
  readStatus: "FRESH",
  repositoryBindingId: saved.repositoryBindingId,
  repositoryId: saved.repositoryId,
  canonicalRemoteDigest: saved.workspace.canonicalRemoteDigest,
  branch: saved.workspace.branch,
  head: HEAD,
  statusDigest: DIGEST_B,
};

const supervisor: OrphanDispositionSupervisorObservationV1 = {
  contractVersion: 1,
  attestationDigest: DIGEST_A,
  attestationKeyId: "supervisor-key-1",
  attestationSignature: "isolated-test-signature",
  observedAt: NOW,
  supervisorId: saved.supervisorId,
  deviceId: saved.deviceId,
  sessionId: saved.sessionId,
  hostBootId: saved.hostBootId,
  jobId: saved.jobId,
  executionRunId: saved.executionRunId,
  writerLeaseId: saved.writerLeaseId,
  repositoryBindingId: saved.repositoryBindingId,
  repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1({
    observedAt: baseline.observedAt, repositoryBindingId: baseline.repositoryBindingId, repositoryId: baseline.repositoryId,
    canonicalRemoteDigest: baseline.canonicalRemoteDigest, branch: baseline.branch, head: baseline.head, statusDigest: baseline.statusDigest,
  }),
  processState: "ABSENT",
  pid: saved.process!.pid,
  processGroupId: saved.process!.processGroupId,
  processGroupIdentityDigest: saved.process!.processGroupIdentityDigest,
  observedProcessStartIdentityDigest: null,
  processGroupState: "EMPTY",
  workspace: {
    pathDigest: saved.workspace.pathDigest,
    device: saved.workspace.device,
    inode: saved.workspace.inode,
    writeCapability: "REVOKED",
    writeRevocationDigest: DIGEST_A,
    enumerationComplete: true,
    activeWriterProcessCount: 0,
    snapshotDigest: DIGEST_B,
    durablePreservationDigest: DIGEST_B,
  },
};

const custody: OrphanDispositionLeaseCustodyV1 = {
  observedAt: NOW,
  readStatus: "FRESH",
  status: "FENCED",
  writerAuthority: "RELEASED",
  jobId: saved.jobId,
  executionRunId: saved.executionRunId,
  leaseId: saved.writerLeaseId,
  repositoryBindingId: saved.repositoryBindingId,
  sessionId: saved.sessionId,
  scopeDigest: saved.scopeDigest,
  allowedPathsDigest: saved.allowedPathsDigest,
  ownerDeviceId: saved.deviceId,
  epoch: saved.leaseEpoch,
  fencingToken: saved.fencingToken,
  currentEpoch: saved.leaseEpoch + 1,
  currentFencingToken: saved.fencingToken + 1,
  otherActiveWriterCount: 0,
};

function evaluate(overrides: {
  saved?: PersistedExecutorIdentityEvidenceV1 | null;
  job?: Partial<OrphanDispositionJobObservationV1>;
  supervisor?: Partial<OrphanDispositionSupervisorObservationV1> | null;
  custody?: Partial<OrphanDispositionLeaseCustodyV1> | null;
  baseline?: Partial<OrphanDispositionRepositoryBaselineV1> | null;
  now?: string;
} = {}) {
  return evaluateOrphanDispositionV1({
    now: overrides.now ?? NOW,
    saved: overrides.saved === undefined ? saved : overrides.saved,
    job: { ...job, ...overrides.job },
    supervisor: overrides.supervisor === null ? null : (() => {
      const candidate = { ...supervisor, ...overrides.supervisor };
      return verifyOrphanDispositionSupervisorObservationV1(candidate, () => true);
    })(),
    leaseCustody: overrides.custody === null ? null : { ...custody, ...overrides.custody },
    repositoryBaseline: overrides.baseline === null ? null : { ...baseline, ...overrides.baseline },
  });
}

test("full independently verified evidence qualifies only for disposition, not successor authorization", () => {
  assert.deepEqual(evaluate(), { status: "ELIGIBLE_FOR_DISPOSITION", reasonCode: "ALL_REQUIRED_EVIDENCE_VERIFIED" });
});

test("a live original process remains ineligible", () => {
  assert.equal(evaluate({ supervisor: { processState: "ALIVE" } }).status, "INELIGIBLE");
});

test("PID reuse is distinguished by the saved process-start identity", () => {
  assert.equal(evaluate({
    supervisor: { processState: "PID_REUSED", observedProcessStartIdentityDigest: DIGEST_B },
  }).status, "ELIGIBLE_FOR_DISPOSITION");
  assert.equal(evaluate({
    supervisor: { processState: "PID_REUSED", observedProcessStartIdentityDigest: DIGEST_A },
  }).status, "NOT_PROVEN");
});

test("a system restart proves the old process generation ended only with a changed boot identity", () => {
  assert.equal(evaluate({ supervisor: { processState: "HOST_REBOOTED", hostBootId: "boot-2" } }).status, "ELIGIBLE_FOR_DISPOSITION");
  assert.equal(evaluate({ supervisor: { processState: "HOST_REBOOTED", hostBootId: "boot-1" } }).status, "INELIGIBLE");
});

test("an unavailable Supervisor never proves death", () => {
  assert.equal(evaluate({ supervisor: null }).status, "NOT_PROVEN");
  assert.equal(evaluate({ supervisor: { attestationSignature: "" } }).status, "NOT_PROVEN");
  assert.equal(verifyOrphanDispositionSupervisorObservationV1(supervisor, () => false), null);
});

test("an exited parent with a live descendant is ineligible", () => {
  assert.equal(evaluate({ supervisor: { processState: "ABSENT", processGroupState: "ACTIVE" } }).status, "INELIGIBLE");
});

test("lease expiry without OS workspace write revocation is ineligible", () => {
  assert.equal(evaluate({
    custody: { status: "EXPIRED", writerAuthority: "UNPROVEN" },
    supervisor: { workspace: { ...supervisor.workspace, writeCapability: "AVAILABLE", writeRevocationDigest: null } },
  }).status, "INELIGIBLE");
});

test("Job and Supervisor must attest the exact same repository baseline digest", () => {
  assert.equal(evaluate({ job: { repositoryBaselineDigest: DIGEST_A } }).status, "INELIGIBLE");
  assert.equal(evaluate({ supervisor: { repositoryBaselineDigest: DIGEST_A } }).status, "INELIGIBLE");
});

test("a changed repository binding or canonical source identity is ineligible", () => {
  assert.equal(evaluate({ baseline: { repositoryBindingId: "other-binding" } }).status, "INELIGIBLE");
  assert.equal(evaluate({ baseline: { canonicalRemoteDigest: DIGEST_A } }).status, "INELIGIBLE");
});

test("Job, Run, Lease, Device, Session, or workspace identity drift is rejected", () => {
  assert.equal(evaluate({ job: { executionRunId: "other-run" } }).status, "INELIGIBLE");
  assert.equal(evaluate({ supervisor: { sessionId: "other-session" } }).status, "INELIGIBLE");
  assert.equal(evaluate({ supervisor: { workspace: { ...supervisor.workspace, inode: "other-inode" } } }).status, "INELIGIBLE");
});

test("duplicate and concurrent dispositions fail closed", () => {
  assert.equal(evaluate({ job: { dispositionState: "APPLIED" } }).status, "INELIGIBLE");
  assert.equal(evaluate({ job: { dispositionState: "IN_PROGRESS" } }).status, "NOT_PROVEN");
});

test("a normal Codex terminal record stays on the normal terminal path", () => {
  assert.equal(evaluate({ job: { status: "INTERRUPTED", terminalEvidenceSource: "CODEX_TURN" } }).status, "INELIGIBLE");
});

test("partial cloud custody and other active writers prevent disposition", () => {
  assert.equal(evaluate({ custody: { status: "EXPIRED", currentEpoch: null } }).status, "NOT_PROVEN");
  assert.equal(evaluate({ custody: { otherActiveWriterCount: 1 } }).status, "INELIGIBLE");
  assert.equal(evaluate({ custody: { otherActiveWriterCount: null } }).status, "NOT_PROVEN");
});

test("a workspace snapshot must be complete and durably preserved", () => {
  assert.equal(evaluate({ supervisor: { workspace: { ...supervisor.workspace, enumerationComplete: false } } }).status, "NOT_PROVEN");
  assert.equal(evaluate({ supervisor: { workspace: { ...supervisor.workspace, durablePreservationDigest: DIGEST_A } } }).status, "INELIGIBLE");
});

test("a stale supervisor observation remains not proven", () => {
  assert.equal(evaluate({ supervisor: { observedAt: "2026-11-12T02:00:00.000Z" } }).status, "NOT_PROVEN");
});

test("a persisted STARTING marker survives the spawn-to-checkpoint crash window as NOT_PROVEN", async () => {
  const { process: _process, ...identityWithoutProcess } = saved;
  const starting: PersistedExecutorIdentityEvidenceV1 = {
    ...identityWithoutProcess,
    phase: "STARTING",
    recordedAt: NOW,
  };
  let checkpoint: ExecutorEvidenceCheckpoint = {
    checkpointVersion: 1,
    goalId: saved.goalId,
    repositoryId: saved.repositoryId,
    updatedAt: NOW,
  };
  const store: ExecutorEvidenceCheckpointStore<ExecutorEvidenceCheckpoint> = {
    read: async () => checkpoint,
    write: async value => { checkpoint = value; },
  };
  const capture = createCheckpointExecutorEvidenceCapture(store, starting);
  await capture.recordStarting();
  assert.equal(checkpoint.checkpointVersion, 2);
  assert.equal(checkpoint.executorEvidence?.phase, "STARTING");
  assert.equal(evaluate({ saved: checkpoint.executorEvidence ?? null }).status, "NOT_PROVEN");

  await capture.recordProcessIdentity(saved.process!);
  assert.equal(checkpoint.executorEvidence?.phase, "IDENTITY_RECORDED");
  assert.equal(evaluate({ saved: checkpoint.executorEvidence ?? null }).status, "ELIGIBLE_FOR_DISPOSITION");
});

test("executor evidence round-trips through the existing durable continuation checkpoint", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-orphan-evidence-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(directory, "checkpoint.json"));
    const checkpoint: ContinuationCheckpoint = {
      checkpointVersion: 1,
      goalId: saved.goalId,
      repositoryId: saved.repositoryId,
      authorityRecordId: "authority-1",
      lanes: [{ laneId: "evidence-lane", mode: "READONLY", status: "WAITING", dependencies: [], scope: ["src"] }],
      criteria: [],
      lastOutcome: "WAIT_FOR_DEPENDENCY",
      updatedAt: NOW,
    };
    await store.write(checkpoint);
    const { process: _process, ...identityWithoutProcess } = saved;
    const capture = createCheckpointExecutorEvidenceCapture(store, {
      ...identityWithoutProcess,
      phase: "STARTING",
    });
    await capture.recordStarting();
    assert.equal((await store.read())?.executorEvidence?.phase, "STARTING");
    await capture.recordProcessIdentity(saved.process!);
    const restored = await store.read();
    assert.equal(restored?.checkpointVersion, 2);
    assert.deepEqual(restored?.executorEvidence, saved);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("process identity cannot be persisted without the pre-spawn checkpoint marker", async () => {
  const checkpoint: ExecutorEvidenceCheckpoint = {
    checkpointVersion: 1,
    goalId: saved.goalId,
    repositoryId: saved.repositoryId,
    updatedAt: NOW,
  };
  const store: ExecutorEvidenceCheckpointStore<ExecutorEvidenceCheckpoint> = {
    read: async () => checkpoint,
    write: async () => { throw new Error("unexpected write"); },
  };
  const { process: _process, ...identityWithoutProcess } = saved;
  const capture = createCheckpointExecutorEvidenceCapture(store, {
    ...identityWithoutProcess,
    phase: "STARTING",
  });
  await assert.rejects(() => capture.recordProcessIdentity(saved.process!), /STARTING_RECORD_MISSING/);
});
