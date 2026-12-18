import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseExecutionOwnerV2Request, parseExecutionOwnerV2Response } from "../src/executionOwnerProtocolV2.js";
import { canonicalGoalVersionBytes, canonicalJson } from "../src/goalBinding.js";
import { parseGoalContractV2Payload } from "../src/goalContractV2.js";
import { compileGoalToContinuationDag, type GoalContinuationDagCompilerInput } from "../src/goalContinuationDagCompilerV1.js";

const now = Date.parse("2026-10-03T00:00:10.000Z");
const candidateContentDigest = "f".repeat(64);

function releaseRequest(candidateDigest?: string, includeWorkspaceObservation = false) {
  const terminalProof = {
    threadId: "thread-1",
    turnId: "turn-1",
    status: "completed",
    expectedLeaseDigest: "a".repeat(64),
    terminalProofDigest: "b".repeat(64),
    canonicalHead: "c".repeat(40),
    changedPathsDigest: "d".repeat(64),
    testSummary: null,
    buildSummary: null,
    ...(candidateDigest !== undefined ? { candidateContentDigest: candidateDigest } : {}),
    ...(includeWorkspaceObservation ? {
      workspaceObservation: {
        branchRef: "goal/run-1",
        worktreeStatusDigest: "1".repeat(64),
        worktreeState: "DIRTY",
        indexState: "EMPTY",
        currentHead: "c".repeat(40),
        workspaceIdentity: { pathDigest: "2".repeat(64), device: "1", inode: "42" },
      },
    } : {}),
  };
  return {
    protocolVersion: 2,
    requestId: "11111111-1111-4111-8111-111111111111",
    operation: "execution.authority.release",
    requestedAt: "2026-10-03T00:00:00.000Z",
    requestExpiresAt: "2026-10-03T00:00:30.000Z",
    identity: {
      bindingId: "binding-1",
      admissionRequestId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "33333333-3333-4333-8333-333333333333",
      sessionId: "44444444-4444-4444-8444-444444444444",
      deviceId: "55555555-5555-4555-8555-555555555555",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      goalId: "77777777-7777-4777-8777-777777777777",
      authorityRevision: 3,
      executionRunId: "run-1",
      goalVersionId: "88888888-8888-4888-8888-888888888888",
      planVersionId: "99999999-9999-4999-8999-999999999999",
      repositoryBindingId: "repository-binding-1",
      leaseId: "lease-1",
      scopeDigest: "e".repeat(64),
      expectedHead: "c".repeat(40),
      epoch: 4,
      fencingToken: 5,
    },
    terminalProof,
  };
}

