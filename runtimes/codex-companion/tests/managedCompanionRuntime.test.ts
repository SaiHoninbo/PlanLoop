import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ACCELERATION_CAPSULE_SOURCE_KEYS_V1,
  INFORMATION_GAIN_KEYS_V1,
  compileMinimumSufficientExecutionCapsuleV1,
  createPlanLoopGovernanceBinding,
  type MinimumSufficientExecutionCapsuleV1Input,
  type InformationGainObservationV1,
  type PlanLoopGovernanceBinding as PlanLoopGovernanceContract,
} from "@planloop/shared-contracts";
import {
  FailClosedAdmission,
  PlanLoopGovernanceBinding,
  bindPlanLoopGovernanceCheckpoint,
  createManagedCompanionRuntime,
  createManagedSourceMutationRuntime,
  createProductionManagedCompanionRuntime,
  createProductionManagedSourceMutationRuntime,
  managedCodexAppServerEnvironment,
  resolveVerifiedBundledCodexRuntime,
  type AuthenticatedCloudMaterialAuthorizationTransport,
  type AuthoritativeWorkContextReader,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
} from "../src/index.js";
import { createAuthoritySatisfactionRecord, type ContinuationAccelerationNormalPathV1, type ContinuationCheckpoint, type ContinuationLane, type FileContinuationCheckpointStore } from "../src/continuationEngine.js";
import type { ManagedCompanionContinuationInput } from "../src/managedCompanionRuntime.js";
import type { PlanLoopGovernanceCheckpoint } from "../src/planloopGovernanceBinding.js";
import { impactScopedVerificationFixtureV1 } from "./impactScopedVerificationFixtureV1.js";
import {
  UI_SEMANTIC_PRODUCT_LANE_ID,
  uiSemanticProductReadbacks,
} from "./uiSemanticImpactProductWiringV1.fixture.js";

type TestAccelerationProjectionProvider = NonNullable<NonNullable<Parameters<typeof createManagedCompanionRuntime>[0]["continuation"]>["accelerationProjectionProvider"]>;

function ownerInput() {
  const context = {
    authenticated: true as const,
    organizationId: "org-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    sessionId: "session-companion-entrypoint-v1",
    deviceId: "device-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    goalId: "goal-companion-entrypoint-v1",
    authorityRevision: 5,
    expiresAt: "2099-01-01T00:00:00.000Z",
    capabilityReference: "capability://cloud/companion-entrypoint-v1",
  };
  let provisioningCalls = 0;
  let executionCalls = 0;
  const runtime = {
    readContext: async () => context,
    provision: async () => { provisioningCalls += 1; throw new Error("must not provision during construction"); },
    readiness: async () => { throw new Error("must not probe during construction"); },
    execute: async () => { executionCalls += 1; throw new Error("must not execute during construction"); },
    reconcileExecution: async () => { throw new Error("must not reconcile during construction"); },
    retire: async () => { throw new Error("must not retire during construction"); },
  };
  const materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport = {
    readContext: async () => context,
    read: async ({ grant }) => ({ ...grant, organizationId: context.organizationId }),
    consume: async () => { throw new Error("must not consume during construction"); },
  };
  const transport: CodexAppServerTransport = {
    request: async (_method: string, _params: Record<string, unknown>): Promise<JsonRpcMessage> => ({}),
    notify: () => undefined,
    onNotification: () => () => undefined,
    onExit: () => () => undefined,
    close: () => undefined,
  };
  const input = {
    provider: {} as IsolatedWorkspaceProvider,
    reader: { read: async () => { throw new Error("reader must not be called during construction"); } } as AuthoritativeWorkContextReader,
    delegate: {
      admitTurnStart: async () => { throw new Error("delegate must not be called during construction"); },
      admitInterrupt: async () => { throw new Error("delegate must not be called during construction"); },
      admitReplacement: async () => { throw new Error("delegate must not be called during construction"); },
    } as CodexExecutionAdmission,
    createTransport: () => transport,
    trustedOperatorRuntimeEnabled: true as const,
    authenticatedCloudRuntimeChannels: {
      runtime,
      materialAuthorization,
      materialAuthorizationContext: context,
      executionJournalPath: "/private/tmp/planloop-companion-entrypoint-v1.json",
    },
  };
  return { input, counters: () => ({ provisioningCalls, executionCalls }) };
}

function codexRuntimeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planloop-managed-codex-")));
  const binaryPath = join(root, "codex", "bin", "codex");
  mkdirSync(join(root, "codex", "bin"), { recursive: true });
  const artifact = Buffer.from("#!/bin/sh\nexit 0\n", "utf8");
  writeFileSync(binaryPath, artifact);
  chmodSync(binaryPath, 0o755);
  writeFileSync(join(root, "runtime-manifest.json"), JSON.stringify({
    manifest_version: 1,
    codex_runtime: {
      status: "INCLUDED",
      relative_path: "codex/bin/codex",
      version: "0.157.1",
      source_release_url: "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz",
      artifact_sha256: createHash("sha256").update(artifact).digest("hex"),
    },
  }));
  return { root, binaryPath };
}

