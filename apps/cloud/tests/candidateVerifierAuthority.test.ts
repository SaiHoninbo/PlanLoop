import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalGoalVersionBytes, canonicalJson, type GoalContractPayload, type GoalContractPayloadV2 } from "@planloop/shared-contracts";
import { readCandidateVerifierAuthority, readGoalContinuationTerminalAuthorityInTransaction } from "../src/candidateVerifierAuthorityService.js";
import { projectCandidateVerifierPostWriteGoalCoverageReadbackV1 } from "../src/candidateVerifierEvidenceReuseProjectionV1.js";
import { projectPostWriteGoalDagReevaluationV1 } from "../src/goalContinuationDagReevaluationV1.js";
import { buildCloudApp } from "../src/app.js";
import { CloudDomainError } from "../src/errors.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333", goalVersionId: "44444444-4444-4444-8444-444444444444",
  bindingId: "55555555-5555-4555-8555-555555555555", sessionId: "66666666-6666-4666-8666-666666666666",
  repositoryId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888",
  deviceId: "99999999-9999-4999-8999-999999999999", jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const input = { sessionId: ids.sessionId, jobId: ids.jobId, executionRunId: ids.executionRunId };

function fixture() {
  const payload: GoalContractPayload = {
    objective: "verify candidate", acceptanceCriteria: [{ criterionId: "candidate-test", description: "test exact candidate", required: true,
      verification: { verifierId: "planloop.qemu.readonly.candidate.v1", verifierVersion: "1.0.0", verifierPolicyVersion: "readonly-candidate-v1", typedParameters: { timeoutMs: 2000 }, expectedResult: { status: "PASS" }, freeFormCommand: false } }],
    constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
  };
  const binding = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId,
    goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId,
    canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40),
    inheritedStatusDigest: "a".repeat(64), authorityRevision: 4, boundAt: new Date("2026-10-04T00:00:00.000Z") };
  const session = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId,
    membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId,
    currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId,
    authorityRevision: 4, status: "ACTIVE", currentGoalRepoBinding: binding };
  const version = { id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId,
    version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex"), contractSchemaVersion: 1 };
  const job = { id: ids.jobId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: ids.goalVersionId,
    repositoryId: ids.repositoryId, repositoryBindingId: ids.bindingId, targetDeviceId: ids.deviceId, executionRunId: ids.executionRunId,
    writerLeaseId: "candidate-lease", status: "COMPLETED", terminalResult: { jobId: ids.jobId, executionRunId: ids.executionRunId,
      deviceId: ids.deviceId, repositoryId: ids.repositoryId, repositoryBindingId: ids.bindingId, status: "COMPLETED",
      terminalProofDigest: "b".repeat(64), candidateContentDigest: "c".repeat(64), changedPathsDigest: "d".repeat(64), finalHead: "f".repeat(40) } };
  const terminalEvent = { action: "WRITER_LEASE_TERMINAL_RECORDED", organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryBindingId: ids.bindingId,
    lease: { leaseId: job.writerLeaseId, executionRunId: ids.executionRunId, repositoryBindingId: ids.bindingId, ownerId: ids.deviceId,
      expectedHead: job.terminalResult.finalHead, allowedRelativePaths: ["src/Feature.swift"], epoch: 2, fencingToken: 3 },
    terminal: { terminalProofDigest: job.terminalResult.terminalProofDigest, candidateContentDigest: job.terminalResult.candidateContentDigest,
      changedPathsDigest: job.terminalResult.changedPathsDigest, canonicalHead: job.terminalResult.finalHead, executionStatus: "completed" } };
  const terminalAuditRow = {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    actorUserId: null,
    action: terminalEvent.action,
    resourceType: "WRITER_LEASE",
    resourceId: ids.bindingId,
    createdAt: new Date("2026-10-04T00:00:03.000Z"),
    metadata: {
      schemaVersion: 6,
      action: terminalEvent.action,
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.bindingId,
      lease: { contractVersion: 1, messageType: "writer.lease", leaseId: job.writerLeaseId, ownerId: ids.deviceId,
        repositoryBindingId: ids.bindingId, executionRunId: ids.executionRunId, scopeDigest: "8".repeat(64),
        expectedHead: job.terminalResult.finalHead, allowedRelativePaths: terminalEvent.lease.allowedRelativePaths,
        issuedAt: "2026-10-04T00:00:00.000Z", expiresAt: "2026-10-04T00:15:00.000Z", renewBy: "2026-10-04T00:13:00.000Z",
        epoch: 2, fencingToken: 3 },
      occurredAt: "2026-10-04T00:00:03.000Z",
      currentEpoch: 2,
      currentFencingToken: 3,
      recovery: null,
      terminal: { terminalProofDigest: job.terminalResult.terminalProofDigest, canonicalHead: job.terminalResult.finalHead,
        changedPathsDigest: job.terminalResult.changedPathsDigest, terminalAt: "2026-10-04T00:00:03.000Z",
        executionStatus: "completed", testSummary: null, buildSummary: null, candidateContentDigest: job.terminalResult.candidateContentDigest },
    },
  };
  const assignment = { membershipId: ids.membershipId, repositoryId: ids.repositoryId, workspaceId: ids.workspaceId };
  const device = { id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" };
  const tx = {
    controlSession: { findUnique: vi.fn(async () => session) },
    organization: { findUnique: vi.fn(async () => ({ id: ids.organizationId, active: true })) },
    workspace: { findUnique: vi.fn(async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true })) },
    logicalRepository: { findUnique: vi.fn(async () => ({ id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: binding.branch })) },
    goal: { findUnique: vi.fn(async () => ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null })) },
    goalVersion: { findUnique: vi.fn(async () => version) }, goalLifecycleDisposition: { findUnique: vi.fn(async () => null) },
    membership: { findUnique: vi.fn(async () => ({ id: ids.membershipId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" })) },
    device: { findUnique: vi.fn(async () => device) }, membershipRepositoryAssignment: { findUnique: vi.fn(async () => assignment) },
    engineeringExecutionJob: { findUnique: vi.fn(async () => job) },
    auditEvent: { findMany: vi.fn(async () => [terminalAuditRow]) },
  };
  const prisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)) } as any;
  const custody = { listEvents: vi.fn(async () => [terminalEvent]) } as any;
  return { prisma, custody, tx, session, binding, version, job, terminalEvent, assignment, device };
}