function runtimeContextFixture(includeNonApplicableClaim = false) {
  const base = releaseRequest();
  const request = parseExecutionOwnerV2Request({
    protocolVersion: 2, requestId: base.requestId, operation: "execution.runtime-context.read",
    requestedAt: base.requestedAt, requestExpiresAt: base.requestExpiresAt, identity: base.identity,
    requestedPaths: ["src"],
  }, now);
  if (request.operation !== "execution.runtime-context.read") throw new Error("unexpected operation");
  const organizationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const contract = parseGoalContractV2Payload({
    objective: "Complete the approved Goal.",
    acceptanceClaims: [
      { claimId: "claim-1", proposition: "The change is verified.", scope: { repository: "repo-1" }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" },
      ...(includeNonApplicableClaim ? [{ claimId: "claim-not-applicable", proposition: "A non-applicable condition stays excluded.", scope: { repository: "repo-1" }, required: false, criticality: "OPTIONAL" as const, applicability: "NOT_APPLICABLE" as const }] : []),
    ],
    proofObligations: [{ obligationId: "proof-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
    constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
  });
  const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
  const action = "Implement the approved change";
  const scopeApprovalId = "scope-approval-1";
  const compilerInput = {
    boundary: {
      contractVersion: 1,
      goal: { goalId: request.identity.goalId, goalVersionId: request.identity.goalVersionId, goalVersionDigest, contractSchemaVersion: 2 },
      intent: { intentId: "intent-1", revisionId: "revision-1", revisionNumber: 1, state: "INTENT_READY" },
      request: { action, source: "USER", authorityKind: "USER_DELEGATION", authorityRef: scopeApprovalId, admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
      executionClass: "WRITER", reviewDepth: "STANDARD", deliverable: action,
      sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL", scope: ["src"], mutationAllowed: true,
      materialActionAllowed: false, stopConditions: [], executionAuthorized: false,
    },
    goalVersion: { goalId: request.identity.goalId, goalVersionId: request.identity.goalVersionId, contractDigest: goalVersionDigest, contractSchemaVersion: 2 },
    repositoryIdentity: { repositoryId: request.identity.repositoryId, repositoryBindingId: request.identity.repositoryBindingId, expectedHead: request.identity.expectedHead },
    contractPayload: contract,
    coverageIdentity: { goalVersionId: request.identity.goalVersionId, goalVersionDigest, semanticRevision: 1 },
    coverage: {}, claimBindings: [], obligationEvidence: [], repairableClaimIds: [],
    authority: { valid: true, authorityRevision: request.identity.authorityRevision, sourceWriterId: request.identity.leaseId, allowedScope: ["src"], allowedCapabilities: ["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE"], materialOperation: null },
    sourceReadbackV1: { contractVersion: 1, source: "CLOUD_GOAL_CLAIM_GRAPH", observedAt: "2026-10-03T00:00:00.000Z", organizationId,
      workspaceId: request.identity.workspaceId, sessionId: request.identity.sessionId, deviceId: request.identity.deviceId,
      repositoryId: request.identity.repositoryId, goalId: request.identity.goalId, goalVersionId: request.identity.goalVersionId,
      goalVersionDigest, repositoryBindingId: request.identity.repositoryBindingId, executionJobId: "job-1",
      executionRunId: request.identity.executionRunId, writerLeaseId: request.identity.leaseId, authorityRevision: request.identity.authorityRevision },
  };
  function envelope(value: unknown, canonical = true) {
    const bytes = Buffer.from(canonical ? canonicalJson(value) : JSON.stringify(value, null, 2), "utf8");
    return { contractVersion: 1, payloadDigest: createHash("sha256").update(bytes).digest("hex"), payloadBase64: bytes.toString("base64") };
  }
  const continuationAuthority = {
    contractVersion: 1, approvedByUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", approvedAt: "2026-10-03T00:00:00.000Z",
    goalVersionId: request.identity.goalVersionId, goalVersionDigest,
    acceptanceCriteria: contract.acceptanceClaims.map(claim => ({ criterionId: claim.claimId, required: claim.required })),
    goalDagCompilerInput: envelope(compilerInput),
  };
  const trustedIntent = {
    organizationId, workspaceId: request.identity.workspaceId, goalId: request.identity.goalId,
    goalVersionId: request.identity.goalVersionId, planVersionId: request.identity.planVersionId,
    repositoryBindingId: request.identity.repositoryBindingId, executionRunId: request.identity.executionRunId,
    writerLeaseId: request.identity.leaseId, scopeApprovalId, scopeDigest: request.identity.scopeDigest,
    expectedHead: request.identity.expectedHead, requestedPaths: ["src"], action, operationClass: "SOURCE_MUTATION",
    executionRequest: { goal: request.identity.goalId, action, scope: ["src"], source: "USER", authority: { kind: "USER_DELEGATION", verified: true, authorityRef: scopeApprovalId }, materialGate: "NONE" },
    continuationAuthority,
  };
  const response = { protocolVersion: 2, requestId: request.requestId, operation: request.operation, result: "OK",
    payload: { trustedIntent, capabilityPolicyV2: {}, branchRef: "goal/run-1" } };
  return { request, response, compilerInput, envelope };
}

function repairProjectionFixture(overrides: {
  includeNonApplicableClaim?: boolean;
  allowedCapabilities?: readonly string[];
  repairableClaimIds?: readonly string[];
  claimBindings?: readonly { contractClaimId: string; persistedClaimId: string }[];
  unresolvedRequiredClaimIds?: readonly string[];
  unresolvedObligationIds?: readonly string[];
} = {}) {
  const f = runtimeContextFixture(overrides.includeNonApplicableClaim ?? false);
  const compilerInput = {
    ...f.compilerInput,
    boundary: { ...f.compilerInput.boundary, executionClass: "REPAIR" },
    coverage: {
      coverageNumerator: 0, coverageDenominator: 1, coverageRatio: 0, coverageState: "PARTIAL",
      unresolvedRequiredClaimIds: [...(overrides.unresolvedRequiredClaimIds ?? ["persisted-claim-1"])], conflictedRequiredClaimIds: [],
      requiredObligationCount: 1, satisfiedObligationCount: 0, obligationCoverageRatio: 0,
      unresolvedObligationIds: [...(overrides.unresolvedObligationIds ?? ["proof-1"])], conflictedCriticalClaimIds: [], closureCoverageState: "PARTIAL",
    },
    claimBindings: [...(overrides.claimBindings ?? [{ contractClaimId: "claim-1", persistedClaimId: "persisted-claim-1" }])],
    repairableClaimIds: [...(overrides.repairableClaimIds ?? ["persisted-claim-1"])],
    authority: {
      ...f.compilerInput.authority,
      allowedCapabilities: [...(overrides.allowedCapabilities ?? [
        "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD", "AUTO_REPAIR", "INDEPENDENT_VERIFIER",
      ])],
    },
  };
  const response = structuredClone(f.response);
  response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput = f.envelope(compilerInput);
  return { ...f, response, compilerInput };
}

describe("Execution Owner V2 continuation authority", () => {
  it("preserves legacy runtime responses without continuation authority", () => {
    const f = runtimeContextFixture();
    const response = structuredClone(f.response);
    delete (response.payload.trustedIntent as Partial<typeof response.payload.trustedIntent>).continuationAuthority;
    const parsed = parseExecutionOwnerV2Response(response, f.request);
    expect(parsed.result).toBe("OK");
    if (parsed.result !== "OK") throw new Error("unexpected response");
    expect(parsed.payload.trustedIntent).not.toHaveProperty("continuationAuthority");
  });

  it("preserves a bound continuation authority and canonical DAG envelope", () => {
    const f = runtimeContextFixture();
    const parsed = parseExecutionOwnerV2Response(f.response, f.request);
    expect(parsed.result).toBe("OK");
    if (parsed.result !== "OK") throw new Error("unexpected response");
    expect(parsed.payload.trustedIntent).toMatchObject({ continuationAuthority: f.response.payload.trustedIntent.continuationAuthority });
  });

  it("accepts a Cloud-bound repair lane only with AUTO_REPAIR and persisted repair targets", () => {
    const f = repairProjectionFixture();
    const parsed = parseExecutionOwnerV2Response(f.response, f.request);
    expect(parsed.result).toBe("OK");
    if (parsed.result !== "OK") throw new Error("unexpected response");
    expect(parsed.payload).toMatchObject({
      trustedIntent: {
        continuationAuthority: {
          goalDagCompilerInput: {
            payloadDigest: f.response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput.payloadDigest,
          },
        },
      },
    });
  });

  it("compiles the accepted Cloud repair projection into a READY REPAIR lane", () => {
    const f = repairProjectionFixture();
    const parsed = parseExecutionOwnerV2Response(f.response, f.request);
    expect(parsed.result).toBe("OK");
    const envelope = f.response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput;
    const compilerInput = JSON.parse(Buffer.from(envelope.payloadBase64, "base64").toString("utf8")) as GoalContinuationDagCompilerInput;
    const compilation = compileGoalToContinuationDag(compilerInput);
    expect(compilation.state).toBe("COMPILED");
    expect(compilation.lanes.find(lane => lane.laneId === "repair:goal")).toMatchObject({
      mode: "REPAIR", status: "READY", repairable: true, materialGate: false,
    });
  });

  it("rejects repair projections without AUTO_REPAIR or fully mapped unique targets", () => {
    const invalid = [
      repairProjectionFixture({ allowedCapabilities: ["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"] }),
      repairProjectionFixture({ allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "AUTO_REPAIR"] }),
      repairProjectionFixture({ allowedCapabilities: ["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "AUTO_REPAIR"] }),
      repairProjectionFixture({ repairableClaimIds: [] }),
      repairProjectionFixture({ repairableClaimIds: ["unknown-persisted-claim"] }),
      repairProjectionFixture({ repairableClaimIds: ["persisted-claim-1", "persisted-claim-1"] }),
      repairProjectionFixture({ claimBindings: [] }),
      repairProjectionFixture({ unresolvedRequiredClaimIds: ["unbound-persisted-claim"] }),
      repairProjectionFixture({ unresolvedObligationIds: ["unknown-obligation"] }),
      repairProjectionFixture({
        includeNonApplicableClaim: true,
        claimBindings: [
          { contractClaimId: "claim-1", persistedClaimId: "persisted-claim-1" },
          { contractClaimId: "claim-not-applicable", persistedClaimId: "persisted-claim-2" },
        ],
      }),
    ];
    for (const f of invalid) {
      expect(() => parseExecutionOwnerV2Response(f.response, f.request)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    }
  });

  it("keeps the mutation execution-class allowlist closed to WRITER and REPAIR", () => {
    const f = runtimeContextFixture();
    const compilerInput = {
      ...f.compilerInput,
      boundary: { ...f.compilerInput.boundary, executionClass: "VERIFIER" },
    };
    const response = structuredClone(f.response);
    response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput = f.envelope(compilerInput);
    expect(() => parseExecutionOwnerV2Response(response, f.request)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  });

  it("accepts a bound continuation authority without an optional DAG envelope", () => {
    const f = runtimeContextFixture();
    const response = structuredClone(f.response);
    delete (response.payload.trustedIntent.continuationAuthority as Partial<typeof response.payload.trustedIntent.continuationAuthority>).goalDagCompilerInput;
    expect(parseExecutionOwnerV2Response(response, f.request).result).toBe("OK");
  });

  it("rejects malformed authority, unknown fields, bad envelope encoding and forged digest", () => {
    const f = runtimeContextFixture();
    const variants = Array.from({ length: 7 }, () => structuredClone(f.response));
    variants[0].payload.trustedIntent.continuationAuthority.goalVersionId = "99999999-9999-4999-8999-999999999999";
    variants[1].payload.trustedIntent.continuationAuthority.approvedByUserId = "not-a-uuid";
    variants[2].payload.trustedIntent.continuationAuthority.acceptanceCriteria.push({ criterionId: "claim-1", required: true });
    Object.assign(variants[3].payload.trustedIntent.continuationAuthority, { extra: true });
    variants[4].payload.trustedIntent.continuationAuthority.goalDagCompilerInput.payloadBase64 = "!!!";
    variants[5].payload.trustedIntent.continuationAuthority.goalDagCompilerInput.payloadDigest = "f".repeat(64);
    variants[6].payload.trustedIntent.continuationAuthority.goalDagCompilerInput = f.envelope(f.compilerInput, false);
    for (const response of variants) expect(() => parseExecutionOwnerV2Response(response, f.request)).toThrow();
  });

  it("rejects a canonically rehashed DAG whose source identity or Goal contract differs", () => {
    const f = runtimeContextFixture();
    const changedSession = structuredClone(f.compilerInput);
    changedSession.sourceReadbackV1.sessionId = "99999999-9999-4999-8999-999999999999";
    const response = structuredClone(f.response);
    response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput = f.envelope(changedSession);
    expect(() => parseExecutionOwnerV2Response(response, f.request)).toThrow();

    const changedContract = structuredClone(f.compilerInput);
    changedContract.contractPayload.objective = "A different goal";
    response.payload.trustedIntent.continuationAuthority.goalDagCompilerInput = f.envelope(changedContract);
    expect(() => parseExecutionOwnerV2Response(response, f.request)).toThrow();
  });
});
describe("Execution Owner Protocol V2 candidate identity handoff", () => {
  it("accepts an exact Job-bound read-only Candidate Integrity snapshot and rejects mismatched Run scope", () => {
    const base = releaseRequest();
    const identity = {
      ...base.identity,
      executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      repositoryBindingId: "12121212-1212-4212-8212-121212121212",
    };
    const request = {
      protocolVersion: 2,
      requestId: base.requestId,
      operation: "execution.candidate-integrity.readback",
      requestedAt: base.requestedAt,
      requestExpiresAt: base.requestExpiresAt,
      identity,
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    };
    const parsed = parseExecutionOwnerV2Request(request, now);
    expect(parsed.operation).toBe("execution.candidate-integrity.readback");
    if (parsed.operation !== "execution.candidate-integrity.readback") throw new Error("unexpected operation");
    expect(parsed.jobId).toBe(request.jobId);
    const verify = parseExecutionOwnerV2Request({ ...request, operation: "execution.candidate-integrity.verify" }, now);
    expect(verify.operation).toBe("execution.candidate-integrity.verify");
    if (verify.operation !== "execution.candidate-integrity.verify") throw new Error("unexpected operation");
    expect(verify.jobId).toBe(request.jobId);
    expect(() => parseExecutionOwnerV2Request({ ...request, operation: verify.operation, requestedPaths: ["src"] }, now))
      .toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
    expect(() => parseExecutionOwnerV2Request({ ...request, operation: verify.operation, jobId: "invalid" }, now))
      .toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");

    const readback = {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: {
        organizationId: "11111111-1111-4111-8111-111111111111",
        workspaceId: request.identity.workspaceId,
        sessionId: request.identity.sessionId,
        goalId: request.identity.goalId,
        goalVersionId: request.identity.goalVersionId,
        repositoryId: request.identity.repositoryId,
        repositoryBindingId: request.identity.repositoryBindingId,
        authorityRevision: request.identity.authorityRevision,
        jobId: request.jobId,
        executionRunId: identity.executionRunId,
      },
      readbackAt: "2026-10-03T00:00:02.000Z",
      sourceSnapshotDigest: "a".repeat(64),
      candidateIntegrityEvidenceCount: 0,
      matchingRunEvidenceCount: 0,
      producerCompletion: "NOT_PROVEN",
      attemptAttribution: "NOT_PROVEN",
      evidence: [],
    };
    const postWriteGoalDagReevaluationV1 = {
      schemaVersion: 1,
      state: "NOT_PROVEN",
      executionAuthority: "NONE",
      scope: {
        organizationId: "11111111-1111-4111-8111-111111111111",
        workspaceId: request.identity.workspaceId,
        sessionId: request.identity.sessionId,
        membershipId: "abababab-abab-4bab-8bab-abababababab",
        deviceId: request.identity.deviceId,
        goalId: request.identity.goalId,
        goalVersionId: request.identity.goalVersionId,
        repositoryId: request.identity.repositoryId,
        repositoryBindingId: identity.repositoryBindingId,
        authorityRevision: request.identity.authorityRevision,
        jobId: request.jobId,
        executionRunId: identity.executionRunId,
        writerLeaseId: request.identity.leaseId,
        writerEpoch: request.identity.epoch,
        writerFencingToken: request.identity.fencingToken,
        terminalProofDigest: "b".repeat(64),
        candidateContentDigest,
      },
      goalVersionDigest: "c".repeat(64),
      semanticRevision: null,
      readbackAt: "2026-10-03T00:00:02.000Z",
      sourceGraphDigest: null,
      evidenceFreshUntil: null,
      sourceSnapshotDigest: null,
      disposition: "NOT_PROVEN",
      lanes: [],
      laneBlockers: {},
      blockers: [],
      evidenceReuseEliminations: [],
    };
    const parsedPostWrite = parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { state: "RECORDED", candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1 },
    }, parsed);
    expect(parsedPostWrite.result).toBe("OK");
    if (parsedPostWrite.result === "OK") expect(parsedPostWrite.payload.state).toBe("RECORDED");
    const verified = parseExecutionOwnerV2Response({
      protocolVersion: 2, requestId: verify.requestId, operation: verify.operation, result: "OK",
      payload: { state: "RECORDED", candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1 },
    }, verify);
    expect(verified).toEqual({ ...parsedPostWrite, operation: verify.operation });
    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2, requestId: verify.requestId, operation: parsed.operation, result: "OK",
      payload: { state: "RECORDED", candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1 },
    }, verify)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { state: "UNKNOWN", candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1 },
    }, parsed)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    const absent = parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { state: "ABSENT", readbackAt: "2026-10-03T00:00:02.000Z" },
    }, parsed);
    expect(absent.result).toBe("OK");
    if (absent.result === "OK") expect(absent.payload).toEqual({ state: "ABSENT", readbackAt: "2026-10-03T00:00:02.000Z" });

    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { state: "ABSENT", readbackAt: "2026-10-02T23:59:59.000Z" },
    }, parsed)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    const mismatchedRun = structuredClone(readback);
    mismatchedRun.scope.executionRunId = "99999999-9999-4999-8999-999999999999";
    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { candidateIntegrityRunEvidenceReadbackV1: mismatchedRun },
    }, parsed)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2, requestId: verify.requestId, operation: verify.operation, result: "OK",
      payload: { candidateIntegrityRunEvidenceReadbackV1: mismatchedRun },
    }, verify)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    const mismatchedGoalDag = structuredClone(postWriteGoalDagReevaluationV1);
    mismatchedGoalDag.scope.executionRunId = "99999999-9999-4999-8999-999999999999";
    expect(() => parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: parsed.requestId,
      operation: parsed.operation,
      result: "OK",
      payload: { candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1: mismatchedGoalDag },
    }, parsed)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  });

  it("rejects candidate readback requests with another operation's fields", () => {
    const base = releaseRequest();
    expect(() => parseExecutionOwnerV2Request({
      protocolVersion: 2,
      requestId: base.requestId,
      operation: "execution.candidate-integrity.readback",
      requestedAt: base.requestedAt,
      requestExpiresAt: base.requestExpiresAt,
      identity: base.identity,
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      requestedPaths: ["src"],
    }, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });

  it("preserves the exact candidate content digest on the terminal release proof", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(candidateContentDigest), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.candidateContentDigest).toBe(candidateContentDigest);
  });

  it("binds record and release acknowledgements to their separate Cloud transitions", () => {
    const source = releaseRequest(candidateContentDigest);
    const terminal = parseExecutionOwnerV2Request({ ...source, operation: "execution.authority.terminal" }, now);
    const release = parseExecutionOwnerV2Request(source, now);
    const leaseIdentity = { leaseId: source.identity.leaseId, epoch: source.identity.epoch, fencingToken: source.identity.fencingToken };
    const response = {
      protocolVersion: 2, requestId: source.requestId, operation: terminal.operation, result: "OK",
      payload: { ...leaseIdentity, terminalRecorded: true, released: false },
    };
    expect(parseExecutionOwnerV2Response(response, terminal).result).toBe("OK");
    expect(() => parseExecutionOwnerV2Response({
      ...response, payload: { ...response.payload, released: true },
    }, terminal)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const releaseResponse = {
      ...response, operation: release.operation, payload: { ...leaseIdentity, released: true },
    };
    expect(parseExecutionOwnerV2Response(releaseResponse, release).result).toBe("OK");
    expect(() => parseExecutionOwnerV2Response({
      ...releaseResponse, payload: { ...releaseResponse.payload, fencingToken: leaseIdentity.fencingToken + 1 },
    }, release)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  });

  it("rejects a Companion-supplied integration custody revision on release", () => {
    const request = releaseRequest(candidateContentDigest);
    Object.assign(request.terminalProof, { integrationCustodyRevision: 9 });
    expect(() => parseExecutionOwnerV2Request(request, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });

  it("rejects a malformed candidate digest", () => {
    expect(() => parseExecutionOwnerV2Request(releaseRequest("not-a-sha256"), now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });

  it("keeps the candidate digest optional for legacy terminal proofs", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.candidateContentDigest).toBeUndefined();
  });

  it("preserves exact isolated workspace metadata on the terminal proof", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(candidateContentDigest, true), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.workspaceObservation?.branchRef).toBe("goal/run-1");
    expect(request.terminalProof.workspaceObservation?.workspaceIdentity?.inode).toBe("42");
  });

  it("rejects isolated workspace evidence that does not bind to terminal HEAD", () => {
    const malformed = releaseRequest(candidateContentDigest, true);
    if (malformed.terminalProof.workspaceObservation) malformed.terminalProof.workspaceObservation.currentHead = "9".repeat(40);
    expect(() => parseExecutionOwnerV2Request(malformed, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });
});

describe("Execution Owner Protocol V2 PM acceptance readback", () => {
  function request() {
    const base = releaseRequest();
    return parseExecutionOwnerV2Request({
      protocolVersion: 2,
      requestId: base.requestId,
      operation: "execution.pm-acceptance.readback",
      requestedAt: base.requestedAt,
      requestExpiresAt: base.requestExpiresAt,
      identity: { ...base.identity, repositoryBindingId: "12121212-1212-4212-8212-121212121212" },
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }, now);
  }

  function readbackAcceptance(pmRequest: Extract<ReturnType<typeof request>, { operation: "execution.pm-acceptance.readback" }>) {
    return {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
      organizationId: "11111111-1111-4111-8111-111111111111",
      workspaceId: pmRequest.identity.workspaceId,
      goalId: pmRequest.identity.goalId,
      jobId: pmRequest.jobId,
      goalVersionId: pmRequest.identity.goalVersionId,
      repositoryBindingId: pmRequest.identity.repositoryBindingId,
      repositoryId: pmRequest.identity.repositoryId,
      deviceId: pmRequest.identity.deviceId,
      executionRunId: pmRequest.identity.executionRunId,
      terminalProofDigest: "a".repeat(64),
      reviewedCandidate: {
        custodyRevision: 4,
        baselineCommit: pmRequest.identity.expectedHead,
        candidateContentDigest: "b".repeat(64),
        diffSha256: "c".repeat(64),
        changedPathsDigest: "d".repeat(64),
      },
      decision: "ACCEPTED_WITH_DECLARED_LIMITS",
      acceptedClaimCeiling: "VERIFIED_EVIDENCE",
      decisionDigest: "e".repeat(64),
      auditEventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac",
      decidedAt: "2026-10-03T00:00:05.000Z",
      verifierId: "planloop.qemu.readonly.candidate.v1",
      verifierVersion: "1.1.0",
      evidenceDigest: "f".repeat(64),
    };
  }

  it("accepts exact Job/Run-bound ABSENT and RECORDED projections without elevating a decision", () => {
    const pmRequest = request();
    expect(pmRequest.operation).toBe("execution.pm-acceptance.readback");
    if (pmRequest.operation !== "execution.pm-acceptance.readback") throw new Error("unexpected operation");

    const absent = parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: pmRequest.requestId,
      operation: pmRequest.operation,
      result: "OK",
      payload: { pmAcceptanceReadbackV1: { state: "ABSENT", readbackAt: "2026-10-03T00:00:05.000Z" } },
    }, pmRequest);
    expect(absent.result).toBe("OK");
    if (absent.result !== "OK") throw new Error("unexpected response");
    expect(absent.payload.pmAcceptanceReadbackV1).toEqual({ state: "ABSENT", readbackAt: "2026-10-03T00:00:05.000Z" });

    const recorded = parseExecutionOwnerV2Response({
      protocolVersion: 2,
      requestId: pmRequest.requestId,
      operation: pmRequest.operation,
      result: "OK",
      payload: { pmAcceptanceReadbackV1: {
        state: "RECORDED",
        readbackAt: "2026-10-03T00:00:05.000Z",
        acceptance: readbackAcceptance(pmRequest),
      } },
    }, pmRequest);
    expect(recorded.result).toBe("OK");
    if (recorded.result !== "OK") throw new Error("unexpected response");
    const projection = recorded.payload.pmAcceptanceReadbackV1 as { state: string; acceptance: Record<string, unknown> };
    expect(projection.state).toBe("RECORDED");
    expect(projection.acceptance.decision).toBe("ACCEPTED_WITH_DECLARED_LIMITS");
    expect(projection.acceptance.acceptedClaimCeiling).toBe("VERIFIED_EVIDENCE");
    expect(projection.acceptance).not.toHaveProperty("actorUserId");
    expect(projection.acceptance).not.toHaveProperty("evidenceItemIds");
    expect(projection.acceptance).not.toHaveProperty("verificationId");
  });

  it("rejects scope drift, secret-bearing extra fields, invalid timestamps, and conflicting candidate digests", () => {
    const pmRequest = request();
    if (pmRequest.operation !== "execution.pm-acceptance.readback") throw new Error("unexpected operation");
    const response = (acceptance: Record<string, unknown>, readbackAt = "2026-10-03T00:00:05.000Z") => ({
      protocolVersion: 2,
      requestId: pmRequest.requestId,
      operation: pmRequest.operation,
      result: "OK",
      payload: { pmAcceptanceReadbackV1: { state: "RECORDED", readbackAt, acceptance } },
    });
    const valid = readbackAcceptance(pmRequest);
    const driftedRun = structuredClone(valid);
    driftedRun.executionRunId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    expect(() => parseExecutionOwnerV2Response(response(driftedRun), pmRequest)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    expect(() => parseExecutionOwnerV2Response(response({ ...valid, actorUserId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }), pmRequest))
      .toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    expect(() => parseExecutionOwnerV2Response(response(valid, "2026-10-03T00:00:31.000Z"), pmRequest))
      .toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    expect(() => parseExecutionOwnerV2Response(response({
      ...valid,
      reviewedCandidate: { ...valid.reviewedCandidate, escrowDigest: "9".repeat(64) },
    }), pmRequest)).toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");

    expect(() => parseExecutionOwnerV2Response(response({ ...valid, acceptedClaimCeiling: null }), pmRequest))
      .toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    expect(() => parseExecutionOwnerV2Response(response({ ...valid, acceptedClaimCeiling: "MADE_UP" }), pmRequest))
      .toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const notAccepted = { ...valid, decision: "NOT_ACCEPTED", acceptedClaimCeiling: null };
    expect(parseExecutionOwnerV2Response(response(notAccepted), pmRequest).result).toBe("OK");
    expect(() => parseExecutionOwnerV2Response(response({ ...notAccepted, acceptedClaimCeiling: "VERIFIED_EVIDENCE" }), pmRequest))
      .toThrow("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  });

  it("rejects unrelated request fields on the PM readback operation", () => {
    const base = releaseRequest();
    expect(() => parseExecutionOwnerV2Request({
      protocolVersion: 2,
      requestId: base.requestId,
      operation: "execution.pm-acceptance.readback",
      requestedAt: base.requestedAt,
      requestExpiresAt: base.requestExpiresAt,
      identity: base.identity,
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      terminalProof: base.terminalProof,
    }, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });
});