function managedAccelerationProjectionInput(
  normalPath: ContinuationAccelerationNormalPathV1,
  overrides: {
    authorityRevision?: number;
    writerEpoch?: number;
    writerFencingToken?: number;
    staleEvidence?: boolean;
  } = {},
): MinimumSufficientExecutionCapsuleV1Input {
  const sourceVersions = ACCELERATION_CAPSULE_SOURCE_KEYS_V1.map((sourceKey, index) => ({
    sourceKey,
    revision: 1,
    digest: createHash("sha256").update(`managed-acc-source:${sourceKey}:${overrides.authorityRevision ?? 5}:${overrides.writerEpoch ?? 1}:${overrides.writerFencingToken ?? 1}:${overrides.staleEvidence === true}:${index}`).digest("hex"),
  }));
  return {
    identity: { goalId: normalPath.request.goalId, goalVersionId: "goal-version-managed-acc-v1", repositoryId: normalPath.request.repositoryId, repositoryBindingId: "binding-managed-acc-v1" },
    repository: { branch: "main", head: "a".repeat(40), worktreeState: "CLEAN" },
    authority: {
      disposition: normalPath.after.authority.valid ? "AUTHORIZED" : "BLOCKED",
      dispositionReasonCode: normalPath.after.authority.valid ? "AUTHORITY_VALID" : "AUTHORITY_BLOCKED",
      authorityRevision: overrides.authorityRevision ?? normalPath.request.authorityRevision,
      scopeApprovalId: normalPath.authority?.approvalEvidenceRef ?? "approval-managed-acc-v1",
      writerLeaseId: "lease-managed-acc-v1",
      writerEpoch: overrides.writerEpoch ?? 1,
      writerFencingToken: overrides.writerFencingToken ?? 1,
      writerStatus: "ACTIVE",
    },
    evidence: {
      reusable: overrides.staleEvidence ? [] : ["evidence-managed-acc-v1"],
      stale: overrides.staleEvidence ? ["evidence-managed-acc-v1"] : [],
      inapplicable: [],
      notProven: [],
    },
    continuation: {
      readyLaneSet: [...normalPath.after.schedule.readyLaneIds],
      blockedLaneSet: [...normalPath.after.schedule.blockedLaneIds],
    },
    verification: { requiredObligations: ["verify-managed-acc-v1"] },
    materialOperations: { dispositions: [{ operation: "TEST", disposition: "NON_MATERIAL" }] },
    runtimeKnowledge: { status: "READY", runtimeId: "runtime-managed-acc-v1" },
    sourceVersions,
  };
}

function managedNormalAccelerationSemantics(input: MinimumSufficientExecutionCapsuleV1Input) {
  return {
    AUTHORITY_DISPOSITION: {
      disposition: input.authority.disposition === "AUTHORIZED" ? "AUTHORIZED" as const : "BLOCKED" as const,
      reasonCode: input.authority.dispositionReasonCode,
      authorityRevision: input.authority.authorityRevision,
      scopeApprovalId: input.authority.scopeApprovalId,
    },
    EVIDENCE_APPLICABILITY: [
      ...input.evidence.reusable.map(evidenceId => ({ evidenceId, applicability: "REUSABLE" as const })),
      ...input.evidence.stale.map(evidenceId => ({ evidenceId, applicability: "STALE" as const })),
      ...input.evidence.inapplicable.map(evidenceId => ({ evidenceId, applicability: "INAPPLICABLE" as const })),
      ...input.evidence.notProven.map(evidenceId => ({ evidenceId, applicability: "NOT_PROVEN" as const })),
    ],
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

function managedAccelerationContinuation(provider: TestAccelerationProjectionProvider | undefined, runner: (lane: ContinuationLane) => Promise<{ laneId: string; status: "PASS" | "FAIL" }>) {
  const authority = createAuthoritySatisfactionRecord({
    recordId: "managed-acc-authority-1",
    goalId: "goal-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"],
    authorityRevision: 5,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-managed-acc-v1",
    approvedAt: "2098-01-01T00:00:00.000Z",
    validUntil: "2099-01-02T00:00:00.000Z",
    executionContextId: "context-managed-acc-v1",
  });
  const first: ContinuationLane = {
    laneId: "managed-acc-lane",
    mode: "READONLY",
    status: "READY",
    dependencies: [],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  return {
    input: {
      authority,
      request: {
        goalId: authority.goalId,
        workspaceId: authority.workspaceId,
        repositoryId: authority.repositoryId,
        scope: authority.approvedScope,
        capabilities: authority.allowedCapabilities,
        authorityRevision: authority.authorityRevision,
      },
      lanes: [first],
      operation: "TEST" as const,
    },
    runner,
    accelerationProjectionProvider: provider,
    now: () => new Date("2099-01-01T00:01:00.000Z"),
  };
}

function managedResumeGovernanceBinding(overrides: {
  goalId?: string;
  authorityRevision?: number;
  humanIntent?: "GO" | "STOP" | "CANCEL" | "NONE";
  materialGate?: boolean;
} = {}): PlanLoopGovernanceContract {
  const goalId = overrides.goalId ?? "goal-companion-entrypoint-v1";
  const goalVersionId = "goal-version-companion-entrypoint-v1";
  return createPlanLoopGovernanceBinding({
    goalId,
    goalVersionId,
    authorityRevision: overrides.authorityRevision ?? 5,
    observedAt: "2099-01-01T00:00:00.000Z",
    freshness: "FRESH",
    sourceAuthority: "PLANLOOP_CONTROL_PLANE",
    semanticIdentity: {
      goalId,
      goalVersionId,
      repositoryId: "repository-companion-entrypoint-v1",
      repositoryBindingId: "binding-companion-entrypoint-v1",
      worktreeIdentity: "worktree-companion-entrypoint-v1",
      writerCustody: "lease-companion-entrypoint-v1",
      runtimeIdentity: "runtime-companion-entrypoint-v1",
      evidenceFreshness: "FRESH",
      verifierState: "READY",
      lifecyclePhase: "EXECUTION",
      nextExecutableLane: "managed-acc-lane",
      materialGate: overrides.materialGate ?? false,
      humanIntent: overrides.humanIntent ?? "GO",
    },
  });
}

function managedResumeCheckpoint(
  governanceBinding: PlanLoopGovernanceContract,
  overrides: Partial<ContinuationCheckpoint> = {},
): PlanLoopGovernanceCheckpoint {
  const checkpoint: ContinuationCheckpoint = {
    checkpointVersion: 1,
    goalId: "goal-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    authorityRecordId: "managed-acc-authority-1",
    lanes: [{
      laneId: "managed-acc-lane",
      mode: "READONLY",
      status: "READY",
      dependencies: [],
      scope: ["runtimes/codex-companion"],
      requiredCapabilities: ["LOCAL_REPO_READONLY"],
    }],
    criteria: [],
    lastOutcome: "CONTINUE_READY_LANES",
    updatedAt: "2099-01-01T00:01:00.000Z",
    ...overrides,
  };
  return bindPlanLoopGovernanceCheckpoint(checkpoint, governanceBinding);
}

function managedResumeFixture(options: {
  checkpoint?: PlanLoopGovernanceCheckpoint | null;
  checkpointBinding?: PlanLoopGovernanceContract;
  checkpointOverrides?: Partial<ContinuationCheckpoint>;
  currentBinding?: PlanLoopGovernanceContract;
  requestAuthorityRevision?: number;
} = {}) {
  const { input } = ownerInput();
  let runnerCalls = 0;
  let checkpointReads = 0;
  let governanceReads = 0;
  const callSequence: string[] = [];
  const base = managedAccelerationContinuation(undefined, async lane => {
    runnerCalls += 1;
    callSequence.push(`runner:${lane.laneId}`);
    return { laneId: lane.laneId, status: "PASS" };
  });
  const checkpoint = options.checkpoint === undefined
    ? managedResumeCheckpoint(
      options.checkpointBinding ?? managedResumeGovernanceBinding(),
      options.checkpointOverrides,
    )
    : options.checkpoint;
  const governanceBinding = new PlanLoopGovernanceBinding({
    read: async () => {
      governanceReads += 1;
      callSequence.push("current-governance-read");
      return options.currentBinding ?? managedResumeGovernanceBinding();
    },
  }, new FailClosedAdmission(), { now: () => new Date("2099-01-01T00:01:00.000Z") });
  const continuation: ManagedCompanionContinuationInput = {
    ...base,
    input: {
      ...base.input,
      request: {
        ...base.input.request,
        authorityRevision: options.requestAuthorityRevision ?? base.input.request.authorityRevision,
      },
    },
    resume: {
      readCheckpoint: async () => {
        checkpointReads += 1;
        callSequence.push("checkpoint-read");
        return checkpoint;
      },
      governanceBinding,
    },
  };
  return {
    runtime: createManagedCompanionRuntime({ ...input, continuation }),
    counts: () => ({ runnerCalls, checkpointReads, governanceReads }),
    callSequence: () => [...callSequence],
  };
}

test("construction exposes only bounded ingress and trusted-runtime operations", () => {
  const { input, counters } = ownerInput();
  const companion = createManagedCompanionRuntime(input);

  assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
  assert.equal("provider" in companion, false);
  assert.equal("authority" in companion, false);
  assert.equal("lifecycle" in companion, false);
  assert.equal("executionJournal" in companion, false);
  assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
});

test("managed resume reads a governance-bound checkpoint and runs its READY lane", async () => {
  const fixture = managedResumeFixture();
  assert.equal(typeof fixture.runtime.resumeFromCheckpoint, "function");
  assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 0, governanceReads: 0 });

  const result = await fixture.runtime.resumeFromCheckpoint!();

  assert.deepEqual(result.results, [{ laneId: "managed-acc-lane", status: "PASS" }]);
  assert.deepEqual(fixture.counts(), { runnerCalls: 1, checkpointReads: 1, governanceReads: 1 });
  assert.deepEqual(fixture.callSequence(), ["checkpoint-read", "current-governance-read", "runner:managed-acc-lane"]);
});

