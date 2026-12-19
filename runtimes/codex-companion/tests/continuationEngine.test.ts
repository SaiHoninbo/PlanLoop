import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ACCELERATION_CAPSULE_SOURCE_KEYS_V1,
  compileMinimumSufficientExecutionCapsuleV1,
  type AccelerationCapsuleSourceVersionV1,
  type MinimumSufficientExecutionCapsuleV1Input,
} from "@planloop/shared-contracts";
import {
  FileAuthoritySatisfactionStore,
  FileContinuationCheckpointStore,
  ContinuationCoordinator,
  admitSuccessor,
  classifyMaterialOperation,
  MATERIAL_OPERATIONS,
  createAuthoritySatisfactionRecord,
  createMaterialAuthorizationGrant,
  discoverSuccessor,
  evaluateClosure,
  evaluateContinuation,
  FileMaterialAuthorizationStore,
  consumeMaterialAuthorization,
  markMaterialAuthorizationExpired,
  markMaterialAuthorizationReplayed,
  revokeMaterialAuthorization,
  runReadySchedule,
  scheduleReadyLanes,
  validateMaterialAuthorization,
  validateAuthorityEnvelope,
  type AuthoritySatisfactionRecord,
  type ContinuationLane,
  type ContinuationExecutionRunBindingV1,
  type ContinuationCoordinatorInput,
  type ContinuationCapability,
  type ExecutionResilienceState,
} from "../src/continuationEngine.js";

const CAPABILITIES: readonly ContinuationCapability[] = ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER", "AUTO_REPAIR"];

// The fixture approval is intentionally active from 2026-09-18 through the
// start of 2026-09-19. Keep implicit `new Date()` evaluations inside that
// interval so calendar time does not turn authority-envelope tests into
// unrelated expiry tests. Explicit future timestamps below still exercise the
// expired-approval path.
test.beforeEach(() => {
  test.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-09-18T12:00:00.000Z"),
  });
});

test.afterEach(() => {
  test.mock.timers.reset();
});

function authority(overrides: Partial<Parameters<typeof createAuthoritySatisfactionRecord>[0]> = {}): AuthoritySatisfactionRecord {
  return createAuthoritySatisfactionRecord({
    recordId: "authority-record-1",
    goalId: "goal-1",
    workspaceId: "workspace-1",
    repositoryId: "repo-1",
    approvedScope: ["src/a.ts", "tests/a.test.ts"],
    allowedCapabilities: CAPABILITIES,
    authorityRevision: 3,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-1",
    approvedAt: "2026-09-18T00:00:00.000Z",
    validUntil: "2026-09-19T00:00:00.000Z",
    executionContextId: "context-1",
    ...overrides,
  });
}

function request(overrides: Partial<Parameters<typeof createAuthoritySatisfactionRecord>[0]> = {}) {
  const record = authority(overrides);
  return {
    goalId: record.goalId,
    workspaceId: record.workspaceId,
    repositoryId: record.repositoryId,
    scope: record.approvedScope,
    capabilities: record.allowedCapabilities,
    authorityRevision: record.authorityRevision,
  };
}

function lane(overrides: Partial<ContinuationLane> = {}): ContinuationLane {
  return { laneId: "lane-1", mode: "READONLY", status: "READY", dependencies: [], scope: ["src/a.ts"], ...overrides };
}

const DIGEST = (value: string): string => createHash("sha256").update(value).digest("hex");

function accelerationSourceVersions(): AccelerationCapsuleSourceVersionV1[] {
  return ACCELERATION_CAPSULE_SOURCE_KEYS_V1.map((sourceKey, index) => ({ sourceKey, revision: 1, digest: DIGEST(`acc-source-${index + 1}`) }));
}

function accelerationCapsuleInput(readyLaneSet: readonly string[] = ["lane-1"]): MinimumSufficientExecutionCapsuleV1Input {
  return {
    identity: { goalId: "goal-1", goalVersionId: "goal-version-1", repositoryId: "repo-1", repositoryBindingId: "binding-1" },
    repository: { branch: "main", head: "a".repeat(40), worktreeState: "CLEAN" },
    authority: {
      disposition: "AUTHORIZED",
      dispositionReasonCode: "AUTHORITY_VALID",
      authorityRevision: 3,
      scopeApprovalId: "approval-1",
      writerLeaseId: "lease-1",
      writerEpoch: 1,
      writerFencingToken: 1,
      writerStatus: "ACTIVE",
    },
    evidence: { reusable: ["evidence-1"], stale: [], inapplicable: [], notProven: [] },
    continuation: { readyLaneSet, blockedLaneSet: [] },
    verification: { requiredObligations: ["verify-tests"] },
    materialOperations: { dispositions: [{ operation: "TEST", disposition: "NON_MATERIAL" }] },
    runtimeKnowledge: { status: "READY", runtimeId: "runtime-1" },
    sourceVersions: accelerationSourceVersions(),
  };
}

function accelerationResilience(): ExecutionResilienceState {
  const at = "2026-09-18T12:00:00.000Z";
  return {
    contractVersion: 1,
    goalId: "goal-1",
    repositoryId: "repo-1",
    executionRunId: "run-acc-1",
    executorId: "executor-1",
    authorityRevision: 3,
    status: "RUNNING",
    reason: "NONE",
    retryAfterMs: null,
    resetAt: null,
    lastMeaningfulProgressAt: at,
    lastEventAt: at,
    heartbeatTimeoutMs: 30_000,
    recoveryAttempts: 0,
    maxRecoveryAttempts: 2,
    updatedAt: at,
  };
}

function normalAccelerationSemantics(input = accelerationCapsuleInput()) {
  const evidence = [
    ...input.evidence.reusable.map(evidenceId => ({ evidenceId, applicability: "REUSABLE" as const })),
    ...input.evidence.stale.map(evidenceId => ({ evidenceId, applicability: "STALE" as const })),
    ...input.evidence.inapplicable.map(evidenceId => ({ evidenceId, applicability: "INAPPLICABLE" as const })),
    ...input.evidence.notProven.map(evidenceId => ({ evidenceId, applicability: "NOT_PROVEN" as const })),
  ];
  return {
    AUTHORITY_DISPOSITION: {
      disposition: input.authority.disposition === "AUTHORIZED" ? "AUTHORIZED" as const : "BLOCKED" as const,
      reasonCode: input.authority.dispositionReasonCode,
      authorityRevision: input.authority.authorityRevision,
      scopeApprovalId: input.authority.scopeApprovalId,
    },
    EVIDENCE_APPLICABILITY: evidence,
    READY_LANE_SET: [...input.continuation.readyLaneSet],
    WRITER_ELIGIBILITY: {
      disposition: input.authority.writerStatus === "ACTIVE" ? "ELIGIBLE" as const : "INELIGIBLE" as const,
      writerLeaseId: input.authority.writerLeaseId,
      writerEpoch: input.authority.writerEpoch,
      writerFencingToken: input.authority.writerFencingToken,
    },
    REQUIRED_VERIFICATION_OBLIGATIONS: [...input.verification.requiredObligations],
    MATERIAL_OPERATION_DISPOSITION: input.materialOperations.dispositions.map(row => ({ ...row })),
  };
}

