import { describe, expect, it } from "vitest";
import {
  canonicalOrphanDispositionEvidenceBytesV1,
  canonicalOrphanDispositionSupervisorBytesV1,
  evaluateOrphanDispositionEvidenceV1,
  orphanDispositionEvidenceDigestV1,
  orphanDispositionRepositoryBaselineDigestV1,
  orphanDispositionSupervisorDigestV1,
  parseOrphanDispositionAppliedRecordV1,
  parseOrphanDispositionEvidenceV1,
} from "../src/orphanDispositionV1.js";

const a = "a".repeat(64);
const b = "b".repeat(64);
const now = "2026-12-05T02:00:00.000Z";

function evidence() {
  const repositoryBaseline = { observedAt: now, repositoryBindingId: "binding-1", repositoryId: "repo-1", canonicalRemoteDigest: b, branch: "main", head: "c".repeat(40), statusDigest: a } as const;
  const supervisorObservation = {
    contractVersion: 1,
    attestationDigest: a,
    attestationKeyId: "supervisor-key-1",
    attestationSignature: "A".repeat(86),
    observedAt: now,
    supervisorId: "supervisor-1",
    deviceId: "device-1",
    sessionId: "session-1",
    hostBootId: "boot-1",
    jobId: "job-1",
    executionRunId: "run-1",
    writerLeaseId: "lease-1",
    repositoryBindingId: "binding-1",
    repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1(repositoryBaseline),
    processState: "ABSENT",
    pid: 1234,
    processGroupId: 1234,
    processGroupIdentityDigest: b,
    observedProcessStartIdentityDigest: null,
    processGroupState: "EMPTY",
    workspace: {
      pathDigest: a, device: "100", inode: "200", writeCapability: "REVOKED", writeRevocationDigest: b,
      enumerationComplete: true, activeWriterProcessCount: 0, snapshotDigest: a, durablePreservationDigest: a,
    },
  } as const;
  const payload = {
    contractVersion: 1,
    phase: "IDENTITY_RECORDED",
    goalId: "goal-1", jobId: "job-1", intentId: "intent-1", executionRunId: "run-1", writerLeaseId: "lease-1",
    repositoryBindingId: "binding-1", repositoryId: "repo-1", deviceId: "device-1", sessionId: "session-1", executorId: "executor-1",
    authorityRevision: 4, leaseEpoch: 5, fencingToken: 5, supervisorId: "supervisor-1", hostBootId: "boot-1",
    scopeDigest: a, allowedPathsDigest: b,
    workspace: { pathDigest: a, device: "100", inode: "200", canonicalRemoteDigest: b, branch: "main", baselineHead: "c".repeat(40), baselineStatusDigest: a },
    process: { contractVersion: 1, pid: 1234, processGroupId: 1234, processStartIdentityDigest: a, processGroupIdentityDigest: b, hostBootId: "boot-1", supervisorId: "supervisor-1", attestationDigest: a, observedAt: now },
    recordedAt: now,
  } as const;
  return {
    contractVersion: 1,
    source: "PLANLOOP_ORPHAN_RUN_DISPOSITION",
    dispositionId: "disposition-1",
    issuedAt: now,
    expiresAt: "2026-12-05T02:01:00.000Z",
    jobAuthority: { organizationId: "org-1", workspaceId: "workspace-1", goalVersionId: "goal-version-1", intentRevisionId: "revision-1" },
    savedExecutorEvidence: payload,
    supervisorObservation,
    repositoryBaseline,
    deviceSignature: "B".repeat(86),
  } as const;
}