test("managed resume fails closed when no checkpoint is available", async () => {
  const fixture = managedResumeFixture({ checkpoint: null });

  await assert.rejects(
    () => fixture.runtime.resumeFromCheckpoint!(),
    /MANAGED_COMPANION_RESUME_CHECKPOINT_NOT_FOUND/u,
  );
  assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 1, governanceReads: 0 });
});

test("managed resume rejects checkpoints for another Goal or repository", async t => {
  await t.test("another Goal", async () => {
    const fixture = managedResumeFixture({ checkpointOverrides: { goalId: "goal-other" } });
    await assert.rejects(() => fixture.runtime.resumeFromCheckpoint!(), /CONTINUATION_REBIND_MISMATCH/u);
    assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 1, governanceReads: 1 });
  });

  await t.test("another repository", async () => {
    const fixture = managedResumeFixture({ checkpointOverrides: { repositoryId: "repository-other" } });
    await assert.rejects(() => fixture.runtime.resumeFromCheckpoint!(), /CONTINUATION_REBIND_MISMATCH/u);
    assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 1, governanceReads: 1 });
  });
});

test("managed resume rebinds a stale authority revision only after current governance readback", async () => {
  const fixture = managedResumeFixture({
    checkpointBinding: managedResumeGovernanceBinding({ authorityRevision: 4 }),
    currentBinding: managedResumeGovernanceBinding({ authorityRevision: 5 }),
    requestAuthorityRevision: 4,
  });

  const result = await fixture.runtime.resumeFromCheckpoint!();

  assert.equal(result.results.length, 1);
  assert.deepEqual(fixture.counts(), { runnerCalls: 1, checkpointReads: 1, governanceReads: 1 });
  assert.deepEqual(fixture.callSequence(), ["checkpoint-read", "current-governance-read", "runner:managed-acc-lane"]);
});

test("managed resume blocks current human STOP and material gates", async t => {
  await t.test("human STOP", async () => {
    const fixture = managedResumeFixture({
      currentBinding: managedResumeGovernanceBinding({ humanIntent: "STOP" }),
    });
    await assert.rejects(() => fixture.runtime.resumeFromCheckpoint!(), /CURRENT_HUMAN_STOP/u);
    assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 1, governanceReads: 1 });
  });

  await t.test("material gate", async () => {
    const fixture = managedResumeFixture({
      currentBinding: managedResumeGovernanceBinding({ materialGate: true }),
    });
    await assert.rejects(() => fixture.runtime.resumeFromCheckpoint!(), /HUMAN_MATERIAL_GATE/u);
    assert.deepEqual(fixture.counts(), { runnerCalls: 0, checkpointReads: 1, governanceReads: 1 });
  });
});