function accelerationShadowInput(
  currentCapsuleInput: MinimumSufficientExecutionCapsuleV1Input,
  normalSemanticOutputs = normalAccelerationSemantics(currentCapsuleInput),
  capsuleInput: MinimumSufficientExecutionCapsuleV1Input = currentCapsuleInput,
) {
  const compiled = compileMinimumSufficientExecutionCapsuleV1(capsuleInput);
  if (compiled.state !== "COMPILED") throw new Error("test capsule input must compile");
  return {
    mode: "SHADOW" as const,
    capsule: compiled.capsule,
    readCurrentProjection: () => ({
      currentCapsuleInput,
      normalSourceVersions: currentCapsuleInput.sourceVersions,
      normalSemanticOutputs,
    }),
  };
}

function materialGrant(overrides: Partial<Parameters<typeof createMaterialAuthorizationGrant>[0]> = {}) {
  return createMaterialAuthorizationGrant({
    approvalRef: "approval-gate-1",
    goalId: "goal-1",
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
    scopeDigest: DIGEST("scope"),
    targetDigest: DIGEST("target"),
    planDigest: DIGEST("plan"),
    authorityRevision: 3,
    approvedAt: "2026-09-18T00:00:00.000Z",
    expiresAt: "2026-09-19T00:00:00.000Z",
    ...overrides,
  });
}

function materialRequest(overrides: Record<string, unknown> = {}) {
  return {
    ...request(),
    scopeDigest: DIGEST("scope"),
    targetDigest: DIGEST("target"),
    planDigest: DIGEST("plan"),
    ...overrides,
  };
}

test("Human approval record is explicit and durable-store round trips atomically", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-"));
  try {
    const record = authority();
    const store = new FileAuthoritySatisfactionStore(path.join(tempDir, "authority.json"));
    await store.write(record);
    assert.deepEqual(await store.read(), record);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("durable readback preserves supersession and invalidation state", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-state-"));
  try {
    const store = new FileAuthoritySatisfactionStore(path.join(tempDir, "authority.json"));
    const record = { ...authority(), supersessionState: "SUPERSEDED" as const, invalidationReason: "new approval" };
    await store.write(record);
    assert.equal((await store.read())?.supersessionState, "SUPERSEDED");
    assert.equal((await store.read())?.invalidationReason, "new approval");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("exact material authorization validates the same Goal, operation, digests, and authority revision", () => {
  const grant = materialGrant();
  const valid = validateMaterialAuthorization(grant, {
    goalId: "goal-1",
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
    scopeDigest: DIGEST("scope"),
    targetDigest: DIGEST("target"),
    planDigest: DIGEST("plan"),
    authorityRevision: 3,
  }, new Date("2026-09-18T12:00:00.000Z"));
  assert.deepEqual(valid, { valid: true, reason: "PASS" });
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), goalId: "other-goal" }).reason, "GOAL_MISMATCH");
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), operation: "NATIVE_ACCOUNT_ACTIVATION" }).reason, "OPERATION_MISMATCH");
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), scopeDigest: DIGEST("other-scope") }).reason, "SCOPE_DIGEST_MISMATCH");
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), targetDigest: DIGEST("other-target") }).reason, "TARGET_DIGEST_MISMATCH");
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), planDigest: DIGEST("other-plan") }).reason, "PLAN_DIGEST_MISMATCH");
  assert.equal(validateMaterialAuthorization(grant, { ...validRequest(), authorityRevision: 4 }).reason, "AUTHORITY_REVISION_MISMATCH");

  function validRequest() {
    return {
      goalId: "goal-1",
      operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
      scopeDigest: DIGEST("scope"),
      targetDigest: DIGEST("target"),
      planDigest: DIGEST("plan"),
      authorityRevision: 3,
    };
  }
});