describe("Orphan Disposition V1", () => {
  it("strictly parses an identity-bound process, supervisor and repository attestation", () => {
    const parsed = parseOrphanDispositionEvidenceV1(evidence());
    expect(parsed.savedExecutorEvidence.phase).toBe("IDENTITY_RECORDED");
    expect(parsed.supervisorObservation.processGroupState).toBe("EMPTY");
    expect(parsed.repositoryBaseline.repositoryBindingId).toBe("binding-1");
  });

  it("binds the full evidence to the device signature and canonicalizes field order", () => {
    const value = evidence();
    expect(orphanDispositionEvidenceDigestV1(value)).toBe(orphanDispositionEvidenceDigestV1({ ...value, issuedAt: value.issuedAt }));
    expect(canonicalOrphanDispositionEvidenceBytesV1(value)).toEqual(canonicalOrphanDispositionEvidenceBytesV1({ ...value, deviceSignature: "C".repeat(86) }));
  });

  it("computes the supervisor signature digest without including its digest/signature envelope", () => {
    const value = evidence().supervisorObservation;
    expect(orphanDispositionSupervisorDigestV1(value)).toBe(orphanDispositionSupervisorDigestV1({ ...value, attestationDigest: "d".repeat(64), attestationSignature: "C".repeat(86) }));
    expect(canonicalOrphanDispositionSupervisorBytesV1(value)).toEqual(canonicalOrphanDispositionSupervisorBytesV1({ ...value, attestationDigest: "d".repeat(64), attestationSignature: "C".repeat(86) }));
  });

  it("rejects unknown keys and incomplete process-tree/workspace evidence", () => {
    expect(() => parseOrphanDispositionEvidenceV1({ ...evidence(), unbound: true })).toThrow(/unknown fields/u);
    const invalid = evidence();
    expect(() => parseOrphanDispositionEvidenceV1({ ...invalid, supervisorObservation: { ...invalid.supervisorObservation, workspace: { ...invalid.supervisorObservation.workspace, enumerationComplete: undefined } } })).toThrow(/unknown fields|writer enumeration/u);
  });

  it("rejects cross-record identity mismatch and stale or unsafe process observations", () => {
    const value = evidence();
    expect(() => parseOrphanDispositionEvidenceV1({ ...value, supervisorObservation: { ...value.supervisorObservation, jobId: "another-job" } })).toThrow(/identity or time/u);
    expect(evaluateOrphanDispositionEvidenceV1(value, new Date("2026-12-05T02:00:30.000Z"))).toEqual({ state: "ELIGIBLE" });
    expect(evaluateOrphanDispositionEvidenceV1(value, new Date("2026-12-05T02:01:00.000Z"))).toEqual({ state: "NOT_PROVEN", reason: "EVIDENCE_EXPIRED" });
    expect(evaluateOrphanDispositionEvidenceV1({ ...value, supervisorObservation: { ...value.supervisorObservation, processState: "ALIVE" } }, new Date("2026-12-05T02:00:30.000Z"))).toEqual({ state: "INELIGIBLE", reason: "PROCESS_OR_DESCENDANT_ALIVE" });
    expect(evaluateOrphanDispositionEvidenceV1({ ...value, supervisorObservation: { ...value.supervisorObservation, processGroupState: "UNKNOWN" } }, new Date("2026-12-05T02:00:30.000Z"))).toEqual({ state: "NOT_PROVEN", reason: "PROCESS_STATE_UNKNOWN" });
    expect(evaluateOrphanDispositionEvidenceV1({ ...value, supervisorObservation: { ...value.supervisorObservation, workspace: { ...value.supervisorObservation.workspace, enumerationComplete: false } } }, new Date("2026-12-05T02:00:30.000Z"))).toEqual({ state: "NOT_PROVEN", reason: "WORKSPACE_ENUMERATION_INCOMPLETE" });
    expect(evaluateOrphanDispositionEvidenceV1({ ...value, supervisorObservation: { ...value.supervisorObservation, workspace: { ...value.supervisorObservation.workspace, activeWriterProcessCount: 1 } } }, new Date("2026-12-05T02:00:30.000Z"))).toEqual({ state: "INELIGIBLE", reason: "WORKSPACE_WRITER_REMAINS" });
  });

  it("binds the persisted applied record to signed Job identity and fresh fence counters", () => {
    const signed = evidence();
    const applied = {
      contractVersion: 1, source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED", dispositionId: signed.dispositionId,
      organizationId: signed.jobAuthority.organizationId, workspaceId: signed.jobAuthority.workspaceId,
      intentId: signed.savedExecutorEvidence.intentId, intentRevisionId: signed.jobAuthority.intentRevisionId,
      goalId: signed.savedExecutorEvidence.goalId, goalVersionId: signed.jobAuthority.goalVersionId,
      jobId: signed.savedExecutorEvidence.jobId, executionRunId: signed.savedExecutorEvidence.executionRunId,
      repositoryId: signed.savedExecutorEvidence.repositoryId, repositoryBindingId: signed.savedExecutorEvidence.repositoryBindingId,
      deviceId: signed.savedExecutorEvidence.deviceId, writerLeaseId: signed.savedExecutorEvidence.writerLeaseId,
      writerEpoch: signed.savedExecutorEvidence.leaseEpoch, writerFencingToken: signed.savedExecutorEvidence.fencingToken,
      currentEpoch: signed.savedExecutorEvidence.leaseEpoch + 1, currentFencingToken: signed.savedExecutorEvidence.fencingToken + 1,
      fenceRecoveryId: "recovery-1", fenceEventDigest: b, dispositionDigest: orphanDispositionEvidenceDigestV1(signed), appliedAt: now, evidence: signed,
    };
    expect(parseOrphanDispositionAppliedRecordV1(applied).jobId).toBe("job-1");
    expect(() => parseOrphanDispositionAppliedRecordV1({ ...applied, goalVersionId: "other-version" })).toThrow(/identity or custody/u);
    expect(() => parseOrphanDispositionAppliedRecordV1({ ...applied, currentEpoch: applied.writerEpoch })).toThrow(/identity or custody/u);
  });
});
