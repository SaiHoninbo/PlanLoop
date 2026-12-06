import { describe, expect, it } from "vitest";
import { orphanDispositionRepositoryBaselineDigestV1 } from "@planloop/shared-contracts";
import { applyOrphanExecutionDispositionV1, assertOrphanDispositionOpenJobCoverageV1, historicalBindingMatchesGoalVersionIdentityV1 } from "../src/orphanExecutionDispositionService.js";

const a = "a".repeat(64);
const b = "b".repeat(64);
const now = new Date("2026-12-05T02:00:30.000Z");

function validEvidence() {
  const repositoryBaseline = { observedAt: "2026-12-05T02:00:00.000Z", repositoryBindingId: "binding-1", repositoryId: "repo-1",
    canonicalRemoteDigest: b, branch: "main", head: "c".repeat(40), statusDigest: a };
  return {
    contractVersion: 1,
    source: "PLANLOOP_ORPHAN_RUN_DISPOSITION",
    dispositionId: "disposition-1",
    issuedAt: "2026-12-05T02:00:00.000Z",
    expiresAt: "2026-12-05T02:01:00.000Z",
    jobAuthority: { organizationId: "org-1", workspaceId: "workspace-1", goalVersionId: "goal-version-1", intentRevisionId: "revision-1" },
    savedExecutorEvidence: {
      contractVersion: 1, phase: "IDENTITY_RECORDED", goalId: "goal-1", jobId: "job-1", intentId: "intent-1",
      executionRunId: "run-1", writerLeaseId: "lease-1", repositoryBindingId: "binding-1", repositoryId: "repo-1",
      deviceId: "device-1", sessionId: "session-1", executorId: "executor-1", authorityRevision: 4, leaseEpoch: 5,
      fencingToken: 5, supervisorId: "supervisor-1", hostBootId: "boot-1", scopeDigest: a, allowedPathsDigest: b,
      workspace: { pathDigest: a, device: "100", inode: "200", canonicalRemoteDigest: b, branch: "main", baselineHead: "c".repeat(40), baselineStatusDigest: a },
      process: { contractVersion: 1, pid: 1234, processGroupId: 1234, processStartIdentityDigest: a, processGroupIdentityDigest: b,
        hostBootId: "boot-1", supervisorId: "supervisor-1", attestationDigest: a, observedAt: "2026-12-05T01:59:00.000Z" },
      recordedAt: "2026-12-05T01:59:00.000Z",
    },
    supervisorObservation: {
      contractVersion: 1, attestationDigest: a, attestationKeyId: "supervisor-key-1", attestationSignature: "A".repeat(86),
      observedAt: "2026-12-05T02:00:00.000Z", supervisorId: "supervisor-1", deviceId: "device-1", sessionId: "session-1",
      hostBootId: "boot-1", jobId: "job-1", executionRunId: "run-1", writerLeaseId: "lease-1", repositoryBindingId: "binding-1",
      repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1(repositoryBaseline),
      processState: "ABSENT", pid: 1234, processGroupId: 1234, processGroupIdentityDigest: b,
      observedProcessStartIdentityDigest: null, processGroupState: "EMPTY",
      workspace: { pathDigest: a, device: "100", inode: "200", writeCapability: "REVOKED", writeRevocationDigest: b,
        enumerationComplete: true, activeWriterProcessCount: 0, snapshotDigest: a, durablePreservationDigest: a },
    },
    repositoryBaseline,
    deviceSignature: "B".repeat(86),
  } as const;
}

describe("applyOrphanExecutionDispositionV1", () => {
  it("fails closed before persistence when the independent Supervisor trust root is absent", async () => {
    const neverTouched = new Proxy({}, { get() { throw new Error("database must not be touched"); } });
    await expect(applyOrphanExecutionDispositionV1({
      prisma: neverTouched as any,
      organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "owner-1", actorMembershipId: "membership-1",
      evidence: validEvidence(), supervisorVerifier: null, now,
    })).rejects.toMatchObject({ code: "ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", httpStatus: 503 });
  });

  it("rejects an invalid Supervisor signature before persistence", async () => {
    const neverTouched = new Proxy({}, { get() { throw new Error("database must not be touched"); } });
    await expect(applyOrphanExecutionDispositionV1({
      prisma: neverTouched as any,
      organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "owner-1", actorMembershipId: "membership-1",
      evidence: validEvidence(), supervisorVerifier: { verify: async () => null }, now,
    })).rejects.toMatchObject({ code: "ORPHAN_SUPERVISOR_ATTESTATION_INVALID", httpStatus: 401 });
  });

  it("rejects a surviving workspace writer without touching persistence", async () => {
    const neverTouched = new Proxy({}, { get() { throw new Error("database must not be touched"); } });
    await expect(applyOrphanExecutionDispositionV1({
      prisma: neverTouched as any,
      organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "owner-1", actorMembershipId: "membership-1",
      evidence: { ...validEvidence(), supervisorObservation: { ...validEvidence().supervisorObservation,
          workspace: { ...validEvidence().supervisorObservation.workspace, activeWriterProcessCount: 1 } } },
      supervisorVerifier: null, now,
    })).rejects.toMatchObject({ code: "ORPHAN_DISPOSITION_WORKSPACE_WRITER_REMAINS", httpStatus: 409 });
  });
});

describe("orphan disposition Repo open-Job coverage", () => {
  it("requires the exact source Job to be the only row in a complete query", () => {
    expect(() => assertOrphanDispositionOpenJobCoverageV1([{ id: "job-1" }], "job-1")).not.toThrow();
    expect(() => assertOrphanDispositionOpenJobCoverageV1([], "job-1")).toThrow(/only open Job/u);
    expect(() => assertOrphanDispositionOpenJobCoverageV1([{ id: "job-2" }], "job-1")).toThrow(/only open Job/u);
    expect(() => assertOrphanDispositionOpenJobCoverageV1([{ id: "job-1" }, { id: "job-2" }], "job-1")).toThrow(/only open Job/u);
  });

  it("fails with coverage unavailable for malformed or oversized scans", () => {
    expect(() => assertOrphanDispositionOpenJobCoverageV1(null, "job-1")).toThrow(/could not be completely read/u);
    expect(() => assertOrphanDispositionOpenJobCoverageV1(Array.from({ length: 257 }, (_, index) => ({ id: `job-${index}` })), "job-1"))
      .toThrow(/could not be completely read/u);
  });
});

describe("historical Binding GoalVersion identity", () => {
  it("requires the existing GoalVersion FK and numeric version to agree", () => {
    const goalVersion = { id: "goal-version-1", version: 2 };
    expect(historicalBindingMatchesGoalVersionIdentityV1({ goalVersionId: goalVersion.id, goalVersion: 2 }, goalVersion, goalVersion.id)).toBe(true);
    expect(historicalBindingMatchesGoalVersionIdentityV1({ goalVersionId: goalVersion.id, goalVersion: 1 }, goalVersion, goalVersion.id)).toBe(false);
    expect(historicalBindingMatchesGoalVersionIdentityV1({ goalVersionId: "another-version", goalVersion: 2 }, goalVersion, goalVersion.id)).toBe(false);
    expect(historicalBindingMatchesGoalVersionIdentityV1({ goalVersionId: goalVersion.id, goalVersion: 2.5 }, goalVersion, goalVersion.id)).toBe(false);
  });
});