function v2Fixture() {
  const f = fixture();
  const payload: GoalContractPayloadV2 = {
    objective: "verify the explicit candidate obligation", constraints: [], nonGoals: [], stopConditions: [],
    acceptanceClaims: [{ claimId: "candidate-claim", proposition: "pnpm test is semantic prose, never a selected command", scope: { kind: "CANDIDATE_INTEGRITY_V1" }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
    proofObligations: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", acceptableEvidenceClasses: ["CANDIDATE_INTEGRITY"], freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true, kind: "CANDIDATE_INTEGRITY_V1" } }],
    verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{ obligationId: "candidate-obligation", verification: { ...f.version.contractPayload.acceptanceCriteria[0].verification!, verifierVersion: "1.1.0", verifierPolicyVersion: "readonly-candidate-v2" } }] } },
  };
  const version = { ...f.version, contractSchemaVersion: 2, contractPayload: payload,
    contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(payload, 2)).digest("hex") };
  f.tx.goalVersion.findUnique.mockImplementation(async () => version as any);
  return { ...f, payload, v2Version: version };
}

describe("candidate verifier authoritative readonly composition", () => {
  it("joins the current exact contract, binding, completed Job and immutable terminal lease without writes", async () => {
    const f = fixture();
    const result = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    expect(result).toMatchObject({ ...input, goalId: ids.goalId, goalVersionId: ids.goalVersionId, repositoryBindingId: ids.bindingId,
      candidateContentDigest: f.job.terminalResult.candidateContentDigest, writerEpoch: 2, writerFencingToken: 3,
      allowedRelativePaths: ["src/Feature.swift"], contractSchemaVersion: 1 });
    expect(result.verificationCriteria).toEqual(f.version.contractPayload.acceptanceCriteria);
    expect(result.goalContractPayload).toEqual(f.version.contractPayload);
    expect(f.custody.listEvents).toHaveBeenCalledWith({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryBindingId: ids.bindingId });
    expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(result).not.toHaveProperty("token"); expect(result).not.toHaveProperty("qemuExecutablePath");
    for (const model of Object.values(f.tx)) {
      expect(Object.keys(model).every(key => ["findUnique", "findMany"].includes(key))).toBe(true);
    }
  });

  it.each(["organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "targetDeviceId", "executionRunId", "writerLeaseId", "status"])("rejects a mismatched Job %s", async key => {
    const f = fixture(); (f.job as any)[key] = "mismatch";
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ code: "CANDIDATE_VERIFIER_AUTHORITY_MISMATCH" });
  });

  it.each(["jobId", "executionRunId", "deviceId", "repositoryId", "repositoryBindingId", "candidateContentDigest", "terminalProofDigest", "changedPathsDigest", "finalHead", "status"])("rejects a mismatched terminal %s", async key => {
    const f = fixture(); (f.job.terminalResult as any)[key] = "mismatch";
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ code: "CANDIDATE_VERIFIER_AUTHORITY_MISMATCH" });
  });

  it.each(["organizationId", "workspaceId", "repositoryBindingId", "leaseId", "executionRunId", "ownerId", "expectedHead", "terminalProofDigest", "candidateContentDigest", "changedPathsDigest", "canonicalHead"])("rejects inconsistent immutable ledger %s", async key => {
    const f = fixture();
    if (["organizationId", "workspaceId", "repositoryBindingId"].includes(key)) (f.terminalEvent as any)[key] = "mismatch";
    else if (key in f.terminalEvent.lease) (f.terminalEvent.lease as any)[key] = "mismatch";
    else (f.terminalEvent.terminal as any)[key] = "mismatch";
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ code: "CANDIDATE_VERIFIER_AUTHORITY_MISMATCH" });
  });

  it("rejects assignment, current revision, contract digest and device membership drift", async () => {
    for (const mutate of [(f: ReturnType<typeof fixture>) => { f.assignment.repositoryId = "mismatch"; },
      (f: ReturnType<typeof fixture>) => { f.session.authorityRevision++; },
      (f: ReturnType<typeof fixture>) => { f.version.contractDigest = "0".repeat(64); },
      (f: ReturnType<typeof fixture>) => { f.device.membershipId = "mismatch"; }]) {
      const f = fixture(); mutate(f);
      await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ httpStatus: 409 });
    }
  });

  it("never infers executable verification from a V2 semantic-only contract", async () => {
    const f = fixture();
    const payload = { objective: "semantic only", acceptanceClaims: [], proofObligations: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    f.tx.goalVersion.findUnique.mockImplementation(async () => ({ ...f.version, contractSchemaVersion: 2,
      contractPayload: payload, contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(payload, 2)).digest("hex") } as any));
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ code: "CANDIDATE_VERIFIER_CONTRACT_UNAVAILABLE" });
    const terminal = await readGoalContinuationTerminalAuthorityInTransaction(f.tx, f.custody, input);
    expect(terminal).toMatchObject({ jobId: ids.jobId, executionRunId: ids.executionRunId, verificationCriteria: [] });
    expect(terminal).not.toHaveProperty("proofObligationBindings");
    f.job.terminalResult.terminalProofDigest = "0".repeat(64);
    await expect(readGoalContinuationTerminalAuthorityInTransaction(f.tx, f.custody, input))
      .rejects.toMatchObject({ code: "CANDIDATE_VERIFIER_AUTHORITY_MISMATCH" });
  });

  it("projects the exact persisted V2 TEST binding while preserving all terminal and repository authority joins", async () => {
    const f = v2Fixture();
    const result = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    expect(result).toMatchObject({ ...input, contractSchemaVersion: 2, contractDigest: f.v2Version.contractDigest,
      proofObligationBindings: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
      verificationCriteria: [{ criterionId: "candidate-obligation", required: true,
        verification: { ...f.version.contractPayload.acceptanceCriteria[0].verification!, verifierVersion: "1.1.0", verifierPolicyVersion: "readonly-candidate-v2" } }] });
    expect(result.verificationCriteria[0].description).toBe(f.payload.acceptanceClaims[0].proposition);
    expect(result).not.toHaveProperty("command");
    expect(result).not.toHaveProperty("qemuExecutablePath");
    f.v2Version.contractDigest = "0".repeat(64);
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("projects fresh post-write Goal coverage against the exact terminal candidate scope", async () => {
    const f = v2Fixture();
    const authority = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    const graph = {
      goalId: ids.goalId,
      goalClaimCoverage: {
        state: "PROJECTED",
        goalVersionId: ids.goalVersionId,
        goalVersionDigest: f.v2Version.contractDigest,
        semanticRevision: 19,
        projection: {
          coverageNumerator: 0,
          coverageDenominator: 1,
          coverageRatio: 0,
          coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["candidate-claim"],
          conflictedRequiredClaimIds: [],
          requiredObligationCount: 1,
          satisfiedObligationCount: 0,
          obligationCoverageRatio: 0,
          unresolvedObligationIds: ["candidate-obligation"],
          conflictedCriticalClaimIds: [],
          closureCoverageState: "PARTIAL",
        },
      },
    } as any;

    const projected = projectCandidateVerifierPostWriteGoalCoverageReadbackV1(authority as any, graph, Date.parse("2026-10-04T00:00:10.000Z"));
    expect(projected).toMatchObject({
      schemaVersion: 1,
      state: "PROJECTED",
      scope: {
        jobId: ids.jobId,
        executionRunId: ids.executionRunId,
        writerLeaseId: f.job.writerLeaseId,
        terminalProofDigest: f.job.terminalResult.terminalProofDigest,
        candidateContentDigest: f.job.terminalResult.candidateContentDigest,
      },
      goalVersionDigest: f.v2Version.contractDigest,
      semanticRevision: 19,
      readbackAt: "2026-10-04T00:00:10.000Z",
      coverage: graph.goalClaimCoverage.projection,
    });
    expect(projected.sourceSnapshotDigest).toMatch(/^[a-f0-9]{64}$/u);

    const mismatched = projectCandidateVerifierPostWriteGoalCoverageReadbackV1(authority as any, {
      ...graph,
      goalClaimCoverage: { ...graph.goalClaimCoverage, goalVersionId: "99999999-9999-4999-8999-999999999999" },
    }, Date.parse("2026-10-04T00:00:11.000Z"));
    expect(mismatched.state).toBe("NOT_PROVEN");
    expect(mismatched.coverage).toBeNull();
  });

  it("uses the shared DAG compiler for post-write read-only re-evaluation without granting execution", async () => {
    const f = v2Fixture();
    const authority = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    const graph = {
      goalId: ids.goalId,
      claims: [{ id: "persisted-candidate-claim", claimKey: "candidate-claim", proposition: f.payload.acceptanceClaims[0].proposition,
        scope: f.payload.acceptanceClaims[0].scope, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
      evidenceItems: [],
      verifications: [],
      edges: [],
      evidenceDependencyApplicability: [],
      claimEvidenceApplicability: [{ claimId: "persisted-candidate-claim", evidenceIds: [], obligationIds: ["candidate-obligation"],
        applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_MISSING"], contentDigest: "a".repeat(64) }],
      goalClaimCoverage: {
        state: "PROJECTED",
        goalVersionId: ids.goalVersionId,
        goalVersionDigest: f.v2Version.contractDigest,
        semanticRevision: 19,
        projection: {
          coverageNumerator: 0,
          coverageDenominator: 1,
          coverageRatio: 0,
          coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["persisted-candidate-claim"],
          conflictedRequiredClaimIds: [],
          requiredObligationCount: 1,
          satisfiedObligationCount: 0,
          obligationCoverageRatio: 0,
          unresolvedObligationIds: ["candidate-obligation"],
          conflictedCriticalClaimIds: [],
          closureCoverageState: "PARTIAL",
        },
      },
    } as any;

    const readback = projectPostWriteGoalDagReevaluationV1(authority as any, f.payload, graph, Date.parse("2026-10-04T00:00:10.000Z"));
    expect(readback).toMatchObject({
      schemaVersion: 1,
      state: "COMPILED",
      executionAuthority: "NONE",
      scope: { jobId: ids.jobId, executionRunId: ids.executionRunId, candidateContentDigest: f.job.terminalResult.candidateContentDigest },
      disposition: "VERIFICATION_REQUIRED",
    });
    expect(readback.lanes).toEqual(expect.arrayContaining([
      expect.objectContaining({ laneId: "writer:goal", mode: "WRITER", status: "PASS" }),
      expect.objectContaining({ laneId: "readonly:candidate-claim", mode: "READONLY", status: "PASS" }),
      expect.objectContaining({ laneId: "verifier:candidate-obligation", mode: "VERIFIER", status: "BLOCKED", dependencies: ["writer:goal"] }),
    ]));
    expect(readback.lanes.some(lane => lane.status === "READY" || lane.status === "RUNNING")).toBe(false);
    expect(readback.blockers).toContain("POST_WRITE_REEVALUATION_HAS_NO_EXECUTION_AUTHORITY");
    expect(readback.sourceGraphDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(readback.sourceSnapshotDigest).toMatch(/^[a-f0-9]{64}$/u);

    const missingClaim = projectPostWriteGoalDagReevaluationV1(authority as any,
      f.payload, { ...graph, claims: [] }, Date.parse("2026-10-04T00:00:11.000Z"));
    expect(missingClaim.state).toBe("NOT_PROVEN");
    expect(missingClaim.executionAuthority).toBe("NONE");
  });

  it("does not reuse Goal-wide generic evidence as exact terminal-candidate evidence", async () => {
    const f = v2Fixture();
    const genericPayload: GoalContractPayloadV2 = {
      ...f.payload,
      proofObligations: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", acceptableEvidenceClasses: ["TEST"],
        freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true } }],
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{ obligationId: "candidate-obligation",
        verification: { verifierId: "planloop.test.readonly.v1", verifierVersion: "1.0.0", verifierPolicyVersion: "readonly-test-v1",
          typedParameters: {}, expectedResult: { status: "PASS" }, freeFormCommand: false } }] } },
    };
    f.v2Version.contractPayload = genericPayload;
    f.v2Version.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(genericPayload, 2)).digest("hex");
    const authority = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    const graph = {
      goalId: ids.goalId,
      claims: [{ id: "persisted-candidate-claim", claimKey: "candidate-claim", proposition: genericPayload.acceptanceClaims[0].proposition,
        scope: genericPayload.acceptanceClaims[0].scope, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
      evidenceItems: [{ id: "generic-evidence", evidenceClass: "TEST", payloadDigest: "c".repeat(64), observedAt: "2026-10-04T00:00:02.000Z" }],
      verifications: [{ id: "generic-verification", claimId: "persisted-candidate-claim", epistemicState: "SUPPORTED",
        classificationReason: "NONE", sourceV1State: null, evidenceItemIds: ["generic-evidence"], evaluatedAt: "2026-10-04T00:00:02.000Z",
        verifierId: "planloop.test.readonly.v1", verifierVersion: "1.0.0", independent: true, complete: true, fresh: true,
        obligationIds: ["candidate-obligation"] }],
      edges: [], evidenceDependencyApplicability: [],
      claimEvidenceApplicability: [{ claimId: "persisted-candidate-claim", evidenceIds: ["generic-evidence"], obligationIds: ["candidate-obligation"],
        applicability: "REUSABLE", reasons: ["GENERIC_GOAL_SCOPE_REUSABLE"], contentDigest: "d".repeat(64) }],
      goalClaimCoverage: { state: "PROJECTED", goalVersionId: ids.goalVersionId, goalVersionDigest: f.v2Version.contractDigest,
        semanticRevision: 21, projection: { coverageNumerator: 1, coverageDenominator: 1, coverageRatio: 1, coverageState: "COMPLETE",
          unresolvedRequiredClaimIds: [], conflictedRequiredClaimIds: [], requiredObligationCount: 1, satisfiedObligationCount: 1,
          obligationCoverageRatio: 1, unresolvedObligationIds: [], conflictedCriticalClaimIds: [], closureCoverageState: "COMPLETE" } },
    } as any;
    const readback = projectPostWriteGoalDagReevaluationV1(authority as any, genericPayload, graph, Date.parse("2026-10-04T00:00:10.000Z"));
    expect(readback.state).toBe("COMPILED");
    expect(readback.disposition).toBe("VERIFICATION_REQUIRED");
    expect(readback.evidenceReuseEliminations).toEqual([]);
    expect(readback.lanes).toEqual(expect.arrayContaining([
      expect.objectContaining({ laneId: "verifier:candidate-obligation", status: "BLOCKED" }),
    ]));
  });

  it("does not accept COMPLETE coverage for a required Claim with no proof Obligation", async () => {
    const f = v2Fixture();
    const contractWithoutObligation: GoalContractPayloadV2 = {
      ...f.payload,
      acceptanceClaims: [...f.payload.acceptanceClaims, { claimId: "required-without-proof", proposition: "still required", scope: { kind: "feature" },
        required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
    };
    f.v2Version.contractPayload = contractWithoutObligation;
    f.v2Version.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractWithoutObligation, 2)).digest("hex");
    const authority = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    const readback = projectPostWriteGoalDagReevaluationV1(authority as any, contractWithoutObligation, {
      goalId: ids.goalId,
      claims: [],
      evidenceItems: [],
      verifications: [],
      claimEvidenceApplicability: [],
      goalClaimCoverage: { state: "PROJECTED", goalVersionId: ids.goalVersionId, goalVersionDigest: f.v2Version.contractDigest,
        semanticRevision: 22, projection: { coverageNumerator: 2, coverageDenominator: 2, coverageRatio: 1, coverageState: "COMPLETE",
          unresolvedRequiredClaimIds: [], conflictedRequiredClaimIds: [], requiredObligationCount: 1, satisfiedObligationCount: 1,
          obligationCoverageRatio: 1, unresolvedObligationIds: [], conflictedCriticalClaimIds: [], closureCoverageState: "COMPLETE" } },
    } as any, Date.parse("2026-10-04T00:00:13.000Z"));
    expect(readback.state).toBe("NOT_PROVEN");
    expect(readback.blockers).toContain("REQUIRED_CLAIM_PROOF_OBLIGATION_MISSING");
  });

  it("keeps post-write DAG NOT_PROVEN when any applicable Obligation lacks an executable Verifier binding", async () => {
    const f = v2Fixture();
    const incompletePayload = {
      ...f.payload,
      proofObligations: [...f.payload.proofObligations, {
        obligationId: "unbound-obligation", claimId: "candidate-claim", acceptableEvidenceClasses: ["TEST"],
        freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true },
      }],
    };
    f.v2Version.contractPayload = incompletePayload;
    f.v2Version.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(incompletePayload, 2)).digest("hex");
    const authority = await readCandidateVerifierAuthority(f.prisma, f.custody, input);
    const graph = {
      goalId: ids.goalId,
      claims: [{ id: "persisted-candidate-claim", claimKey: "candidate-claim", proposition: f.payload.acceptanceClaims[0].proposition,
        scope: f.payload.acceptanceClaims[0].scope, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
      evidenceItems: [], verifications: [], edges: [], evidenceDependencyApplicability: [],
      claimEvidenceApplicability: [{ claimId: "persisted-candidate-claim", evidenceIds: [], obligationIds: ["candidate-obligation", "unbound-obligation"],
        applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_MISSING"], contentDigest: "a".repeat(64) }],
      goalClaimCoverage: { state: "PROJECTED", goalVersionId: ids.goalVersionId, goalVersionDigest: f.v2Version.contractDigest,
        semanticRevision: 20, projection: { coverageNumerator: 0, coverageDenominator: 1, coverageRatio: 0, coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["persisted-candidate-claim"], conflictedRequiredClaimIds: [], requiredObligationCount: 2,
          satisfiedObligationCount: 0, obligationCoverageRatio: 0, unresolvedObligationIds: ["candidate-obligation", "unbound-obligation"],
          conflictedCriticalClaimIds: [], closureCoverageState: "PARTIAL" } },
    } as any;
    const readback = projectPostWriteGoalDagReevaluationV1(authority as any, incompletePayload, graph, Date.parse("2026-10-04T00:00:12.000Z"));
    expect(readback.state).toBe("NOT_PROVEN");
    expect(readback.executionAuthority).toBe("NONE");
    expect(readback.blockers).toContain("POST_WRITE_VERIFIER_BINDING_MISSING");
  });

  it.each(["missing", "unknown obligation", "non-TEST", "duplicate", "free form"])("never executes a V2 %s mapping", async variant => {
    const f = v2Fixture(); const p = f.payload as any;
    if (variant === "missing") delete p.verificationPolicy.executableVerifierBindingsV1;
    if (variant === "unknown obligation") p.verificationPolicy.executableVerifierBindingsV1.bindings[0].obligationId = "other";
    if (variant === "non-TEST") p.proofObligations[0].acceptableEvidenceClasses = ["LOG"];
    if (variant === "duplicate") p.verificationPolicy.executableVerifierBindingsV1.bindings.push(p.verificationPolicy.executableVerifierBindingsV1.bindings[0]);
    if (variant === "free form") p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.freeFormCommand = true;
    // Simulate corrupt persisted JSON without using the validating write parser.
    f.v2Version.contractDigest = createHash("sha256").update(canonicalJson({ contractPayload: p, contractSchemaVersion: 2 })).digest("hex");
    await expect(readCandidateVerifierAuthority(f.prisma, f.custody, input)).rejects.toThrow();
    expect(f.custody.listEvents).not.toHaveBeenCalled();
  });

  it("delivers the V2 explicit projection through the authenticated readonly product GET", async () => {
    const f = v2Fixture();
    const capability = { sessionId: ids.sessionId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId,
      deviceId: ids.deviceId, authorityRevision: 4, activeGoalRef: "provider-goal", scope: ["readonly_filesystem"] };
    const app = buildCloudApp({ providerStore: {} as any, deviceStore: {} as any,
      controlPlaneStore: { introspectCapability: vi.fn(async () => capability) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }), goalBindingPrisma: f.prisma, writerLeaseCustody: f.custody });
    try {
      const response = await app.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${ids.jobId}&executionRunId=${ids.executionRunId}`,
        headers: { authorization: "Bearer candidate-verifier-readonly-v2-capability-fixture" } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).not.toHaveProperty("goalContractPayload");
      expect(response.json()).toMatchObject({ contractSchemaVersion: 2, contractDigest: f.v2Version.contractDigest,
        proofObligationBindings: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
        candidateIntegrityApprovedRuntimeV1: { schemaVersion: 1, state: "UNAVAILABLE" },
        candidateIntegrityRunEvidenceReadbackV1: {
          schemaVersion: 1,
          state: "NOT_PROVEN",
          producerCompletion: "NOT_PROVEN",
          attemptAttribution: "NOT_PROVEN",
          sourceSnapshotDigest: null,
          evidence: [],
        },
        postWriteGoalCoverageReadbackV1: {
          schemaVersion: 1,
          state: "NOT_PROVEN",
          scope: { jobId: ids.jobId, executionRunId: ids.executionRunId },
          sourceSnapshotDigest: null,
          coverage: null,
        },
        postWriteGoalDagReevaluationV1: {
          schemaVersion: 1,
          state: "NOT_PROVEN",
          executionAuthority: "NONE",
          scope: { jobId: ids.jobId, executionRunId: ids.executionRunId },
          semanticRevision: null,
          sourceGraphDigest: null,
          sourceSnapshotDigest: null,
          disposition: "NOT_PROVEN",
          lanes: [],
        },
      });
      expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it("authenticates the product GET and rejects stale or missing capability without mutating Cloud", async () => {
    const f = fixture();
    const capability = { sessionId: ids.sessionId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId,
      deviceId: ids.deviceId, authorityRevision: 4, activeGoalRef: "provider-goal", scope: ["readonly_filesystem"] };
    const store = { introspectCapability: vi.fn(async (_hash: string, _now: number) => capability) };
    const app = buildCloudApp({ providerStore: {} as any, deviceStore: {} as any, controlPlaneStore: store as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }), goalBindingPrisma: f.prisma, writerLeaseCustody: f.custody });
    try {
      const url = `/v1/control-capabilities/goal-repo-bindings/current/${ids.sessionId}/candidate-verifier?jobId=${ids.jobId}&executionRunId=${ids.executionRunId}`;
      const token = "candidate-verifier-readonly-capability-fixture";
      const request = { method: "GET" as const, url, headers: { authorization: `Bearer ${token}` } };
      const response = await app.inject(request);
      expect(response.statusCode).toBe(200); expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toMatchObject({ jobId: ids.jobId, executionRunId: ids.executionRunId });
      expect(response.json()).not.toHaveProperty("candidateIntegrityApprovedRuntimeV1");
      expect(store.introspectCapability.mock.calls[0][0]).not.toBe(token);
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
      for (const key of ["sessionId", "workspaceId", "repositoryId", "deviceId", "authorityRevision"]) {
        const original = (capability as any)[key]; (capability as any)[key] = "mismatch";
        expect((await app.inject(request)).statusCode).toBe(401); (capability as any)[key] = original;
      }
      capability.scope = [];
      expect((await app.inject(request)).statusCode).toBe(401);
      expect((await app.inject({ ...request, url: url + "&qemuExecutablePath=/arbitrary" })).statusCode).toBe(400);
    } finally { await app.close(); }
  });
});