test("material authorization store preserves replay and one-shot consumption state", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-material-authorization-"));
  try {
    const store = new FileMaterialAuthorizationStore(path.join(tempDir, "material-authorization.json"));
    const grant = materialGrant();
    await store.write(grant);
    assert.deepEqual(await store.read(), grant);

    const replayed = markMaterialAuthorizationReplayed(grant, "2026-09-18T12:00:00.000Z");
    assert.equal(replayed.status, "ACTIVE");
    assert.equal(replayed.replayCount, 1);
    await store.write(replayed);

    const consumed = consumeMaterialAuthorization(replayed, "gate-1-execution", "trusted-runner", "2026-09-18T12:01:00.000Z");
    await store.write(consumed);
    assert.equal((await store.read())?.status, "CONSUMED");
    assert.equal(validateMaterialAuthorization(consumed, {
      goalId: "goal-1",
      operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
      scopeDigest: DIGEST("scope"),
      targetDigest: DIGEST("target"),
      planDigest: DIGEST("plan"),
      authorityRevision: 3,
    }).reason, "CONSUMED_APPROVAL");
    assert.equal(revokeMaterialAuthorization(grant).status, "REVOKED");
    assert.equal(markMaterialAuthorizationExpired(materialGrant({ expiresAt: "2026-09-18T00:00:01.000Z" }), "2026-09-18T00:00:02.000Z").status, "EXPIRED");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("continuation checkpoint carries the exact material authorization across restart", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-material-checkpoint-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const checkpoint = {
      checkpointVersion: 1 as const,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      lanes: [lane()],
      criteria: [{ criterionId: "c1", status: "PENDING" as const, required: true }],
      lastOutcome: "HUMAN_MATERIAL_GATE" as const,
      updatedAt: "2026-09-18T12:00:00.000Z",
      materialAuthorization: materialGrant(),
    };
    await store.write(checkpoint);
    assert.deepEqual((await store.read())?.materialAuthorization, checkpoint.materialAuthorization);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("same exact active material approval is reused without a second Human prompt", () => {
  const result = evaluateContinuation({
    authority: authority(),
    request: materialRequest(),
    materialAuthorization: materialGrant(),
    lanes: [lane()],
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
  }, new Date("2026-09-18T12:00:00.000Z"));
  assert.equal(result.outcome, "CONTINUE_READY_LANES");
  assert.deepEqual(result.materialAuthorization, { valid: true, reason: "PASS" });
});

test("ContinuationCoordinator reads an omitted material grant from the durable store", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-material-coordinator-"));
  try {
    const materialStore = new FileMaterialAuthorizationStore(path.join(tempDir, "material-authorization.json"));
    await materialStore.write(materialGrant());
    const result = await new ContinuationCoordinator(undefined, materialStore).advance({
      authority: authority(),
      request: materialRequest(),
      lanes: [lane()],
      operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
    }, async current => ({ laneId: current.laneId, status: "PASS" }));
    assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
    assert.match(result.before.reason, /REUSE_APPROVAL/);
    assert.equal(result.before.materialAuthorization?.reason, "PASS");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("missing or changed material authorization remains an exact Human gate", () => {
  const base = {
    authority: authority(),
    request: materialRequest(),
    lanes: [lane()],
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING" as const,
  };
  assert.equal(evaluateContinuation(base, new Date("2026-09-18T12:00:00.000Z")).outcome, "HUMAN_MATERIAL_GATE");
  assert.equal(evaluateContinuation({ ...base, materialAuthorization: materialGrant({ scopeDigest: DIGEST("other-scope") }) }, new Date("2026-09-18T12:00:00.000Z")).outcome, "HUMAN_MATERIAL_GATE");
  assert.equal(evaluateContinuation({ ...base, materialAuthorization: materialGrant({ expiresAt: "2026-09-18T00:00:01.000Z" }) }, new Date("2026-09-18T12:00:02.000Z")).outcome, "HUMAN_MATERIAL_GATE");
});

test("continuation checkpoint survives restart with exact lane and criterion state", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-checkpoint-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const checkpoint = {
      checkpointVersion: 1 as const,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      lanes: [lane({ laneId: "read-a" })],
      criteria: [{ criterionId: "c1", status: "PENDING" as const, required: true }],
      lastOutcome: "CONTINUE_READY_LANES" as const,
      updatedAt: "2026-09-18T12:00:00.000Z",
    };
    await store.write(checkpoint);
    assert.deepEqual(await store.read(), checkpoint);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("checkpoint reader rejects symlinked, group-readable, and oversized checkpoint files", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-checkpoint-file-safety-"));
  try {
    const targetPath = path.join(tempDir, "target.json");
    const symlinkPath = path.join(tempDir, "checkpoint.json");
    await fs.writeFile(targetPath, "{}\n", { mode: 0o600 });
    await fs.symlink(targetPath, symlinkPath);
    await assert.rejects(() => new FileContinuationCheckpointStore(symlinkPath).read(), /CONTINUATION_CHECKPOINT_FILE_INSECURE/u);

    await fs.rm(symlinkPath);
    const store = new FileContinuationCheckpointStore(symlinkPath);
    await store.write({
      checkpointVersion: 1,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      lanes: [lane()],
      criteria: [],
      lastOutcome: "CONTINUE_READY_LANES",
      updatedAt: "2026-09-18T12:00:00.000Z",
    });
    await fs.chmod(symlinkPath, 0o644);
    await assert.rejects(() => store.read(), /CONTINUATION_CHECKPOINT_FILE_INSECURE/u);

    await fs.chmod(symlinkPath, 0o600);
    await fs.writeFile(symlinkPath, "x".repeat(1_048_577), { mode: 0o600 });
    await assert.rejects(() => store.read(), /CONTINUATION_CHECKPOINT_FILE_INSECURE/u);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("checkpoint store strips derived ACC-2 lane identity without changing strict V1/V2 payload shape", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-acc2-checkpoint-identity-"));
  try {
    for (const checkpointVersion of [1, 2] as const) {
      const checkpointPath = path.join(tempDir, `checkpoint-v${checkpointVersion}.json`);
      const store = new FileContinuationCheckpointStore(checkpointPath);
      const checkpoint = {
        checkpointVersion,
        goalId: "goal-1",
        repositoryId: "repo-1",
        authorityRecordId: "authority-record-1",
        lanes: [lane({ semanticStrategyIdV1: `acc2-v1-${"a".repeat(64)}` })],
        criteria: [],
        lastOutcome: "CONTINUE_READY_LANES" as const,
        updatedAt: "2026-09-18T12:00:00.000Z",
      };
      await store.write(checkpoint);
      const readback = await store.read();
      assert.equal(readback?.checkpointVersion, checkpointVersion);
      assert.equal(readback?.lanes[0]?.semanticStrategyIdV1, undefined);
      assert.equal(JSON.stringify(readback).includes("semanticStrategyIdV1"), false);

      // Read an intermediate V1/V2 payload that already contains the derived
      // ID; restart must discard it until the Goal DAG is freshly compiled.
      await fs.writeFile(checkpointPath, JSON.stringify({
        ...checkpoint,
        lanes: [lane({ semanticStrategyIdV1: `acc2-v1-${"a".repeat(64)}` })],
      }));
      const legacyReadback = await store.read();
      assert.equal(legacyReadback?.checkpointVersion, checkpointVersion);
      assert.equal(legacyReadback?.lanes[0]?.semanticStrategyIdV1, undefined);
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("checkpoint persistence rejects scheduler or criterion corruption", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-checkpoint-invalid-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    await assert.rejects(() => store.write({
      checkpointVersion: 1,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      lanes: [lane({ laneId: "same" }), lane({ laneId: "same" })],
      criteria: [{ criterionId: "c1", status: "PASS", required: true }],
      lastOutcome: "CONTINUE_READY_LANES",
      updatedAt: "2026-09-18T12:00:00.000Z",
    }), /duplicate lane id/);
    await assert.rejects(() => store.write({
      checkpointVersion: 1,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      lanes: [lane()],
      criteria: [{ criterionId: "c1", status: "PASS", required: true }],
      lastOutcome: "CONTINUE_READY_LANES",
      updatedAt: "2026-09-18T12:00:00.000Z",
      hostileExtra: true,
    } as never), /unknown field/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("same active approval satisfies multiple READY lanes without reapproval", () => {
  const record = authority();
  const result = evaluateContinuation({
    authority: record,
    request: request(),
    lanes: [lane({ laneId: "read-a" }), lane({ laneId: "read-b", scope: ["tests/a.test.ts"] })],
    operation: "TEST",
  }, new Date("2026-09-18T12:00:00.000Z"));
  assert.equal(result.outcome, "CONTINUE_READY_LANES");
  assert.deepEqual(result.schedule.batches[0], { mode: "PARALLEL_READ_ONLY", laneIds: ["read-a", "read-b"] });
});

test("missing, expired, superseded, mismatched, and expanded approvals fail closed", () => {
  const baseRequest = request();
  assert.equal(validateAuthorityEnvelope(null, baseRequest).reason, "MISSING_APPROVAL");
  assert.equal(validateAuthorityEnvelope(authority({ validUntil: "2026-09-18T00:00:01.000Z" }), baseRequest, new Date("2026-09-18T00:00:02.000Z")).reason, "EXPIRED_APPROVAL");
  assert.equal(validateAuthorityEnvelope({ ...authority(), supersessionState: "SUPERSEDED" }, baseRequest).reason, "SUPERSEDED_APPROVAL");
  assert.equal(validateAuthorityEnvelope(authority({ goalId: "other-goal" }), baseRequest).reason, "GOAL_MISMATCH");
  assert.equal(validateAuthorityEnvelope(authority(), { ...baseRequest, scope: ["src/other.ts"] }).reason, "SCOPE_EXPANSION");
  assert.equal(validateAuthorityEnvelope(authority(), { ...baseRequest, capabilities: [...CAPABILITIES, "LOCAL_SOURCE_WRITE"] }).reason, "CAPABILITY_EXPANSION");
});

test("malformed direct authority or request input fails closed before comparison", () => {
  assert.equal(validateAuthorityEnvelope({ ...authority(), validUntil: "not-a-date" } as never, request()).reason, "INVALID_RECORD");
  assert.equal(validateAuthorityEnvelope(authority(), { ...request(), scope: [] }).reason, "INVALID_RECORD");
  assert.equal(validateAuthorityEnvelope(authority(), { ...request(), capabilities: [] }).reason, "INVALID_RECORD");
});

test("READY_FOR_PM and NOT_PROVEN are not automatic stops when READY work exists", () => {
  const result = evaluateContinuation({ authority: authority(), request: request(), lanes: [lane()], criteria: [{ criterionId: "c1", status: "NOT_PROVEN", required: true }] });
  assert.equal(result.outcome, "CONTINUE_READY_LANES");
});

test("one blocked lane does not block an unrelated READY lane", () => {
  const result = evaluateContinuation({ authority: authority(), request: request(), lanes: [lane({ laneId: "blocked", status: "BLOCKED" }), lane({ laneId: "ready" })] });
  assert.equal(result.outcome, "CONTINUE_READY_LANES");
  assert.deepEqual(result.schedule.blockedLaneIds, ["blocked"]);
});

test("writers are always serialized while readonly and verifiers may run in parallel", () => {
  const schedule = scheduleReadyLanes([
    lane({ laneId: "read-a" }),
    lane({ laneId: "read-b" }),
    lane({ laneId: "writer-a", mode: "WRITER", scope: ["src/a.ts"] }),
    lane({ laneId: "writer-b", mode: "WRITER", scope: ["src/a.ts"] }),
    lane({ laneId: "verify-a", mode: "VERIFIER" }),
  ]);
  assert.deepEqual(schedule.batches[0], { mode: "PARALLEL_READ_ONLY", laneIds: ["read-a", "read-b"] });
  assert.deepEqual(schedule.batches[1], { mode: "PARALLEL_VERIFIER", laneIds: ["verify-a"] });
  assert.deepEqual(schedule.batches.slice(2), [
    { mode: "SINGLE_SERIAL_WRITER", laneIds: ["writer-a"] },
    { mode: "SINGLE_SERIAL_WRITER", laneIds: ["writer-b"] },
  ]);
});

test("authorized schedule executes readonly lanes in parallel and writers serially", async () => {
  const lanes = [lane({ laneId: "read-a" }), lane({ laneId: "read-b" }), lane({ laneId: "write-a", mode: "WRITER" }), lane({ laneId: "write-b", mode: "WRITER" })];
  const schedule = scheduleReadyLanes(lanes);
  let activeWriters = 0;
  let maxActiveWriters = 0;
  const results = await runReadySchedule(schedule, lanes, async current => {
    if (current.mode === "WRITER") { activeWriters += 1; maxActiveWriters = Math.max(maxActiveWriters, activeWriters); }
    await new Promise(resolve => setTimeout(resolve, 2));
    if (current.mode === "WRITER") activeWriters -= 1;
    return { laneId: current.laneId, status: "PASS" as const };
  });
  assert.equal(results.length, 4);
  assert.equal(maxActiveWriters, 1);
});

test("READY readonly and verifier lanes start together without a category barrier", async () => {
  const lanes = [lane({ laneId: "read-a" }), lane({ laneId: "verify-a", mode: "VERIFIER" })];
  const schedule = scheduleReadyLanes(lanes);
  const started = new Set<string>();
  let signalBothStarted: () => void = () => {};
  const bothStarted = new Promise<void>(resolve => { signalBothStarted = resolve; });
  let releaseRunners: () => void = () => {};
  const runnerGate = new Promise<void>(resolve => { releaseRunners = resolve; });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const running = runReadySchedule(schedule, lanes, async current => {
    started.add(current.laneId);
    if (started.size === 2) signalBothStarted();
    await runnerGate;
    return { laneId: current.laneId, status: "PASS" as const };
  });
  try {
    await Promise.race([
      bothStarted,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("READY lane waited behind a mode category")), 250); }),
    ]);
    assert.deepEqual([...started].sort(), ["read-a", "verify-a"]);
  } finally {
    if (timeout) clearTimeout(timeout);
    releaseRunners();
  }
  assert.equal((await running).length, 2);
});

test("a newly dependency-ready lane starts while an unrelated lane is still running", async () => {
  const lanes = [
    lane({ laneId: "slow-read" }),
    lane({ laneId: "verify-parent", mode: "VERIFIER" }),
    lane({ laneId: "verify-child", mode: "VERIFIER", dependencies: ["verify-parent"] }),
  ];
  const schedule = scheduleReadyLanes(lanes);
  let releaseSlow: () => void = () => {};
  const slowGate = new Promise<void>(resolve => { releaseSlow = resolve; });
  let signalChildStarted: () => void = () => {};
  const childStarted = new Promise<void>(resolve => { signalChildStarted = resolve; });
  let slowFinished = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const running = runReadySchedule(schedule, lanes, async current => {
    if (current.laneId === "slow-read") {
      await slowGate;
      slowFinished = true;
    }
    if (current.laneId === "verify-child") signalChildStarted();
    return { laneId: current.laneId, status: "PASS" as const };
  });
  try {
    await Promise.race([
      childStarted,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("newly READY dependency lane was not admitted promptly")), 250); }),
    ]);
    assert.equal(slowFinished, false);
  } finally {
    if (timeout) clearTimeout(timeout);
    releaseSlow();
  }
  assert.equal((await running).length, 3);
});

test("ContinuationCoordinator executes one authorized READY turn and writes its checkpoint", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-coordinator-"));
  try {
    const checkpointStore = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const coordinator = new ContinuationCoordinator(checkpointStore);
    const result = await coordinator.advance({
      authority: authority(),
      request: request(),
      lanes: [lane()],
      criteria: [{ criterionId: "c1", status: "PENDING", required: true }],
      operation: "TEST",
    }, async current => ({ laneId: current.laneId, status: "PASS" }));
    assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
    assert.equal(result.results[0]?.status, "PASS");
    assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
    assert.equal((await checkpointStore.read())?.lastOutcome, "WAIT_FOR_DEPENDENCY");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("ACC-0 emits exact normal-path lane observations without changing or checkpointing governance", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-acc0-observation-"));
  try {
    const checkpointStore = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    let sinkCalls = 0;
    const result = await new ContinuationCoordinator(checkpointStore).advance({
      authority: authority(),
      request: request(),
      lanes: [lane()],
      criteria: [{ criterionId: "c1", status: "PENDING", required: true }],
      operation: "TEST",
      executionResilience: accelerationResilience(),
      accelerationV1: { onTraceEvent: async () => { sinkCalls += 1; throw new Error("observation sink unavailable"); } },
    }, async current => ({ laneId: current.laneId, status: "PASS" }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
    assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
    assert.equal(result.accelerationV1?.traceEvents.length, 1);
    assert.equal(result.accelerationV1?.traceEvents[0]?.executionRunId, "run-acc-1");
    assert.equal(result.accelerationV1?.traceEvents[0]?.eventClass, "USEFUL_EXECUTION");
    assert.equal(result.accelerationV1?.latencyBreakdown.avoidableLatencyMs, null);
    assert.equal(sinkCalls, 1);
    const checkpoint = await checkpointStore.read();
    assert.equal(checkpoint?.lastOutcome, "WAIT_FOR_DEPENDENCY");
    assert.equal(Object.hasOwn(checkpoint ?? {}, "accelerationV1"), false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("ACC-0 runUntilStop returns measured normal and verifier observations", async () => {
  const result = await new ContinuationCoordinator().runUntilStop({
    authority: authority(),
    request: request(),
    lanes: [
      lane({ laneId: "read", mode: "READONLY" }),
      lane({ laneId: "verify", mode: "VERIFIER" }),
    ],
    criteria: [{ criterionId: "c1", status: "PENDING", required: true }],
    operation: "TEST",
    executionResilience: accelerationResilience(),
  }, async current => ({ laneId: current.laneId, status: "PASS" }));
  assert.equal(result.turns, 1);
  assert.equal(result.accelerationV1?.traceEvents.length, 2);
  assert.deepEqual(result.accelerationV1?.traceEvents.map(event => event.eventClass).sort(), ["USEFUL_EXECUTION", "VERIFICATION_EXECUTION"]);
  assert.equal(result.accelerationV1?.latencyBreakdown.byEventClass.VERIFICATION_EXECUTION.eventCount, 1);
});

test("ACC-1 Shadow divergence and missing inputs remain sidecar-only", async () => {
  const capsule = accelerationCapsuleInput();
  const normal = normalAccelerationSemantics(capsule);
  const divergentNormal = {
    ...normal,
    EVIDENCE_APPLICABILITY: [{ evidenceId: "evidence-1", applicability: "STALE" as const }],
  };
  let invoked = false;
  const coordinator = new ContinuationCoordinator();
  const divergent = await coordinator.advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: accelerationShadowInput(capsule, divergentNormal) },
  }, async current => { invoked = true; return { laneId: current.laneId, status: "PASS" }; });
  assert.equal(invoked, true);
  assert.equal(divergent.accelerationV1?.shadowEvaluation?.comparison?.state, "DIVERGED");
  assert.deepEqual(divergent.accelerationV1?.shadowEvaluation?.comparison?.divergedOutputs, ["EVIDENCE_APPLICABILITY"]);
  assert.equal(divergent.accelerationV1?.shadowEvaluation?.normalPathDisposition, "CONTINUE_NORMAL_GOVERNED_PATH");
  assert.equal(divergent.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(divergent.after.outcome, "WAIT_FOR_DEPENDENCY");

  const unknownCapsule = { ...capsule, repository: { ...capsule.repository, worktreeState: "UNKNOWN" as const } };
  const unproven = await coordinator.advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: accelerationShadowInput(unknownCapsule, normal, capsule) },
  }, async current => ({ laneId: current.laneId, status: "PASS" }));
  assert.equal(unproven.accelerationV1?.shadowEvaluation?.eligibility.disposition, "NORMAL_GOVERNED_PATH");
  assert.equal(unproven.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.equal(unproven.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(unproven.after.outcome, "WAIT_FOR_DEPENDENCY");
});

test("ACC-1 malformed shadow configuration remains observation-only", async () => {
  const accelerationV1 = Object.defineProperty({}, "shadow", {
    get() { throw new Error("shadow projection unavailable"); },
  }) as NonNullable<ContinuationCoordinatorInput["accelerationV1"]>;
  let runnerInvoked = false;
  const result = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST", accelerationV1,
  }, async current => {
    runnerInvoked = true;
    return { laneId: current.laneId, status: "PASS" };
  });

  assert.equal(runnerInvoked, true);
  assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(result.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_COMPILER_ERROR"]);
  assert.equal(result.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
});

test("ACC-1 current projection read failure is recorded after normal work and does not change it", async () => {
  const current = accelerationCapsuleInput();
  const compiled = compileMinimumSufficientExecutionCapsuleV1(current);
  assert.equal(compiled.state, "COMPILED");
  if (compiled.state !== "COMPILED") return;
  let runnerInvoked = false;
  const result = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: {
      mode: "SHADOW",
      capsule: compiled.capsule,
      readCurrentProjection: async () => { throw new Error("authoritative source temporarily unavailable"); },
    } },
  }, async currentLane => {
    runnerInvoked = true;
    return { laneId: currentLane.laneId, status: "PASS" };
  });

  assert.equal(runnerInvoked, true);
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(result.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_COMPILER_ERROR"]);
});

test("ACC-1 never-settling current projection is bounded and cannot hold the Normal result", async () => {
  const current = accelerationCapsuleInput();
  const compiled = compileMinimumSufficientExecutionCapsuleV1(current);
  assert.equal(compiled.state, "COMPILED");
  if (compiled.state !== "COMPILED") return;
  let runnerInvoked = false;
  const result = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: {
      mode: "SHADOW",
      capsule: compiled.capsule,
      readCurrentProjection: () => new Promise<never>(() => undefined),
    } },
  }, async currentLane => {
    runnerInvoked = true;
    return { laneId: currentLane.laneId, status: "PASS" };
  });

  assert.equal(runnerInvoked, true);
  assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(result.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_PROJECTION_READ_TIMEOUT"]);
  assert.equal(result.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
});

test("ACC-1 top-level option getter failure cannot block normal evaluation", async () => {
  const input = {
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST" as const,
  } as ContinuationCoordinatorInput;
  Object.defineProperty(input, "accelerationV1", {
    enumerable: true,
    get() { throw new Error("optional ACC config unavailable"); },
  });
  let runnerInvoked = false;
  const result = await new ContinuationCoordinator().advance(input, async current => {
    runnerInvoked = true;
    return { laneId: current.laneId, status: "PASS" };
  });

  assert.equal(runnerInvoked, true);
  assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(result.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_COMPILER_ERROR"]);
});

test("ACC-1 top-level option getter failure cannot block runUntilStop", async () => {
  const input = {
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST" as const,
  } as ContinuationCoordinatorInput;
  Object.defineProperty(input, "accelerationV1", {
    enumerable: true,
    get() { throw new Error("optional ACC config unavailable"); },
  });
  let runnerInvoked = false;
  const result = await new ContinuationCoordinator().runUntilStop(input, async currentLane => {
    runnerInvoked = true;
    return { laneId: currentLane.laneId, status: "PASS" };
  });

  assert.equal(runnerInvoked, true);
  assert.equal(result.turns, 1);
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
});

test("ACC-1 refuses capsule identity drift without preventing Normal Governed execution", async () => {
  const capsule = accelerationCapsuleInput();
  const mismatchedCurrent = { ...capsule, identity: { ...capsule.identity, goalId: "other-goal" } };
  const result = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: accelerationShadowInput(mismatchedCurrent, normalAccelerationSemantics(capsule), capsule) },
  }, async current => ({ laneId: current.laneId, status: "PASS" }));
  assert.equal(result.accelerationV1?.shadowEvaluation?.eligibility.disposition, "NORMAL_GOVERNED_PATH");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.equal(result.before.outcome, "CONTINUE_READY_LANES");
  assert.equal(result.results[0]?.status, "PASS");
});

test("ACC-1 rejects stale capsule revisions and material-gated turns stay not-comparable", async () => {
  const oldProjection = accelerationCapsuleInput();
  const currentProjection = {
    ...oldProjection,
    authority: { ...oldProjection.authority, writerEpoch: 2, writerFencingToken: 2 },
    sourceVersions: accelerationSourceVersions().map(row => row.sourceKey === "WRITER_LEASE"
      ? { ...row, revision: 2, digest: DIGEST("new-writer-lease") }
      : row),
  };
  const stale = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST",
    accelerationV1: { shadow: accelerationShadowInput(currentProjection, normalAccelerationSemantics(oldProjection), oldProjection) },
  }, async current => ({ laneId: current.laneId, status: "PASS" }));
  assert.equal(stale.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(stale.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["CAPSULE_STALE_OR_TAMPERED"]);
  assert.equal(stale.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(stale.results[0]?.status, "PASS");

  let runnerInvoked = false;
  const gated = await new ContinuationCoordinator().advance({
    authority: authority(), request: request(), lanes: [lane()], operation: "DEPLOY",
    accelerationV1: { shadow: accelerationShadowInput(oldProjection) },
  }, async current => { runnerInvoked = true; return { laneId: current.laneId, status: "PASS" }; });
  assert.equal(runnerInvoked, false);
  assert.equal(gated.before.outcome, "HUMAN_MATERIAL_GATE");
  assert.equal(gated.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(gated.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["NORMAL_PATH_NOT_EXECUTABLE"]);
});

test("ContinuationCoordinator never invokes the runner at a Material Gate", async () => {
  let invoked = false;
  const result = await new ContinuationCoordinator().advance({ authority: authority(), request: request(), lanes: [lane()], operation: "DEPLOY" }, async current => {
    invoked = true;
    return { laneId: current.laneId, status: "PASS" };
  });
  assert.equal(result.before.outcome, "HUMAN_MATERIAL_GATE");
  assert.equal(invoked, false);
});

test("authorized non-executable states are persisted as checkpoints", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-gate-checkpoint-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const result = await new ContinuationCoordinator(store).advance({ authority: authority(), request: request(), lanes: [lane()], criteria: [{ criterionId: "c1", status: "PENDING", required: true }], operation: "DEPLOY" }, async current => ({ laneId: current.laneId, status: "PASS" }));
    assert.equal(result.before.outcome, "HUMAN_MATERIAL_GATE");
    assert.equal((await store.read())?.lastOutcome, "HUMAN_MATERIAL_GATE");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("runUntilStop completes dependency-ready work in one event-driven turn", async () => {
  const coordinator = new ContinuationCoordinator();
  const result = await coordinator.runUntilStop({
    authority: authority(),
    request: request(),
    lanes: [
      lane({ laneId: "first" }),
      lane({ laneId: "second", dependencies: ["first"] }),
    ],
    criteria: [{ criterionId: "c1", status: "PENDING", required: true }],
    operation: "TEST",
  }, async current => ({ laneId: current.laneId, status: "PASS" }));
  assert.equal(result.turns, 1);
  assert.equal(result.results.length, 2);
  assert.equal(result.results.at(-1)?.laneId, "second");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
});

test("ACC-1 runUntilStop defers projection read until the Normal loop has finished", async () => {
  const projectionInput = accelerationCapsuleInput([]);
  const shadow = accelerationShadowInput(projectionInput);
  let normalWorkFinished = false;
  let projectionReadAfterNormal = false;
  let projectionReadCount = 0;
  let traceSinkCalled = false;
  let traceSinkCalledAfterNormal = false;
  const result = await new ContinuationCoordinator().runUntilStop({
    authority: authority(), request: request(), lanes: [lane()], operation: "TEST", executionResilience: accelerationResilience(),
    accelerationV1: {
      onTraceEvent: () => {
        traceSinkCalled = true;
        traceSinkCalledAfterNormal = normalWorkFinished;
      },
      shadow: {
        ...shadow,
        readCurrentProjection: () => {
          projectionReadCount += 1;
          projectionReadAfterNormal = normalWorkFinished;
          return shadow.readCurrentProjection();
        },
      },
    },
  }, async currentLane => {
    const run = { laneId: currentLane.laneId, status: "PASS" as const };
    normalWorkFinished = true;
    return run;
  });

  assert.equal(result.turns, 1);
  assert.equal(result.results[0]?.status, "PASS");
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.equal(result.accelerationV1?.traceEvents.length, 1);
  assert.equal(projectionReadCount, 1);
  assert.equal(projectionReadAfterNormal, true);
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(traceSinkCalled, true);
  assert.equal(traceSinkCalledAfterNormal, true);
});

test("ACC-1 runUntilStop waits until all scheduler evaluations finish before projection and trace dispatch", async () => {
  const shadow = accelerationShadowInput(accelerationCapsuleInput([]));
  const allowedCapabilities: readonly ContinuationCapability[] = [...CAPABILITIES, "LOCAL_SOURCE_WRITE"];
  let checkpointWrites = 0;
  const runnerLaneIds: string[] = [];
  const projectionReadCheckpointWrites: number[] = [];
  const traceSinkCheckpointWrites: number[] = [];
  const checkpointStore = {
    async write() { checkpointWrites += 1; },
  } as unknown as FileContinuationCheckpointStore;
  const result = await new ContinuationCoordinator(checkpointStore).runUntilStop({
    authority: authority({ allowedCapabilities }),
    request: request({ allowedCapabilities }),
    lanes: [
      lane({ laneId: "writer", mode: "WRITER", repairable: true }),
      lane({ laneId: "repair-one", mode: "REPAIR" }),
      lane({ laneId: "repair-two", mode: "REPAIR", dependencies: ["repair-one"] }),
    ],
    operation: "TEST",
    executionResilience: accelerationResilience(),
    accelerationV1: {
      onTraceEvent: () => { traceSinkCheckpointWrites.push(checkpointWrites); },
      shadow: {
        ...shadow,
        readCurrentProjection: () => {
          projectionReadCheckpointWrites.push(checkpointWrites);
          return shadow.readCurrentProjection();
        },
      },
    },
  }, async currentLane => {
    runnerLaneIds.push(currentLane.laneId);
    return {
      laneId: currentLane.laneId,
      status: currentLane.laneId === "repair-two" ? "PASS" : "FAIL",
    };
  });

  assert.equal(result.turns, 2);
  assert.deepEqual(runnerLaneIds, ["writer", "repair-one"]);
  assert.equal(checkpointWrites, 2);
  assert.equal(result.after.outcome, "AUTO_REPAIR");
  assert.deepEqual(projectionReadCheckpointWrites, [2]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(traceSinkCheckpointWrites.length > 0);
  assert.ok(traceSinkCheckpointWrites.every(writes => writes === 2));
});

test("resumeFromCheckpoint rebinds exact Goal/repository/authority and rechecks expiry", async () => {
  const checkpoint = {
    checkpointVersion: 1 as const,
    goalId: "goal-1",
    repositoryId: "repo-1",
    authorityRecordId: "authority-record-1",
    lanes: [lane()],
    criteria: [{ criterionId: "c1", status: "PENDING" as const, required: true }],
    lastOutcome: "CONTINUE_READY_LANES" as const,
    updatedAt: "2026-09-18T12:00:00.000Z",
  };
  const coordinator = new ContinuationCoordinator();
  const expired = await coordinator.resumeFromCheckpoint(checkpoint, authority(), request(), async current => ({ laneId: current.laneId, status: "PASS" }), new Date("2026-09-20T00:00:00.000Z"));
  assert.equal(expired.before.outcome, "FAIL_CLOSED");
  await assert.rejects(() => coordinator.resumeFromCheckpoint(checkpoint, authority(), { ...request(), goalId: "wrong-goal" }, async current => ({ laneId: current.laneId, status: "PASS" })), /REBIND_MISMATCH/);
});

test("V2 continuation checkpoint resumes only the exact owner-bound Job/Run from fresh state", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-checkpoint-run-binding-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const savedBinding: ContinuationExecutionRunBindingV1 = {
      contractVersion: 1,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      sessionId: "session-1",
      deviceId: "device-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      goalVersionDigest: DIGEST("goal-version"),
      repositoryId: "repo-1",
      repositoryBindingId: "binding-1",
      jobId: "job-1",
      executionRunId: "run-1",
      scopeDigest: DIGEST("approved-scope"),
      semanticRevision: 0,
      authorityRevision: 3,
    };
    const checkpoint = {
      checkpointVersion: 2 as const,
      goalId: "goal-1",
      repositoryId: "repo-1",
      authorityRecordId: "authority-record-1",
      executionRunBindingV1: savedBinding,
      lanes: [lane({ laneId: "blocked-read", status: "WAITING" })],
      criteria: [{ criterionId: "c1", status: "PENDING" as const, required: true }],
      lastOutcome: "WAIT_FOR_DEPENDENCY" as const,
      updatedAt: "2026-09-18T12:00:00.000Z",
    };
    await store.write(checkpoint);
    assert.deepEqual((await store.read())?.executionRunBindingV1, savedBinding);

    const currentBinding = { ...savedBinding, authorityRevision: 4 };
    let executed = 0;
    const coordinator = new ContinuationCoordinator(store);
    const resumed = await coordinator.resumeFromCheckpoint(
      { ...checkpoint, lanes: [lane({ laneId: "fresh-ready", status: "READY" })] },
      authority({ authorityRevision: 4, executionContextId: "run-1" }),
      request({ authorityRevision: 4, executionContextId: "run-1" }),
      async current => { executed += 1; return { laneId: current.laneId, status: "PASS" }; },
      new Date("2026-09-18T12:00:00.000Z"),
      undefined,
      currentBinding,
      "run-1",
    );
    assert.equal(executed, 1);
    assert.equal(resumed.results[0]?.laneId, "fresh-ready", "resume evaluates newly compiled lanes, not stale saved lane status");

    await assert.rejects(() => coordinator.resumeFromCheckpoint(
      checkpoint,
      authority({ authorityRevision: 4, executionContextId: "run-1" }),
      request({ authorityRevision: 4, executionContextId: "run-1" }),
      async current => ({ laneId: current.laneId, status: "PASS" }),
      new Date("2026-09-18T12:00:00.000Z"),
      undefined,
      { ...currentBinding, executionRunId: "run-2" },
      "run-2",
    ), /CHECKPOINT_EXECUTION_RUN_BINDING_MISMATCH/u);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("invalid duplicate, missing, self, and cyclic scheduler state fails closed", () => {
  assert.throws(() => scheduleReadyLanes([lane({ laneId: "same" }), lane({ laneId: "same" })]), /duplicate lane id/);
  assert.throws(() => scheduleReadyLanes([lane({ dependencies: ["missing"] })]), /missing dependency/);
  assert.throws(() => scheduleReadyLanes([lane({ dependencies: ["lane-1"] })]), /self dependency/);
  assert.throws(() => scheduleReadyLanes([
    lane({ laneId: "a", dependencies: ["b"] }),
    lane({ laneId: "b", dependencies: ["a"] }),
  ]), /dependency cycle/);
});

test("writer failure enters AUTO_REPAIR and verifier readiness takes the verifier path", () => {
  const repaired = evaluateContinuation({ authority: authority(), request: request(), lanes: [lane({ mode: "WRITER", status: "FAIL", repairable: true }), lane({ laneId: "repair", mode: "REPAIR" })] });
  assert.equal(repaired.outcome, "AUTO_REPAIR");
  const verifier = evaluateContinuation({ authority: authority(), request: request(), lanes: [lane({ mode: "VERIFIER" })] });
  assert.equal(verifier.outcome, "RUN_VERIFIER");
});

test("post-write Verifier failure remains pending and does not restart Writer or imply Repair authority", () => {
  const lanes = [
    lane({ laneId: "readonly:claim-1", status: "PASS" }),
    lane({ laneId: "writer:goal", mode: "WRITER", status: "PASS", dependencies: ["readonly:claim-1"], repairable: false }),
    lane({ laneId: "verifier:proof-1", mode: "VERIFIER", status: "FAIL", dependencies: ["writer:goal"], repairable: false }),
  ];
  const result = evaluateContinuation({
    authority: authority(),
    request: request(),
    lanes,
    criteria: [{ criterionId: "claim-1", status: "PENDING", required: true }],
  });

  assert.equal(result.outcome, "WAIT_FOR_DEPENDENCY");
  assert.deepEqual(result.schedule.readyLaneIds, []);
  assert.equal(lanes.some(current => current.mode === "REPAIR" && current.status === "READY"), false);
});

test("all criteria PASS closes the Goal and starts successor discovery", () => {
  const result = evaluateContinuation({ authority: authority(), request: request(), lanes: [], criteria: [{ criterionId: "c1", status: "PASS", required: true }] });
  assert.equal(result.outcome, "DISCOVER_SUCCESSOR");
  assert.equal(evaluateClosure([{ criterionId: "c1", status: "PASS", required: true }], []).state, "GOAL_COMPLETE");
  assert.equal(evaluateContinuation({ authority: authority(), request: request(), lanes: [], criteria: [{ criterionId: "c1", status: "PASS", required: true }], successor: null }).outcome, "CLOSE_GOAL");
});

test("successor admission happens only after the same Goal is closed", () => {
  const result = evaluateContinuation({
    authority: authority(),
    request: request(),
    lanes: [],
    criteria: [{ criterionId: "c1", status: "PASS", required: true }],
    successor: { goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1", scope: ["src/a.ts"], capabilities: ["LOCAL_REPO_READONLY"], authorityRevision: 3, source: "ROADMAP" },
  });
  assert.equal(result.outcome, "ADMIT_SUCCESSOR");
});

test("lane scope, lane capability, and lane material gate are enforced", () => {
  assert.equal(evaluateContinuation({ authority: authority({ allowedCapabilities: ["LOCAL_REPO_READONLY"] }), request: { ...request(), capabilities: ["LOCAL_REPO_READONLY"] }, lanes: [lane({ mode: "WRITER" })] }).outcome, "FAIL_CLOSED");
  assert.equal(evaluateContinuation({ authority: authority(), request: request(), lanes: [lane({ scope: ["src/other.ts"] })] }).outcome, "FAIL_CLOSED");
  assert.equal(evaluateContinuation({ authority: authority(), request: request(), lanes: [lane({ materialGate: true })] }).outcome, "HUMAN_MATERIAL_GATE");
});

test("runner result identity is exact and malformed results fail closed", async () => {
  await assert.rejects(() => runReadySchedule(scheduleReadyLanes([lane()]), [lane()], async () => ({ laneId: "other", status: "PASS" })), /RUNNER_RESULT_INVALID/);
});

test("forged or stale schedules fail closed before a runner is invoked", async () => {
  const lanes = [lane()];
  const valid = scheduleReadyLanes(lanes);
  const forged = { ...valid, batches: [...valid.batches, { mode: "SINGLE_SERIAL_WRITER" as const, laneIds: ["lane-1"] }] };
  await assert.rejects(() => runReadySchedule(forged, lanes, async current => ({ laneId: current.laneId, status: "PASS" })), /schedule/);
});

test("nested checkpoint lane and criterion fields are strict", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-nested-checkpoint-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    await assert.rejects(() => store.write({ checkpointVersion: 1, goalId: "goal-1", repositoryId: "repo-1", authorityRecordId: "authority-record-1", lanes: [lane({ unexpected: true } as never)], criteria: [], lastOutcome: "CONTINUE_READY_LANES", updatedAt: "2026-09-18T12:00:00.000Z" }), /unknown field/);
    await assert.rejects(() => store.write({ checkpointVersion: 1, goalId: "goal-1", repositoryId: "repo-1", authorityRecordId: "authority-record-1", lanes: [], criteria: [{ criterionId: "c1", status: "PENDING", required: true, unexpected: true }], lastOutcome: "CONTINUE_READY_LANES", updatedAt: "2026-09-18T12:00:00.000Z" } as never), /unknown field/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("blocked material criterion is distinct from a blocked lane", () => {
  assert.equal(evaluateClosure([{ criterionId: "c1", status: "BLOCKED", required: true, materialGate: true }], []).state, "BLOCKED_MATERIAL_GATE");
  assert.equal(evaluateClosure([{ criterionId: "c1", status: "BLOCKED", required: true }], []).state, "BLOCKED_LANE");
});

test("successor discovery follows PM, roadmap, then derived precedence", () => {
  const candidate = { goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1", scope: ["src/a.ts"], capabilities: CAPABILITIES, authorityRevision: 3, source: "ROADMAP" as const };
  assert.equal(discoverSuccessor({ roadmapSuccessor: candidate }).source, "ROADMAP");
  assert.equal(discoverSuccessor({}).state, "NO_SUCCESSOR");
  assert.equal(discoverSuccessor({ explicitPmApproved: { ...candidate, source: "ROADMAP" } }).state, "INVALID");
});

test("successor inside envelope is admitted; new Goal or expanded scope requires Human", () => {
  const record = authority();
  const inside = admitSuccessor(record, { goalId: "goal-1", repositoryId: "repo-1", workspaceId: "workspace-1", scope: ["src/a.ts"], capabilities: ["LOCAL_REPO_READONLY"], authorityRevision: 3, source: "ROADMAP" });
  const outside = admitSuccessor(record, { kind: "NEW_GOAL", goalId: "goal-2", repositoryId: "repo-1", workspaceId: "workspace-1", scope: ["src/a.ts"], capabilities: ["LOCAL_REPO_READONLY"], authorityRevision: 3, source: "ROADMAP" });
  assert.equal(inside.state, "PASS");
  assert.equal(outside.state, "HUMAN_GATE_REQUIRED");
});

test("material operations always stop for Human while local commit is non-material", () => {
  assert.equal(classifyMaterialOperation("PUSH"), "MATERIAL_GATE");
  assert.equal(classifyMaterialOperation("MERGE"), "MATERIAL_GATE");
  assert.equal(classifyMaterialOperation("DEPLOY"), "MATERIAL_GATE");
  assert.equal(classifyMaterialOperation("BUILD"), "NON_MATERIAL");
  assert.equal(classifyMaterialOperation("AUTO_REPAIR"), "NON_MATERIAL");
  assert.equal(classifyMaterialOperation("LOCAL_COMMIT"), "NON_MATERIAL");
  const result = evaluateContinuation({ authority: authority(), request: request(), operation: "PUSH", lanes: [lane()] });
  assert.equal(result.outcome, "HUMAN_MATERIAL_GATE");
});

test("every registered material boundary is fail-closed", () => {
  for (const operation of MATERIAL_OPERATIONS) {
    const result = evaluateContinuation({ authority: authority(), request: request(), operation, lanes: [lane()] });
    assert.equal(result.outcome, "HUMAN_MATERIAL_GATE", operation);
  }
});

test("tampered authority metadata fails closed instead of granting continuation", () => {
  const result = validateAuthorityEnvelope({ ...authority(), sourceAuthority: "HUMAN" as const, materialBoundaryPolicy: "HUMAN_REQUIRED" as const, contractVersion: 99 as never }, request());
  assert.equal(result.reason, "INVALID_RECORD");
});

test("unknown state, unknown operation, and self-untrusted continuation fail closed", () => {
  const unknownState = evaluateContinuation({ authority: authority(), request: request(), lanes: [], unknownState: true });
  assert.equal(unknownState.outcome, "FAIL_CLOSED");
  const unknownOperation = evaluateContinuation({ authority: authority(), request: request(), operation: "UNKNOWN_OPERATION" as never, lanes: [] });
  assert.equal(unknownOperation.outcome, "FAIL_CLOSED");
});

test("capability confinement does not infer source write or Git lifecycle", () => {
  const record = authority({ allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"] });
  const result = validateAuthorityEnvelope(record, { ...request(), capabilities: ["LOCAL_SOURCE_WRITE"] });
  assert.equal(result.reason, "CAPABILITY_EXPANSION");
  assert.equal(validateAuthorityEnvelope(record, { ...request(), capabilities: ["GIT_LIFECYCLE"] }).reason, "CAPABILITY_EXPANSION");
});

test("turn limit is durable and fail-closed after an unresolved repair turn", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-turn-limit-"));
  try {
    const store = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const result = await new ContinuationCoordinator(store).runUntilStop({
      authority: authority(),
      request: request(),
      lanes: [
        lane({ mode: "WRITER", status: "FAIL", repairable: true }),
        lane({ laneId: "repair", mode: "REPAIR" }),
      ],
      criteria: [{ criterionId: "c1", status: "PENDING", required: true }],
      operation: "TEST",
    }, async current => ({ laneId: current.laneId, status: "PASS" }), new Date("2026-09-18T12:00:00.000Z"), 1);
    assert.equal(result.turns, 1);
    assert.equal(result.after.outcome, "FAIL_CLOSED");
    assert.equal((await store.read())?.lastOutcome, "FAIL_CLOSED");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
