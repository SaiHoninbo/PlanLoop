import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CONTINUATION_CAPABILITIES } from "../src/continuationEngine.js";
import { compileGoalToContinuationDag, type GoalContinuationDagCompilerInput, type GoalContinuationDagObservationInputV1 } from "../src/goalContinuationDagCompiler.js";
import { canonicalGoalVersionBytes, parseGoalContractV2Payload, type TypedExecutionBoundaryV1 } from "@planloop/shared-contracts";

const goalId = "goal-1";
const goalVersionId = "goal-version-1";

const contractPayload = {
  objective: "prove one source claim",
  acceptanceClaims: [{ claimId: "claim-1", proposition: "Source behavior matches the requirement.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
  proofObligations: [{ obligationId: "proof-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
  constraints: [], nonGoals: [], stopConditions: ["Stop if authority changes."], verificationPolicy: {
    executableVerifierBindingsV1: {
      schemaVersion: 1,
      bindings: [{
        obligationId: "proof-1",
        verification: {
          verifierId: "planloop.test.readonly.v1",
          verifierVersion: "1.0.0",
          verifierPolicyVersion: "test-readonly-v1",
          typedParameters: {},
          expectedResult: { status: "PASS" },
          freeFormCommand: false,
        },
      }],
    },
  },
};
const contractDigest = createHash("sha256")
  .update(canonicalGoalVersionBytes(parseGoalContractV2Payload(contractPayload), 2))
  .digest("hex");

function boundary(overrides: Partial<TypedExecutionBoundaryV1> = {}): TypedExecutionBoundaryV1 {
  return {
    contractVersion: 1,
    goal: { goalId, goalVersionId, goalVersionDigest: contractDigest, contractSchemaVersion: 2 },
    intent: { intentId: "intent-1", revisionId: "intent-revision-1", revisionNumber: 1, state: "INTENT_READY" },
    request: { action: "Verify the source claim", source: "USER", authorityKind: "USER_DELEGATION", authorityRef: "user-delegation:1", admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
    executionClass: "WRITER",
    reviewDepth: "DEEP",
    deliverable: "A verified local change.",
    sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
    scope: ["src/"],
    mutationAllowed: true,
    materialActionAllowed: false,
    stopConditions: ["Stop if authority changes."],
    executionAuthorized: false,
    ...overrides,
  };
}

function coverage(overrides: Partial<GoalContinuationDagCompilerInput["coverage"]> = {}): GoalContinuationDagCompilerInput["coverage"] {
  return {
    coverageNumerator: 1,
    coverageDenominator: 1,
    coverageRatio: 1,
    coverageState: "COMPLETE",
    unresolvedRequiredClaimIds: [],
    conflictedRequiredClaimIds: [],
    requiredObligationCount: 1,
    satisfiedObligationCount: 1,
    obligationCoverageRatio: 1,
    unresolvedObligationIds: [],
    conflictedCriticalClaimIds: [],
    closureCoverageState: "COMPLETE",
    ...overrides,
  };
}

function base(overrides: Partial<GoalContinuationDagCompilerInput> = {}): GoalContinuationDagCompilerInput {
  return {
    boundary: boundary(),
    goalVersion: { goalId, goalVersionId, contractDigest, contractSchemaVersion: 2 },
    repositoryIdentity: { repositoryId: "repo-1", repositoryBindingId: "binding-1", expectedHead: "f".repeat(40) },
    contractPayload,
    coverageIdentity: { goalVersionId, goalVersionDigest: contractDigest, semanticRevision: 3 },
    coverage: coverage(),
    claimBindings: [{ contractClaimId: "claim-1", persistedClaimId: "db-claim-1" }],
    obligationEvidence: [{
      obligationId: "proof-1",
      contractClaimId: "claim-1",
      persistedClaimId: "db-claim-1",
      evidenceItemId: "evidence-1",
      evidenceDigest: "b".repeat(64),
      verificationId: "verification-1",
      verificationClaimId: "db-claim-1",
      verificationEvidenceItemIds: ["evidence-1"],
      verificationObligationIds: ["proof-1"],
      verificationDigest: "c".repeat(64),
      latestForClaim: true,
      applicability: { applicability: "REUSABLE", reasons: ["DECLARED_DEPENDENCIES_MATCH"], contentDigest: "d".repeat(64) },
    }],
    repairableClaimIds: ["db-claim-1"],
    authority: {
      valid: true,
      authorityRevision: 8,
      sourceWriterId: "writer-1",
      allowedScope: ["src/"],
      allowedCapabilities: [...CONTINUATION_CAPABILITIES],
      materialOperation: null,
    },
    ...overrides,
  };
}

function baseWithContractPayload(payload: unknown, versionId = goalVersionId): GoalContinuationDagCompilerInput {
  const parsed = parseGoalContractV2Payload(payload);
  const digest = createHash("sha256").update(canonicalGoalVersionBytes(parsed, 2)).digest("hex");
  return base({
    contractPayload: parsed,
    goalVersion: { goalId, goalVersionId: versionId, contractDigest: digest, contractSchemaVersion: 2 },
    boundary: boundary({ goal: { goalId, goalVersionId: versionId, goalVersionDigest: digest, contractSchemaVersion: 2 } }),
    coverageIdentity: { goalVersionId: versionId, goalVersionDigest: digest, semanticRevision: 3 },
  });
}

test("reusable, current, obligation-bound evidence removes duplicate verifier work", () => {
  const result = compileGoalToContinuationDag(base());

  assert.equal(result.state, "COMPILED");
  assert.deepEqual(result.lanes.map((lane) => lane.mode), ["READONLY"]);
  assert.deepEqual(result.evidenceReuseEliminations.map((proof) => proof.obligationId), ["proof-1"]);
  assert.equal(result.evidenceReuseEliminations[0].applicabilityDigest, "d".repeat(64));
  assert.deepEqual(result.writerPolicy, { maxActiveWriters: 1, singleWriterEnforced: true, sourceWriterId: "writer-1" });
});

test("post-write re-evaluation reuses the same compiler but grants no execution authority", () => {
  const baseInput = base({
    coverage: coverage({
      coverageNumerator: 0,
      coverageRatio: 0,
      coverageState: "PARTIAL",
      unresolvedRequiredClaimIds: ["db-claim-1"],
      satisfiedObligationCount: 0,
      obligationCoverageRatio: 0,
      unresolvedObligationIds: ["proof-1"],
      closureCoverageState: "PARTIAL",
    }),
    repairableClaimIds: [],
  });
  const readbackAt = "2026-11-13T01:00:00.000Z";
  const terminal = {
    contractVersion: 1 as const,
    source: "CLOUD_COMPLETED_WRITER_TERMINAL" as const,
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    deviceId: "44444444-4444-4444-8444-444444444444",
    membershipId: "55555555-5555-4555-8555-555555555555",
    goalId, goalVersionId, goalVersionDigest: contractDigest,
    repositoryId: "repo-1", repositoryBindingId: "binding-1", authorityRevision: 8,
    jobId: "job-1", executionRunId: "run-1", writerLeaseId: "writer-1", writerEpoch: 2,
    writerFencingToken: 3, terminalProofDigest: "a".repeat(64), candidateContentDigest: "b".repeat(64),
    readbackAt, sourceSnapshotDigest: "c".repeat(64),
  };
  const observation: GoalContinuationDagObservationInputV1 = {
    goalVersion: baseInput.goalVersion,
    repositoryIdentity: baseInput.repositoryIdentity,
    contractPayload: baseInput.contractPayload,
    coverageIdentity: baseInput.coverageIdentity,
    coverage: baseInput.coverage,
    claimBindings: baseInput.claimBindings,
    obligationEvidence: baseInput.obligationEvidence,
    repairableClaimIds: [],
    authority: { valid: false, authorityRevision: 8, sourceWriterId: "writer-1", allowedScope: [], allowedCapabilities: [], materialOperation: null },
    boundary: {
      contractVersion: 1,
      goal: { goalId, goalVersionId, goalVersionDigest: contractDigest, contractSchemaVersion: 2 },
      executionClass: "READONLY",
      scope: [],
      mutationAllowed: false,
      materialActionAllowed: false,
      executionAuthorized: false,
    },
    sourceReadbackV1: {
      contractVersion: 1, source: "CLOUD_GOAL_CLAIM_GRAPH", observedAt: readbackAt,
      organizationId: terminal.organizationId, workspaceId: terminal.workspaceId, sessionId: terminal.sessionId,
      deviceId: terminal.deviceId, repositoryId: terminal.repositoryId, goalId, goalVersionId,
      goalVersionDigest: contractDigest, repositoryBindingId: terminal.repositoryBindingId,
      executionJobId: terminal.jobId, executionRunId: terminal.executionRunId,
      writerLeaseId: terminal.writerLeaseId, authorityRevision: terminal.authorityRevision,
      membershipId: terminal.membershipId, writerEpoch: terminal.writerEpoch,
      writerFencingToken: terminal.writerFencingToken, terminalProofDigest: terminal.terminalProofDigest,
      candidateContentDigest: terminal.candidateContentDigest, sourceSnapshotDigest: terminal.sourceSnapshotDigest,
    },
    postWriteTerminalV1: terminal,
  };

  const result = compileGoalToContinuationDag(observation);
  assert.equal(result.state, "COMPILED");
  assert.equal(result.readOnlyReevaluation?.executionAuthority, "NONE");
  assert.equal(result.readOnlyReevaluation?.disposition, "VERIFICATION_REQUIRED");
  assert.deepEqual(result.lanes.find(lane => lane.laneId === "readonly:claim-1")?.status, "PASS");
  assert.deepEqual(result.lanes.find(lane => lane.laneId === "writer:goal")?.status, "PASS");
  const verifier = result.lanes.find(lane => lane.laneId === "verifier:proof-1");
  assert.equal(verifier?.status, "BLOCKED");
  assert.deepEqual(verifier?.dependencies, ["writer:goal"]);
  assert.equal(result.lanes.some(lane => lane.status === "READY" || lane.status === "RUNNING"), false);
  assert.ok(result.blockers.includes("POST_WRITE_REEVALUATION_HAS_NO_EXECUTION_AUTHORITY"));

  const mismatched = compileGoalToContinuationDag({
    ...observation,
    postWriteTerminalV1: { ...terminal, candidateContentDigest: "d".repeat(64) },
  });
  assert.equal(mismatched.state, "NOT_PROVEN");
  assert.equal(mismatched.readOnlyReevaluation?.executionAuthority, "NONE");
});

test("ACC-2 strategy identity is stable and bound to the Goal, repository and authority revision", () => {
  const verifierLane = (input: GoalContinuationDagCompilerInput) => compileGoalToContinuationDag(input).lanes.find(lane => lane.laneId === "verifier:proof-1");
  const unresolved = base({
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
  });
  const baseline = verifierLane(unresolved)?.semanticStrategyIdV1;
  assert.ok(baseline);
  assert.equal(verifierLane(unresolved)?.semanticStrategyIdV1, baseline);
  assert.equal(verifierLane({ ...unresolved, coverageIdentity: { ...unresolved.coverageIdentity, semanticRevision: 99 } })?.semanticStrategyIdV1, baseline);
  for (const changed of [
    { ...baseWithContractPayload(contractPayload, "goal-version-2"), obligationEvidence: unresolved.obligationEvidence },
    { ...unresolved, repositoryIdentity: { repositoryId: "repo-1", repositoryBindingId: "binding-2", expectedHead: "f".repeat(40) } },
    { ...unresolved, repositoryIdentity: { ...unresolved.repositoryIdentity, expectedHead: "e".repeat(40) } },
    { ...unresolved, authority: { ...unresolved.authority, authorityRevision: 9 } },
    { ...unresolved, boundary: boundary({ scope: ["src/", "tests/"] }), authority: { ...unresolved.authority, allowedScope: ["src/", "tests/"] } },
    baseWithContractPayload({
      ...contractPayload,
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
        obligationId: "proof-1",
        verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
          verifierVersion: "1.0.1" },
      }] } },
    }),
    baseWithContractPayload({
      ...contractPayload,
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
        obligationId: "proof-1",
        verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
          verifierId: "planloop.test.readonly.other" },
      }] } },
    }),
    baseWithContractPayload({
      ...contractPayload,
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
        obligationId: "proof-1",
        verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
          verifierPolicyVersion: "test-readonly-v2" },
      }] } },
    }),
    baseWithContractPayload({
      ...contractPayload,
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
        obligationId: "proof-1",
        verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
          typedParameters: { maxRows: 7 } },
      }] } },
    }),
    baseWithContractPayload({
      ...contractPayload,
      verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
        obligationId: "proof-1",
        verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
          expectedResult: { status: "PASS", requiredOutputs: ["digest"] } },
      }] } },
    }),
  ]) {
    const changedInput = { ...changed, obligationEvidence: unresolved.obligationEvidence };
    assert.notEqual(verifierLane(changedInput)?.semanticStrategyIdV1, baseline);
  }
});