test("construction requires explicit trusted runtime and owner channels", () => {
  const { input } = ownerInput();
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, trustedOperatorRuntimeEnabled: false as never }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "TRUSTED_RUNTIME_REQUIRED",
  );
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, authenticatedCloudRuntimeChannels: undefined }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "OWNER_CHANNELS_REQUIRED",
  );
});

test("source-mutation runtime constructs from the existing ingress without TrustedOperatorRuntime", () => {
  const { input } = ownerInput();
  const sourceMutation = createManagedSourceMutationRuntime({
    provider: input.provider,
    reader: input.reader,
    delegate: input.delegate,
    createTransport: input.createTransport,
  });

  assert.deepEqual(Object.keys(sourceMutation), ["ingress"]);
  assert.equal(typeof sourceMutation.ingress.run, "function");
  assert.equal("execute" in sourceMutation, false);
  assert.equal("recoverPending" in sourceMutation, false);
});

test("production construction wires the real providers without starting them", () => {
  const { input, counters } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const fixture = codexRuntimeFixture();
  try {
    const verified = resolveVerifiedBundledCodexRuntime(fixture.root);
    assert.equal(verified.binaryPath, fixture.binaryPath);
    assert.equal(verified.version, "0.157.1");
    const companion = createProductionManagedCompanionRuntime({
      ...owner,
      canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => {
        throw new Error("Git must remain lazy until an admitted execution run");
      },
    });

    assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
    assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("production Companion constructor forwards its owner ACC provider after Normal completion", async () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const fixture = codexRuntimeFixture();
  let providerCalls = 0;
  let laneCompleted = false;
  try {
    const continuation = managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: normalPath => {
        providerCalls += 1;
        assert.equal(laneCompleted, true);
        const projectionInput = managedAccelerationProjectionInput(normalPath);
        return {
          currentCapsuleInput: projectionInput,
          normalSourceVersions: projectionInput.sourceVersions,
          normalSemanticOutputs: managedNormalAccelerationSemantics(projectionInput),
        };
      },
    }, async lane => {
      laneCompleted = true;
      return { laneId: lane.laneId, status: "PASS" };
    });
    const companion = createProductionManagedCompanionRuntime({
      ...owner,
      continuation,
      canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => {
        throw new Error("Git must remain lazy until an admitted execution run");
      },
    });
    const result = await companion.continueUntilStop!();

    assert.equal(providerCalls, 1);
    assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
    assert.equal(result.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
    assert.equal(result.lanes[0]?.status, "PASS");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("production source-mutation runtime verifies bundled Codex and composes ingress without material channels", () => {
  const { input, counters } = ownerInput();
  const {
    provider: _fixtureProvider,
    createTransport: _fixtureTransport,
    trustedOperatorRuntimeEnabled: _trustedOperatorRuntimeEnabled,
    authenticatedCloudRuntimeChannels: _authenticatedCloudRuntimeChannels,
    ...owner
  } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  void _trustedOperatorRuntimeEnabled;
  void _authenticatedCloudRuntimeChannels;
  const fixture = codexRuntimeFixture();
  try {
    const sourceMutation = createProductionManagedSourceMutationRuntime({
      ...owner,
      canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => {
        throw new Error("Git must remain lazy until an admitted execution run");
      },
    });

    assert.deepEqual(Object.keys(sourceMutation), ["ingress"]);
    assert.equal(typeof sourceMutation.ingress.run, "function");
    assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("production construction rejects non-absolute provider paths", () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  assert.throws(
    () => createProductionManagedCompanionRuntime({
      ...owner,
      canonicalRepositoryPath: "relative/repository",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: "/private/tmp/missing-runtime",
    }),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CANONICAL_REPOSITORY_PATH_REQUIRED",
  );
});

test("production Codex source fails closed when the bundle manifest has no packaged product binary", () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planloop-no-codex-")));
  writeFileSync(join(root, "runtime-manifest.json"), JSON.stringify({
    manifest_version: 1,
    codex_runtime: { status: "NOT_INCLUDED" },
  }));
  try {
    assert.throws(
      () => createProductionManagedCompanionRuntime({
        ...owner,
        canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
        isolatedWorkspaceRoot: "/private/tmp",
        codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
        runtimeDirectory: root,
      }),
      error => error instanceof Error
        && error.name === "ProductionManagedCompanionRuntimeConstructionError"
        && (error as Error & { code?: string }).code === "CODEX_BINARY_PROVENANCE_REQUIRED",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex manifest digest mismatch and noncanonical executable path fail closed", () => {
  const fixture = codexRuntimeFixture();
  try {
    writeFileSync(fixture.binaryPath, "changed");
    assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_BINARY_DIGEST_MISMATCH/);
    writeFileSync(join(fixture.root, "runtime-manifest.json"), JSON.stringify({
      manifest_version: 1,
      codex_runtime: {
        status: "INCLUDED",
        relative_path: "other/codex",
        version: "0.157.1",
        source_release_url: "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz",
        artifact_sha256: createHash("sha256").update("changed").digest("hex"),
      },
    }));
    assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_PROVENANCE_INVALID/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("Codex resolver rejects non-pinned release version and source", () => {
  const fixture = codexRuntimeFixture();
  const manifestPath = join(fixture.root, "runtime-manifest.json");
  try {
    const validManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      manifest_version: number;
      codex_runtime: Record<string, unknown>;
    };
    for (const codexRuntime of [
      { ...validManifest.codex_runtime, version: "0.157.2" },
      { ...validManifest.codex_runtime, source_release_url: "https://vendor.example/codex" },
    ]) {
      writeFileSync(manifestPath, JSON.stringify({ ...validManifest, codex_runtime: codexRuntime }));
      assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_PROVENANCE_INVALID/);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("managed Codex app-server receives only its isolated home environment", () => {
  assert.deepEqual(
    managedCodexAppServerEnvironment("/private/tmp/PlanLoop Desktop/Managed Companion/codex-home"),
    {
      HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      CODEX_HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
  );
  assert.throws(
    () => managedCodexAppServerEnvironment("relative/.codex"),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CODEX_HOME_PATH_REQUIRED",
  );
});

test("the production Companion owner drains dependency-ready lanes in one runUntilStop turn", async () => {
  const { input } = ownerInput();
  const executed: string[] = [];
  const authority = createAuthoritySatisfactionRecord({
    recordId: "continuation-authority-1",
    goalId: "goal-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"],
    authorityRevision: 5,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-1",
    approvedAt: "2098-01-01T00:00:00.000Z",
    validUntil: "2099-01-02T00:00:00.000Z",
    executionContextId: "context-companion-entrypoint-v1",
  });
  const first: ContinuationLane = {
    laneId: "continuation-first",
    mode: "READONLY",
    status: "READY",
    dependencies: [],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const second: ContinuationLane = {
    laneId: "continuation-second",
    mode: "READONLY",
    status: "READY",
    dependencies: [first.laneId],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const companion = createManagedCompanionRuntime({
    ...input,
    continuation: {
      input: {
        authority,
        request: {
          goalId: authority.goalId,
          workspaceId: authority.workspaceId,
          repositoryId: authority.repositoryId,
          scope: authority.approvedScope,
          capabilities: authority.allowedCapabilities,
          authorityRevision: authority.authorityRevision,
        },
        lanes: [first, second],
        criteria: [{ criterionId: "continuation-criterion", status: "PENDING", required: true }],
        operation: "TEST",
      },
      runner: async lane => {
        executed.push(lane.laneId);
        return { laneId: lane.laneId, status: "PASS" };
      },
      now: () => new Date("2099-01-01T00:01:00.000Z"),
    },
  });

  assert.equal(typeof companion.continueUntilStop, "function");
  const result = await companion.continueUntilStop!();
  assert.equal(result.turns, 1);
  assert.deepEqual(executed, [first.laneId, second.laneId]);
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
});

test("managed Companion injects a fresh ACC-1 projection provider after Normal completion", async () => {
  const { input } = ownerInput();
  let laneCompleted = false;
  let providerCalls = 0;
  let normalResultAfterProvider: string | null = null;
  const continuation = managedAccelerationContinuation({
    mode: "SHADOW",
    readCurrentProjection: normalPath => {
      providerCalls += 1;
      assert.equal(laneCompleted, true);
      assert.equal(normalPath.results.length, 1);
      assert.equal(normalPath.results[0]?.status, "PASS");
      const projectionInput = managedAccelerationProjectionInput(normalPath);
      normalResultAfterProvider = normalPath.after.outcome;
      return {
        currentCapsuleInput: projectionInput,
        normalSourceVersions: projectionInput.sourceVersions,
        normalSemanticOutputs: managedNormalAccelerationSemantics(projectionInput),
      };
    },
  }, async lane => {
    laneCompleted = true;
    return { laneId: lane.laneId, status: "PASS" };
  });
  const companion = createManagedCompanionRuntime({ ...input, continuation });
  const result = await companion.continueUntilStop!();

  assert.equal(providerCalls, 1);
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  assert.equal(result.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
  assert.equal(result.lanes[0]?.status, "PASS");
  assert.equal(result.after.outcome, normalResultAfterProvider);
});

test("managed ACC-1 provider invalidates changed authority and recompiles current lease/evidence", async () => {
  const { input } = ownerInput();
  let changedAuthorityOutcome: string | null = null;
  const writerProjections: MinimumSufficientExecutionCapsuleV1Input[] = [];
  const authorityCompanion = createManagedCompanionRuntime({
    ...input,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: normalPath => {
        const projectionInput = managedAccelerationProjectionInput(normalPath, { authorityRevision: 6 });
        return {
          currentCapsuleInput: projectionInput,
          normalSourceVersions: projectionInput.sourceVersions,
          normalSemanticOutputs: managedNormalAccelerationSemantics(projectionInput),
        };
      },
    }, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const changedAuthority = await authorityCompanion.continueUntilStop!();
  changedAuthorityOutcome = changedAuthority.after.outcome;
  assert.equal(changedAuthority.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(changedAuthority.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["CURRENT_GOVERNED_CONTEXT_MISMATCH"]);

  const { input: writerInput } = ownerInput();
  const writerCompanion = createManagedCompanionRuntime({
    ...writerInput,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: normalPath => {
        const projectionInput = managedAccelerationProjectionInput(normalPath, { writerEpoch: 2, writerFencingToken: 9 });
        const oldProjection = managedAccelerationProjectionInput(normalPath);
        writerProjections.push(projectionInput);
        const expectedCurrent = compileMinimumSufficientExecutionCapsuleV1(projectionInput);
        const oldCapsule = compileMinimumSufficientExecutionCapsuleV1(oldProjection);
        assert.equal(expectedCurrent.state, "COMPILED");
        assert.equal(oldCapsule.state, "COMPILED");
        assert.notEqual(expectedCurrent.capsule.capsuleDigest, oldCapsule.capsule.capsuleDigest);
        return {
          currentCapsuleInput: projectionInput,
          normalSourceVersions: projectionInput.sourceVersions,
          normalSemanticOutputs: managedNormalAccelerationSemantics(projectionInput),
        };
      },
    }, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const changedWriter = await writerCompanion.continueUntilStop!();
  assert.equal(changedWriter.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  assert.equal(changedWriter.accelerationV1?.shadowEvaluation?.capsuleDigest,
    compileMinimumSufficientExecutionCapsuleV1(writerProjections[0]!).capsule?.capsuleDigest);
  assert.equal(writerProjections[0]?.authority.writerEpoch, 2);
  assert.equal(writerProjections[0]?.authority.writerFencingToken, 9);

  const { input: evidenceInput } = ownerInput();
  const evidenceProjections: MinimumSufficientExecutionCapsuleV1Input[] = [];
  const evidenceNormalOutputs: ReturnType<typeof managedNormalAccelerationSemantics>[] = [];
  let evidenceIsStale = false;
  let evidenceReadCount = 0;
  const evidenceCompanion = createManagedCompanionRuntime({
    ...evidenceInput,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: normalPath => {
        evidenceReadCount += 1;
        const projectionInput = managedAccelerationProjectionInput(normalPath, { staleEvidence: evidenceIsStale });
        evidenceProjections.push(projectionInput);
        const normalOutputs = managedNormalAccelerationSemantics(projectionInput);
        evidenceNormalOutputs.push(normalOutputs);
        return {
          currentCapsuleInput: projectionInput,
          normalSourceVersions: projectionInput.sourceVersions,
          normalSemanticOutputs: normalOutputs,
        };
      },
    }, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const reusableEvidence = await evidenceCompanion.continueUntilStop!();
  evidenceIsStale = true;
  const staleEvidence = await evidenceCompanion.continueUntilStop!();
  assert.equal(evidenceReadCount, 2);
  assert.equal(reusableEvidence.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  assert.equal(staleEvidence.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  assert.notEqual(reusableEvidence.accelerationV1?.shadowEvaluation?.capsuleDigest,
    staleEvidence.accelerationV1?.shadowEvaluation?.capsuleDigest);
  assert.notDeepEqual(evidenceNormalOutputs[0]?.EVIDENCE_APPLICABILITY, evidenceNormalOutputs[1]?.EVIDENCE_APPLICABILITY);
  assert.equal(staleEvidence.accelerationV1?.shadowEvaluation?.capsuleDigest,
    compileMinimumSufficientExecutionCapsuleV1(evidenceProjections[1]!).capsule?.capsuleDigest);
  assert.deepEqual(evidenceProjections[0]?.evidence.reusable, ["evidence-managed-acc-v1"]);
  assert.deepEqual(evidenceProjections[1]?.evidence.stale, ["evidence-managed-acc-v1"]);
  assert.deepEqual(staleEvidence.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
  assert.equal(typeof changedAuthorityOutcome, "string");
});

test("managed ACC-1 provider rejects an incomplete ten-source version set", async () => {
  const { input } = ownerInput();
  const companion = createManagedCompanionRuntime({
    ...input,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: normalPath => {
        const projectionInput = managedAccelerationProjectionInput(normalPath);
        const incomplete = {
          ...projectionInput,
          sourceVersions: projectionInput.sourceVersions.slice(1),
        };
        return {
          currentCapsuleInput: incomplete,
          normalSourceVersions: incomplete.sourceVersions,
          normalSemanticOutputs: managedNormalAccelerationSemantics(incomplete),
        };
      },
    }, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const result = await companion.continueUntilStop!();

  assert.equal(result.lanes[0]?.status, "PASS");
  assert.equal(result.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.equal(result.accelerationV1?.shadowEvaluation?.capsuleDigest, null);
  assert.equal(result.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
});

test("managed runtime isolates optional ACC accessors and ignores nested caller capsules", async () => {
  const { input } = ownerInput();
  let nestedProviderCalls = 0;
  const nestedOnly = managedAccelerationContinuation(undefined, async lane => ({ laneId: lane.laneId, status: "PASS" }));
  Object.defineProperty(nestedOnly.input, "accelerationV1", {
    configurable: true,
    value: {
      shadow: {
        mode: "SHADOW",
        readCurrentProjection: () => {
          nestedProviderCalls += 1;
          throw new Error("caller projection must not be used");
        },
      },
    },
  });
  const nestedResult = await createManagedCompanionRuntime({ ...input, continuation: nestedOnly }).continueUntilStop!();
  assert.equal(nestedProviderCalls, 0);
  assert.equal(nestedResult.accelerationV1?.shadowEvaluation, undefined);

  const { input: providerInput } = ownerInput();
  const ownerProvider = managedAccelerationContinuation({
    mode: "SHADOW",
    readCurrentProjection: normalPath => {
      const projectionInput = managedAccelerationProjectionInput(normalPath);
      return {
        currentCapsuleInput: projectionInput,
        normalSourceVersions: projectionInput.sourceVersions,
        normalSemanticOutputs: managedNormalAccelerationSemantics(projectionInput),
      };
    },
  }, async lane => ({ laneId: lane.laneId, status: "PASS" }));
  Object.defineProperty(ownerProvider.input, "accelerationV1", {
    configurable: true,
    get: () => { throw new Error("optional trace configuration unavailable"); },
  });
  const ownerResult = await createManagedCompanionRuntime({ ...providerInput, continuation: ownerProvider }).continueUntilStop!();
  assert.equal(ownerResult.accelerationV1?.shadowEvaluation?.comparison?.state, "EQUIVALENT");
  assert.equal(ownerResult.lanes[0]?.status, "PASS");
});

test("managed ACC-1 provider failure leaves Normal result unchanged", async () => {
  const { input } = ownerInput();
  const baselineRuns: string[] = [];
  const baseline = createManagedCompanionRuntime({
    ...input,
    continuation: managedAccelerationContinuation(undefined, async lane => {
      baselineRuns.push(lane.laneId);
      return { laneId: lane.laneId, status: "PASS" };
    }),
  });
  const baselineResult = await baseline.continueUntilStop!();

  const { input: errorInput } = ownerInput();
  const errorRuns: string[] = [];
  const errored = createManagedCompanionRuntime({
    ...errorInput,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: async () => { throw new Error("readback unavailable"); },
    }, async lane => {
      errorRuns.push(lane.laneId);
      return { laneId: lane.laneId, status: "PASS" };
    }),
  });
  const errorResult = await errored.continueUntilStop!();

  assert.deepEqual(errorRuns, baselineRuns);
  assert.deepEqual(errorResult.lanes, baselineResult.lanes);
  assert.equal(errorResult.after.outcome, baselineResult.after.outcome);
  assert.equal(errorResult.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(errorResult.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_COMPILER_ERROR"]);
  assert.equal(errorResult.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
});

test("managed ACC-1 provider timeout leaves Normal result unchanged", async () => {
  const { input } = ownerInput();
  const baseline = createManagedCompanionRuntime({
    ...input,
    continuation: managedAccelerationContinuation(undefined, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const baselineResult = await baseline.continueUntilStop!();

  const { input: timeoutInput } = ownerInput();
  const timedOut = createManagedCompanionRuntime({
    ...timeoutInput,
    continuation: managedAccelerationContinuation({
      mode: "SHADOW",
      readCurrentProjection: () => new Promise(() => undefined),
    }, async lane => ({ laneId: lane.laneId, status: "PASS" })),
  });
  const timeoutResult = await timedOut.continueUntilStop!();

  assert.deepEqual(timeoutResult.lanes, baselineResult.lanes);
  assert.equal(timeoutResult.after.outcome, baselineResult.after.outcome);
  assert.equal(timeoutResult.accelerationV1?.shadowEvaluation?.comparison?.state, "NOT_COMPARABLE");
  assert.deepEqual(timeoutResult.accelerationV1?.shadowEvaluation?.comparison?.reasonCodes, ["SHADOW_PROJECTION_READ_TIMEOUT"]);
  assert.equal(timeoutResult.accelerationV1?.shadowEvaluation?.executionControl, "NONE");
});

test("managed ACC-2 owner provider is composed and read only after Normal execution", async () => {
  const { input } = ownerInput();
  let finished = false;
  let reads = 0;
  const base = managedAccelerationContinuation(undefined, async lane => { finished = true; return { laneId: lane.laneId, status: "PASS" }; });
  const at = new Date().toISOString();
  const continuation: ManagedCompanionContinuationInput = {
    ...base,
    input: {
      ...base.input,
      executionResilience: {
        contractVersion: 1, goalId: base.input.request.goalId, repositoryId: base.input.request.repositoryId,
        executionRunId: "run-managed-acc2", executorId: "executor-1", authorityRevision: 5,
        status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null,
        lastMeaningfulProgressAt: at, lastEventAt: at, heartbeatTimeoutMs: 30_000,
        recoveryAttempts: 0, maxRecoveryAttempts: 2, updatedAt: at,
      },
    },
  };
  Object.defineProperty(continuation, "semanticProgressProvider", {
    get: () => {
      assert.equal(finished, true);
      reads += 1;
      return {
        mode: "SHADOW",
        strategyIdsByLane: { "managed-acc-lane": "strategy-managed-acc2" },
        readProgressObservation: (attempt: InformationGainObservationV1["attempt"]) => ({
          contractVersion: 1, attempt,
          gains: Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key, {
            value: false, sourceRefs: [`source:${key}`], observedAt: new Date().toISOString(),
          }])),
        }),
      };
    },
  });
  const companion = createManagedCompanionRuntime({ ...input, continuation });
  assert.equal(reads, 0);
  const result = await companion.continueUntilStop!();
  assert.equal(reads, 1);
  assert.equal(result.accelerationNoNewEvidenceV1?.observations[0]?.informationGain, "NONE");
  assert.equal(result.accelerationNoNewEvidenceV1?.observations[0]?.attempt.executionRunId, "run-managed-acc2");
  assert.equal(result.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
  assert.equal(result.results[0]?.status, "PASS");
});

test("managed ACC-2 owner getter failure leaves Normal continuation untouched", async () => {
  const { input } = ownerInput();
  const continuation = managedAccelerationContinuation(undefined, async lane => ({ laneId: lane.laneId, status: "PASS" }));
  Object.defineProperty(continuation, "semanticProgressProvider", { get: () => { throw new Error("optional provider unavailable"); } });
  const result = await createManagedCompanionRuntime({ ...input, continuation }).continueUntilStop!();
  assert.equal(result.results[0]?.status, "PASS");
  assert.deepEqual(result.accelerationNoNewEvidenceV1?.reasonCodes, ["PROGRESS_PROVIDER_ERROR"]);
  assert.equal(result.accelerationNoNewEvidenceV1?.executionControl, "NONE");
});

test("managed ACC-3 owner provider emits only a Shadow plan after every Normal verifier runs", async () => {
  const { input } = ownerInput();
  const runs: string[] = [];
  const base = managedAccelerationContinuation(undefined, async lane => { runs.push(lane.laneId); return { laneId: lane.laneId, status: "PASS" }; });
  const at = new Date().toISOString();
  const continuation: ManagedCompanionContinuationInput = {
    ...base,
    checkpointStore: { write: async () => undefined } as unknown as FileContinuationCheckpointStore,
    input: {
      ...base.input,
      lanes: ["a", "b"].map(obligationId => ({ laneId: `verifier:${obligationId}`, mode: "VERIFIER", status: "READY", scope: base.input.request.scope, dependencies: [] })),
      authority: createAuthoritySatisfactionRecord({ ...base.input.authority!, allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER"] }),
      request: { ...base.input.request, capabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER"] },
      executionResilience: {
        contractVersion: 1, goalId: base.input.request.goalId, repositoryId: base.input.request.repositoryId, executionRunId: "run-managed-acc3", executorId: "executor-1", authorityRevision: 5,
        status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null, lastMeaningfulProgressAt: at, lastEventAt: at, heartbeatTimeoutMs: 30_000,
        recoveryAttempts: 0, maxRecoveryAttempts: 2, updatedAt: at,
      },
    },
  };
  let reads = 0;
  Object.defineProperty(continuation, "impactScopedVerificationProvider", { get: () => {
    assert.deepEqual(runs, ["verifier:a", "verifier:b"]); reads += 1;
    return { mode: "SHADOW", readCurrentImpactProjection: impactScopedVerificationFixtureV1 };
  } });
  const companion = createManagedCompanionRuntime({ ...input, continuation });
  assert.equal(reads, 0);
  const result = await companion.continueUntilStop!();
  assert.equal(reads, 1); assert.deepEqual(runs, ["verifier:a", "verifier:b"]);
  assert.deepEqual(result.accelerationDeltaVerificationV1?.proposedVerifierLaneIds, ["verifier:b"]);
  assert.equal(result.accelerationDeltaVerificationV1?.context?.executionRunId, "run-managed-acc3");
  assert.equal(result.accelerationDeltaVerificationV1?.verificationReductionActive, false);
  assert.equal(Object.hasOwn(result.checkpoint!, "accelerationDeltaVerificationV1"), false);
});

test("managed ACC-3 product wiring reads Goal/source facts after Normal and passes UI facts to the full projection producer", async () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const fixture = codexRuntimeFixture();
  const laneId = UI_SEMANTIC_PRODUCT_LANE_ID;
  const runs: string[] = [];
  const base = managedAccelerationContinuation(undefined, async lane => {
    runs.push(lane.laneId);
    return { laneId: lane.laneId, status: "PASS" };
  });
  const at = new Date().toISOString();
  base.input.authority = createAuthoritySatisfactionRecord({
    recordId: "managed-acc3-ui-authority-1",
    goalId: base.input.request.goalId,
    workspaceId: base.input.request.workspaceId,
    repositoryId: base.input.request.repositoryId,
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER"],
    authorityRevision: base.input.request.authorityRevision,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-managed-acc3-ui-v1",
    approvedAt: "2098-01-01T00:00:00.000Z",
    validUntil: "2099-01-02T00:00:00.000Z",
    executionContextId: "context-managed-acc3-ui-v1",
  });
  base.input.request = {
    ...base.input.request,
    capabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD", "INDEPENDENT_VERIFIER"],
  };
  base.input.lanes = [{
    laneId,
    mode: "VERIFIER",
    status: "READY",
    scope: ["runtimes/codex-companion"],
    dependencies: [],
    requiredCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"],
  }];
  const continuation: ManagedCompanionContinuationInput = {
    ...base,
    checkpointStore: { write: async () => undefined } as unknown as FileContinuationCheckpointStore,
    input: {
      ...base.input,
      executionResilience: {
        contractVersion: 1, goalId: base.input.request.goalId, repositoryId: base.input.request.repositoryId,
        executionRunId: "run-managed-acc3-ui", executorId: "executor-1", authorityRevision: 5,
        status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null,
        lastMeaningfulProgressAt: at, lastEventAt: at, heartbeatTimeoutMs: 30_000,
        recoveryAttempts: 0, maxRecoveryAttempts: 2, updatedAt: at,
      },
    },
    impactScopedVerificationProvider: {
      mode: "SHADOW",
      readCurrentImpactProjection: (context, uiProjection) => {
        assert.deepEqual(runs, [laneId]);
        assert.equal(uiProjection?.disposition, "IMPACT_SCOPED_VERIFICATION");
        assert.deepEqual(uiProjection?.requiredObligationIds, ["semantic:semantic.send:proof"]);
        return uiSemanticProductReadbacks(context).acc3Projection;
      },
    },
    uiSemanticImpactProductReadbackProvider: {
      readCurrentGoalContractV2: context => {
        assert.deepEqual(runs, [laneId]);
        return uiSemanticProductReadbacks(context).goalContractReadback;
      },
      readCurrentSourceChangeSet: context => {
        assert.deepEqual(runs, [laneId]);
        return uiSemanticProductReadbacks(context).sourceChangeReadback;
      },
    },
  };
  try {
    const companion = createProductionManagedCompanionRuntime({
      ...owner,
      continuation,
      canonicalRepositoryPath: "/private/tmp/planloop-ui-semantic-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/ui-semantic-codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => { throw new Error("Git must remain lazy until an admitted execution run"); },
    });
    const result = await companion.continueUntilStop!();

    assert.deepEqual(runs, [laneId]);
    assert.equal(result.results[0]?.status, "PASS");
    assert.equal(result.accelerationDeltaVerificationV1?.disposition, "PROPOSED_MINIMUM_VERIFIER_SET");
    assert.equal(result.accelerationDeltaVerificationV1?.normalVerificationDisposition, "NORMAL_VERIFICATION_UNCHANGED");
    assert.equal(result.accelerationDeltaVerificationV1?.verificationReductionActive, false);
    assert.equal(result.accelerationDeltaVerificationV1?.executionControl, "NONE");
    assert.equal(Object.hasOwn(result.checkpoint!, "accelerationDeltaVerificationV1"), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("managed ACC-3 owner getter failure leaves Normal continuation untouched", async () => {
  const { input } = ownerInput();
  const runs: string[] = [];
  const continuation = managedAccelerationContinuation(undefined, async lane => { runs.push(lane.laneId); return { laneId: lane.laneId, status: "PASS" }; });
  Object.defineProperty(continuation, "impactScopedVerificationProvider", { get: () => { throw new Error("optional ACC-3 provider unavailable"); } });
  const result = await createManagedCompanionRuntime({ ...input, continuation }).continueUntilStop!();
  assert.deepEqual(runs, ["managed-acc-lane"]); assert.equal(result.results[0]?.status, "PASS");
  assert.deepEqual(result.accelerationDeltaVerificationV1?.reasonCodes, ["PROJECTION_ERROR"]);
  assert.equal(result.accelerationDeltaVerificationV1?.executionControl, "NONE");
});

test("read-only continuation closeout evaluates READY lanes without running or checkpointing them", () => {
  const { input } = ownerInput();
  const runs: string[] = [];
  let checkpointWrites = 0;
  const continuation = {
    ...managedAccelerationContinuation(undefined, async lane => {
      runs.push(lane.laneId);
      return { laneId: lane.laneId, status: "PASS" as const };
    }),
    checkpointStore: {
      write: async () => { checkpointWrites += 1; },
    } as unknown as FileContinuationCheckpointStore,
  };
  const companion = createManagedCompanionRuntime({ ...input, continuation });

  const evaluation = companion.evaluateContinuationCloseout?.();

  assert.equal(evaluation?.outcome, "CONTINUE_READY_LANES");
  assert.deepEqual(runs, []);
  assert.equal(checkpointWrites, 0);
});