test("ACC-2 refuses a verifier binding payload whose GoalVersion digest does not match", () => {
  const changedPayload = {
    ...contractPayload,
    verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{
      obligationId: "proof-1",
      verification: { ...contractPayload.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification,
        verifierVersion: "tampered" },
    }] } },
  };
  const result = compileGoalToContinuationDag(base({ contractPayload: changedPayload }));
  assert.equal(result.state, "NOT_PROVEN");
  assert.deepEqual(result.blockers, ["GOAL_VERSION_CONTRACT_DIGEST_MISMATCH"]);
});

test("no explicit Goal verifier binding yields no inferred ACC-2 strategy identity", () => {
  const input = baseWithContractPayload({ ...contractPayload, verificationPolicy: {} });
  input.obligationEvidence = [{ ...input.obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }];
  const verifier = compileGoalToContinuationDag(input).lanes.find(lane => lane.laneId === "verifier:proof-1");
  assert.ok(verifier);
  assert.equal(verifier.semanticStrategyIdV1, undefined);
});

test("ACC-2 compiler binds Normal readonly and mutation lanes without inferring an unbound verifier", () => {
  const input = base({
    coverage: coverage({
      coverageState: "PARTIAL",
      closureCoverageState: "PARTIAL",
      unresolvedRequiredClaimIds: ["db-claim-1"],
      unresolvedObligationIds: ["proof-1"],
      coverageNumerator: 0,
      coverageRatio: 0,
      satisfiedObligationCount: 0,
      obligationCoverageRatio: 0,
    }),
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
  });
  const compiled = compileGoalToContinuationDag(input);
  const readonly = compiled.lanes.find(lane => lane.mode === "READONLY");
  const writer = compiled.lanes.find(lane => lane.mode === "WRITER");
  const verifier = compiled.lanes.find(lane => lane.laneId === "verifier:proof-1");
  assert.match(readonly?.semanticStrategyIdV1 ?? "", /^acc2-v1-[a-f0-9]{64}$/u);
  assert.match(writer?.semanticStrategyIdV1 ?? "", /^acc2-v1-[a-f0-9]{64}$/u);
  assert.match(verifier?.semanticStrategyIdV1 ?? "", /^acc2-v1-[a-f0-9]{64}$/u);

  const refreshed = compileGoalToContinuationDag({
    ...input,
    coverageIdentity: { ...input.coverageIdentity, semanticRevision: input.coverageIdentity.semanticRevision + 1 },
  });
  assert.equal(refreshed.lanes.find(lane => lane.laneId === readonly!.laneId)?.semanticStrategyIdV1, readonly!.semanticStrategyIdV1);
  assert.equal(refreshed.lanes.find(lane => lane.laneId === writer!.laneId)?.semanticStrategyIdV1, writer!.semanticStrategyIdV1);

  const unboundInput = baseWithContractPayload({ ...contractPayload, verificationPolicy: {} });
  unboundInput.obligationEvidence = input.obligationEvidence;
  const unbound = compileGoalToContinuationDag(unboundInput);
  assert.equal(unbound.lanes.find(lane => lane.laneId === "verifier:proof-1")?.semanticStrategyIdV1, undefined);
});

test("ACC-2 compilation refuses an unbound repository identity", () => {
  const result = compileGoalToContinuationDag(base({
    repositoryIdentity: { repositoryId: "repo-1", repositoryBindingId: "", expectedHead: "not-a-head" },
  }));
  assert.equal(result.state, "NOT_PROVEN");
  assert.deepEqual(result.blockers, ["GOAL_REPOSITORY_IDENTITY_INVALID"]);
  assert.equal(result.lanes.length, 0);
});

test("stale or unresolved proof evidence never eliminates verifier work", () => {
  const stale = base({
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
  });
  const wrongVerificationLink = base({
    obligationEvidence: [{ ...base().obligationEvidence[0], verificationEvidenceItemIds: [] }],
  });
  const unresolved = base({ coverage: coverage({ unresolvedObligationIds: ["proof-1"], closureCoverageState: "PARTIAL", satisfiedObligationCount: 0, obligationCoverageRatio: 0 }) });

  for (const input of [stale, wrongVerificationLink, unresolved]) {
    const result = compileGoalToContinuationDag(input);
    assert.equal(result.evidenceReuseEliminations.length, 0);
    assert.ok(result.lanes.some((lane) => lane.mode === "VERIFIER" && lane.status === "READY"));
  }
});

test("baseline reusable evidence does not eliminate verification after a different claim needs mutation", () => {
  const payload = parseGoalContractV2Payload({
    ...contractPayload,
    acceptanceClaims: [
      ...contractPayload.acceptanceClaims,
      { claimId: "claim-2", proposition: "The requested feature is implemented.", scope: { repository: "planloop" }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" },
    ],
  });
  const input = baseWithContractPayload(payload);
  input.claimBindings = [
    ...input.claimBindings,
    { contractClaimId: "claim-2", persistedClaimId: "db-claim-2" },
  ];
  input.coverage = coverage({
    coverageNumerator: 1,
    coverageDenominator: 2,
    coverageRatio: 0.5,
    coverageState: "PARTIAL",
    unresolvedRequiredClaimIds: ["db-claim-2"],
    unresolvedObligationIds: [],
    satisfiedObligationCount: 1,
    obligationCoverageRatio: 1,
    closureCoverageState: "PARTIAL",
  });

  const result = compileGoalToContinuationDag(input);
  const writer = result.lanes.find(lane => lane.laneId === "writer:goal");
  const verifier = result.lanes.find(lane => lane.laneId === "verifier:proof-1");
  assert.equal(result.evidenceReuseEliminations.length, 0);
  assert.ok(writer?.status === "READY");
  assert.ok(verifier?.status === "READY");
  assert.deepEqual(verifier?.dependencies, ["writer:goal"]);
});

test("incomplete coverage schedules mutation after READONLY and Verifier after mutation", () => {
  const result = compileGoalToContinuationDag(base({
    coverage: coverage({ coverageState: "PARTIAL", closureCoverageState: "PARTIAL", unresolvedRequiredClaimIds: ["db-claim-1"], unresolvedObligationIds: ["proof-1"], coverageNumerator: 0, coverageRatio: 0, satisfiedObligationCount: 0, obligationCoverageRatio: 0 }),
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
    authority: { ...base().authority, materialOperation: "DEPLOY" },
    boundary: boundary({ materialActionAllowed: true }),
  }));
  const writer = result.lanes.find((lane) => lane.mode === "WRITER");
  const readonly = result.lanes.filter((lane) => lane.mode === "READONLY");
  const verifiers = result.lanes.filter((lane) => lane.mode === "VERIFIER");

  assert.equal(result.state, "COMPILED");
  assert.equal(result.lanes.filter((lane) => lane.mode === "WRITER" || lane.mode === "REPAIR").length, 1);
  assert.equal(writer?.materialGate, true);
  assert.deepEqual(new Set(writer?.dependencies), new Set(readonly.map((lane) => lane.laneId)));
  assert.ok(verifiers.length > 0);
  assert.ok(verifiers.every((lane) => lane.dependencies.includes(writer!.laneId)));
});

test("a blocked lane stays local while other lanes remain READY", () => {
  const result = compileGoalToContinuationDag(base({
    authority: { ...base().authority, allowedCapabilities: ["INDEPENDENT_VERIFIER"] },
  }));
  const read = result.lanes.find((lane) => lane.mode === "READONLY");

  assert.equal(result.state, "COMPILED");
  assert.equal(read?.status, "BLOCKED");
  assert.deepEqual(result.laneBlockers[read!.laneId], ["REQUIRED_CAPABILITY_UNAVAILABLE"]);
});

test("rejects coverage readback from a different GoalVersion", () => {
  const result = compileGoalToContinuationDag(base({
    coverageIdentity: { goalVersionId: "other-version", goalVersionDigest: contractDigest, semanticRevision: 3 },
  }));
  assert.equal(result.state, "NOT_PROVEN");
  assert.deepEqual(result.blockers, ["GOAL_VERSION_BOUNDARY_MISMATCH"]);
});
