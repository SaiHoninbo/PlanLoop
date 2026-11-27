import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  companionProcessCapabilityHello,
  createCompanionStdioSession,
  executionRunRecoveryRequestedPathsDigestV1,
  FileExecutionRunRecoveryStoreV1,
  runCompanionProcess,
  type ManagedCompanionRuntime,
  type ExecutionRunRecoveryIdentityV1,
} from "../src/index.js";
import type { LocalExecutorProcessIdentityV1 } from "../src/localProcessRecoverySafety.js";
import { executeTrustedDirectiveV2, type TrustedDirectiveExecutionV2OwnerContext } from "../src/trustedDirectiveExecutionV2.js";
import type { ContinuationRunResult } from "../src/continuationEngine.js";
import {
  executeTrustedDirectiveContinuationAttemptV1,
  executeTrustedGoalDagContinuationV1,
} from "../src/trustedDirectiveContinuationRunnerV1.js";
import {
  candidateContentIdentityV1Digest,
  canonicalGoalVersionBytes,
  canonicalJson,
  computePayloadDigest,
  createGoalContinuationSuccessorLineageV1,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseGoalContractV2Payload,
  parseCapabilityHello,
  parseControlAuthoritySnapshotV2,
  parseExecutionEvent,
  parseExecutionOwnerV2Request,
  parseExecutionOwnerV2Response,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
} from "@planloop/shared-contracts";
import type { CandidateBytesSnapshotV1 } from "../src/candidateBytesSnapshotV1.js";
import { CandidateBytesEscrowSinkV1 } from "../src/candidateBytesEscrowSinkV1.js";
import { compileGoalToContinuationDag, type GoalContinuationDagCompilerInput } from "../src/goalContinuationDagCompiler.js";

const issuedAt = "2099-01-01T00:00:00.000Z";
const expiresAt = "2099-01-01T00:10:00.000Z";
const head = "a".repeat(40);
const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const sessionId = "00000000-0000-4000-8000-000000000003";
const deviceId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const goalId = "00000000-0000-4000-8000-000000000006";
const goalVersionId = "00000000-0000-4000-8000-000000000007";
const planVersionId = "00000000-0000-4000-8000-000000000008";
const admissionRequestId = "00000000-0000-4000-8000-000000000009";
const approvedByUserId = "00000000-0000-4000-8000-000000000010";
const authority = {
  goalVersionId,
  repositoryBindingId: "goal-repo-binding-1",
  executionRunId: "run-1",
  expectedHead: head,
  authorityRevision: 7,
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 3,
};
const ownerBinding = {
  contractVersion: 1,
  messageType: "owner.binding",
  bindingId: "owner-binding-1",
  ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
  organizationId,
  workspaceId,
  sessionId,
  deviceId,
  repositoryId,
  goalId,
  goalVersionId: authority.goalVersionId,
  goalRepoBindingId: authority.repositoryBindingId,
  expectedHead: head,
  authorityRevision: authority.authorityRevision,
  writerLeaseId: authority.leaseId,
  writerEpoch: authority.epoch,
  writerFencingToken: authority.fencingToken,
  capabilityReferences: {
    workContextReader: "cloud.work-context.reader",
    writerAdmission: "cloud.writer.admission",
    runtimeChannels: "cloud.trusted-runtime.channels",
    materialAuthorization: "cloud.material-authorization",
  },
  issuedAt,
  expiresAt,
} as const;
const capabilities = {
  contractVersion: 1,
  messageType: "capability.hello",
  nodeId: "control-plane-1",
  role: "PLANLOOP_CONTROL_PLANE",
  supportedVersions: [1],
  features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
  requiredFeatures: ["event.sequence"],
  issuedAt,
  expiresAt,
} as const;
const lease = {
  contractVersion: 1,
  messageType: "writer.lease",
  leaseId: authority.leaseId,
  ownerId: "companion-1",
  repositoryBindingId: authority.repositoryBindingId,
  executionRunId: authority.executionRunId,
  scopeDigest: "b".repeat(64),
  expectedHead: head,
  allowedRelativePaths: ["runtimes/codex-companion"],
  issuedAt,
  expiresAt,
  renewBy: "2099-01-01T00:05:00.000Z",
  epoch: authority.epoch,
  fencingToken: authority.fencingToken,
} as const;
const directive = {
  contractVersion: 1,
  messageType: "directive.request",
  messageId: "message-1",
  correlationId: "correlation-1",
  idempotencyKey: "request-1",
  issuedAt,
  expiresAt,
  timeoutMs: 30_000,
  identity: {
    workspaceId,
    sessionId,
    executionRunId: authority.executionRunId,
    goalVersionId: authority.goalVersionId,
    planVersionId,
    sliceVersionId: "slice-version-1",
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
  },
  directive: "EXECUTE",
  operationClass: "TEST",
  allowedRelativePaths: ["runtimes/codex-companion"],
  expectedHead: head,
  requiredCapabilities: ["event.sequence"],
  parameters: { testName: "stdio" },
} as const;
const directiveV2 = {
  contractVersion: 2,
  messageType: "directive.request",
  messageId: "message-v2-1",
  correlationId: "correlation-v2-1",
  idempotencyKey: "request-v2-1",
  issuedAt,
  expiresAt,
  timeoutMs: 30_000,
  identity: {
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    executionRunId: authority.executionRunId,
    goalVersionId: authority.goalVersionId,
    planVersionId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
  },
  directive: "EXECUTE",
  operationClass: "SOURCE_MUTATION",
  allowedRelativePaths: ["runtimes/codex-companion"],
  expectedHead: head,
  requiredCapabilities: ["directive.execute", "lease.fencing"],
  parameters: { action: "Implement the approved source change" },
} as const;

function admissionBinding() {
  return {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: admissionRequestId,
    ownerBindingId: ownerBinding.bindingId,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    scopeApprovalId: "scope-approval-1",
    writerLease: { ...lease, ownerId: ownerBinding.deviceId },
  } as const;
}

function goalDagCompilerInputV1(options: { readonly reusableEvidenceAndPendingClaim?: boolean } = {}): { readonly envelope: { contractVersion: 1; payloadDigest: string; payloadBase64: string }; readonly goalVersionDigest: string } {
  const contractPayload = parseGoalContractV2Payload({
    objective: "Close the approved Goal with verified evidence.",
    acceptanceClaims: [
      { claimId: "claim-1", proposition: "The approved change is valid.", scope: { repository: repositoryId }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" },
      ...(options.reusableEvidenceAndPendingClaim ? [{ claimId: "claim-2", proposition: "The remaining approved change is implemented.", scope: { repository: repositoryId }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }] : []),
    ],
    proofObligations: [{ obligationId: "obligation-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
    constraints: [], nonGoals: [], stopConditions: ["Do not complete the Goal from one Writer lane."], verificationPolicy: {},
  });
  const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 2)).digest("hex");
  const compilerInput = {
    boundary: {
      contractVersion: 1,
      goal: { goalId, goalVersionId, goalVersionDigest, contractSchemaVersion: 2 },
      intent: { intentId: "intent-1", revisionId: "intent-revision-1", revisionNumber: 1, state: "INTENT_READY" },
      request: { action: directiveV2.parameters.action, source: "USER", authorityKind: "USER_DELEGATION", authorityRef: "scope-approval-1", admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
      executionClass: "WRITER",
      reviewDepth: "STANDARD",
      deliverable: directiveV2.parameters.action,
      sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
      scope: [...directiveV2.allowedRelativePaths],
      mutationAllowed: true,
      materialActionAllowed: false,
      stopConditions: [...contractPayload.stopConditions],
      executionAuthorized: false,
    },
    goalVersion: { goalId, goalVersionId, contractDigest: goalVersionDigest, contractSchemaVersion: 2 },
    repositoryIdentity: { repositoryId, repositoryBindingId: authority.repositoryBindingId, expectedHead: head },
    contractPayload,
    coverageIdentity: { goalVersionId, goalVersionDigest, semanticRevision: 0 },
    sourceReadbackV1: {
      contractVersion: 1,
      source: "CLOUD_GOAL_CLAIM_GRAPH",
      observedAt: "2099-01-01T00:00:30.000Z",
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      deviceId: ownerBinding.deviceId,
      repositoryId: ownerBinding.repositoryId,
      goalId: ownerBinding.goalId,
      goalVersionId,
      goalVersionDigest,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      executionJobId: "job-1",
      executionRunId: authority.executionRunId,
      writerLeaseId: lease.leaseId,
      authorityRevision: ownerBinding.authorityRevision,
    },
    coverage: options.reusableEvidenceAndPendingClaim ? {
      coverageNumerator: 1,
      coverageDenominator: 2,
      coverageRatio: 0.5,
      coverageState: "PARTIAL",
      unresolvedRequiredClaimIds: ["persisted-claim-2"],
      conflictedRequiredClaimIds: [],
      requiredObligationCount: 1,
      satisfiedObligationCount: 1,
      obligationCoverageRatio: 1,
      unresolvedObligationIds: [],
      conflictedCriticalClaimIds: [],
      closureCoverageState: "PARTIAL",
    } : {
      coverageNumerator: 0,
      coverageDenominator: 1,
      coverageRatio: 0,
      coverageState: "PARTIAL",
      unresolvedRequiredClaimIds: ["persisted-claim-1"],
      conflictedRequiredClaimIds: [],
      requiredObligationCount: 1,
      satisfiedObligationCount: 0,
      obligationCoverageRatio: 0,
      unresolvedObligationIds: ["obligation-1"],
      conflictedCriticalClaimIds: [],
      closureCoverageState: "PARTIAL",
    },
    claimBindings: [
      { contractClaimId: "claim-1", persistedClaimId: "persisted-claim-1" },
      ...(options.reusableEvidenceAndPendingClaim ? [{ contractClaimId: "claim-2", persistedClaimId: "persisted-claim-2" }] : []),
    ],
    obligationEvidence: options.reusableEvidenceAndPendingClaim ? [{
      obligationId: "obligation-1",
      contractClaimId: "claim-1",
      persistedClaimId: "persisted-claim-1",
      evidenceItemId: "evidence-1",
      evidenceDigest: "b".repeat(64),
      verificationId: "verification-1",
      verificationClaimId: "persisted-claim-1",
      verificationEvidenceItemIds: ["evidence-1"],
      verificationObligationIds: ["obligation-1"],
      verificationDigest: "c".repeat(64),
      latestForClaim: true,
      applicability: { applicability: "REUSABLE", reasons: ["DECLARED_DEPENDENCIES_MATCH"], contentDigest: "d".repeat(64) },
    }] : [],
    repairableClaimIds: [],
    authority: {
      valid: true,
      authorityRevision: ownerBinding.authorityRevision,
      sourceWriterId: lease.leaseId,
      allowedScope: [...lease.allowedRelativePaths],
      allowedCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
      materialOperation: null,
    },
  };
  const payload = canonicalJson(compilerInput);
  const payloadBytes = Buffer.from(payload, "utf8");
  return {
    goalVersionDigest,
    envelope: { contractVersion: 1, payloadDigest: createHash("sha256").update(payloadBytes).digest("hex"), payloadBase64: payloadBytes.toString("base64") },
  };
}

function trustedDirectiveV2OwnerContext(
  options: { allowSourceMutation?: boolean; allowContinuationCapabilities?: boolean; includeGoalDagInput?: boolean; reusableEvidenceAndPendingClaim?: boolean } = {},
): TrustedDirectiveExecutionV2OwnerContext {
  const activeGoalRef = "active-goal-ref-1";
  const trustedRequest = {
    goal: ownerBinding.goalId,
    action: directiveV2.parameters.action,
    scope: [...directiveV2.allowedRelativePaths],
    source: "USER",
    authority: {
      kind: "USER_DELEGATION",
      authorityRef: "scope-approval-1",
      verified: true,
    },
    directiveText: "NEXT_EXECUTION_DIRECTIVE: GO",
    materialGate: "NONE",
  } as const;
  const admission = admissionBinding();
  const capabilityIds = options.allowContinuationCapabilities
    ? ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "TEST_BUILD"]
    : options.allowSourceMutation === false ? [] : ["LOCAL_SOURCE_WRITE"];
  const capabilitySnapshot = parseControlAuthoritySnapshotV2({
    snapshotVersion: 2,
    sessionId: ownerBinding.sessionId,
    workspaceId: ownerBinding.workspaceId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "c".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef,
    authorityRevision: ownerBinding.authorityRevision,
    defaultEffect: "DENY",
    issuedAt: "2099-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:09:00.000Z",
    capabilities: capabilityIds.map(capabilityId => ({
      capabilityId,
      effect: "ALLOW",
      binding: {
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        deviceId: ownerBinding.deviceId,
        repositoryId: ownerBinding.repositoryId,
        goalRef: activeGoalRef,
      },
      authorityRevision: ownerBinding.authorityRevision,
      issuedAt: "2099-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:08:00.000Z",
    })),
  });
  const dagInput = options.includeGoalDagInput ? goalDagCompilerInputV1({ reusableEvidenceAndPendingClaim: options.reusableEvidenceAndPendingClaim }) : null;
  return {
    intent: {
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      planVersionId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      executionRunId: authority.executionRunId,
      writerLeaseId: lease.leaseId,
      scopeApprovalId: admission.scopeApprovalId,
      scopeDigest: lease.scopeDigest,
      expectedHead: lease.expectedHead,
      approvedRelativePaths: [...lease.allowedRelativePaths],
      requestedPaths: [...directiveV2.allowedRelativePaths],
      action: directiveV2.parameters.action,
      operationClass: "SOURCE_MUTATION",
      executionRequest: trustedRequest,
      continuationAuthority: {
        contractVersion: 1,
        approvedByUserId,
        approvedAt: issuedAt,
        goalVersionId,
        goalVersionDigest: dagInput?.goalVersionDigest ?? "d".repeat(64),
        acceptanceCriteria: [{ criterionId: "claim-1", required: true }],
        ...(dagInput ? { goalDagCompilerInput: dagInput.envelope } : {}),
      },
    },
    ownerBinding,
    admissionBinding: admission,
    capabilitySnapshot,
    runBinding: {
      goalVersionId: ownerBinding.goalVersionId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      expectedBranch: "planloop/approved-execution",
      branchRef: "planloop/approved-execution",
      execution: {
        goalVersionId: ownerBinding.goalVersionId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        executionRunId: authority.executionRunId,
        expectedHead: lease.expectedHead,
        leaseId: lease.leaseId,
        epoch: lease.epoch,
        fencingToken: lease.fencingToken,
      },
    },
  };
}

function trustedSuccessorOwnerContext(options: { readonly planVariant?: "exact" | "verifier" | "capability-expansion" } = {}): TrustedDirectiveExecutionV2OwnerContext {
  const base = trustedDirectiveV2OwnerContext({ allowContinuationCapabilities: true, includeGoalDagInput: true });
  const continuation = base.intent.continuationAuthority!;
  const envelope = continuation.goalDagCompilerInput!;
  const compilerInput = JSON.parse(Buffer.from(envelope.payloadBase64, "base64").toString("utf8")) as Record<string, any>;
  const successorAuthorization = {
    contractVersion: 1,
    mode: "SAME_GOAL_BOUNDED",
    expiresAt: "2099-01-01T00:09:00.000Z",
    maxSuccessorJobs: 4,
    allowedCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
  } as const;
  const contractPayload = {
    ...compilerInput.contractPayload,
    verificationPolicy: {
      ...compilerInput.contractPayload.verificationPolicy,
      intentId: "intent-1",
      intentRevisionId: "intent-revision-1",
      successorExecutionV1: successorAuthorization,
    },
  };
  const parsedContract = parseGoalContractV2Payload(contractPayload);
  const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(parsedContract, 2)).digest("hex");
  compilerInput.contractPayload = contractPayload;
  compilerInput.goalVersion.contractDigest = goalVersionDigest;
  compilerInput.boundary.goal.goalVersionDigest = goalVersionDigest;
  compilerInput.coverageIdentity.goalVersionDigest = goalVersionDigest;
  compilerInput.sourceReadbackV1.goalVersionDigest = goalVersionDigest;

  const compiled = compileGoalToContinuationDag(compilerInput as GoalContinuationDagCompilerInput);
  if (compiled.state !== "COMPILED") throw new Error(`test successor fixture did not compile: ${compiled.blockers.join(",")}`);
  const dispatchPlan = compiled.lanes
    .filter(lane => lane.mode === "READONLY" || (lane.mode === "WRITER" && lane.laneId === "writer:goal"))
    .map(lane => ({
      laneId: lane.laneId,
      mode: lane.mode,
      strategyId: lane.semanticStrategyIdV1 ?? null,
      dependencies: [...lane.dependencies],
      scope: [...lane.scope],
      requiredCapabilities: [...(lane.requiredCapabilities ?? [])],
      materialGate: false as const,
    }));
  if (options.planVariant === "verifier") dispatchPlan.push({
    laneId: "verifier:obligation-1",
    mode: "VERIFIER",
    strategyId: "approved-verifier-v1",
    dependencies: ["writer:goal"],
    scope: [...directiveV2.allowedRelativePaths],
    requiredCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY"],
    materialGate: false,
  });
  if (options.planVariant === "capability-expansion") {
    const writer = dispatchPlan.find(lane => lane.laneId === "writer:goal");
    if (!writer) throw new Error("test successor fixture omitted Writer lane");
    writer.requiredCapabilities = [...writer.requiredCapabilities, "AUTO_REPAIR"];
  }

  const lineage = createGoalContinuationSuccessorLineageV1({
    rootIntentId: "intent-1",
    rootIntentRevisionId: "intent-revision-1",
    rootIntentPayloadDigest: "e".repeat(64),
    predecessorJobId: "predecessor-job-1",
    predecessorRunId: "predecessor-run-1",
    predecessorTerminalProofDigest: "f".repeat(64),
    goalId,
    goalVersionId,
    goalVersionDigest,
    repositoryId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    executionScopeApprovalId: base.intent.scopeApprovalId,
    scopeDigest: base.intent.scopeDigest,
    authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(
      readGoalContinuationSuccessorAuthorizationFromGoalContractV1(parsedContract, 2),
    ),
    sourceGraphDigest: "a".repeat(64),
    dispatchPlan,
  });
  compilerInput.boundary.intent = {
    intentId: lineage.successorIntentId,
    revisionId: "successor-revision-1",
    revisionNumber: 1,
    state: "INTENT_READY",
  };
  compilerInput.successorV1 = lineage;
  const compilerBytes = Buffer.from(canonicalJson(compilerInput), "utf8");
  const goalDagCompilerInput = {
    contractVersion: 1 as const,
    payloadDigest: createHash("sha256").update(compilerBytes).digest("hex"),
    payloadBase64: compilerBytes.toString("base64"),
  };
  const lineageBytes = Buffer.from(canonicalJson(lineage), "utf8");
  const successorLineageV1 = {
    contractVersion: 1 as const,
    payloadDigest: createHash("sha256").update(lineageBytes).digest("hex"),
    payloadBase64: lineageBytes.toString("base64"),
  };
  return {
    ...base,
    admissionBinding: { ...base.admissionBinding, engineeringExecutionJobId: "job-1" },
    runBinding: { ...base.runBinding, engineeringExecutionJobId: "job-1" },
    intent: {
      ...base.intent,
      continuationAuthority: {
        ...continuation,
        goalVersionDigest,
        goalDagCompilerInput,
        successorLineageV1,
      },
    },
  };
}

function runtime(overrides: Partial<ManagedCompanionRuntime> = {}): ManagedCompanionRuntime {
  return {
    ingress: {} as ManagedCompanionRuntime["ingress"],
    execute: async () => { throw new Error("must not execute during transport construction"); },
    recoverPending: async () => null,
    ...overrides,
  };
}

function v2LocalCapabilities() {
  return {
    ...capabilities,
    nodeId: "companion-v2-1",
    role: "EXECUTION_COMPANION" as const,
    supportedVersions: [1, 2],
  };
}

function v2PeerCapabilities() {
  return { ...capabilities, supportedVersions: [1, 2] };
}

function candidateSnapshot(): CandidateBytesSnapshotV1 {
  const binaryPatch = Uint8Array.of(0x50, 0x41, 0x54, 0x43, 0x48);
  const files = [{ path: "runtimes/codex-companion/candidate.ts", bytes: Buffer.from("candidate\n") }];
  return {
    schemaVersion: 1,
    jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    executionRunId: authority.executionRunId,
    writerLeaseId: authority.leaseId,
    writerEpoch: authority.epoch,
    writerFencingToken: authority.fencingToken,
    baselineCommit: head,
    changedPaths: files.map(file => file.path),
    binaryPatch,
    files,
    candidateContentDigest: candidateContentIdentityV1Digest({ baselineCommit: head, binaryPatch, files }),
  };
}

function successfulDirectiveRuntime(observed: {
  binding?: unknown;
  request?: unknown;
  releaseCount: number;
  releaseProof?: unknown;
  writerScopeVerifiedCount?: number;
  turnInput?: Array<Record<string, unknown>>;
}, options: { candidateSnapshot?: CandidateBytesSnapshotV1 } = {}): ManagedCompanionRuntime {
  const proof = { threadId: "thread-1", turnId: "turn-1", status: "completed" as const };
  const host = {
    currentState: "IDLE",
    start: async () => undefined,
    startTurn: async (input: Array<Record<string, unknown>>) => {
      observed.turnInput = input;
      return proof.turnId;
    },
    waitForTerminal: async () => proof,
    recordTerminalAfterTurn: async (terminalProof: unknown) => { observed.releaseCount += 1; observed.releaseProof = terminalProof; },
  };
  const ingress = {
    run: async (
      binding: unknown,
      request: unknown,
      callback: (context: { host: typeof host }) => Promise<{ host: typeof host; proof: typeof proof }>,
      onWriterLeaseScopeVerified?: (evidence: { canonicalHead: string; changedPaths: readonly string[] }) => void | Promise<void>,
      onCandidateBytesSnapshot?: (snapshot: CandidateBytesSnapshotV1) => unknown | Promise<unknown>,
    ) => {
      observed.binding = binding;
      observed.request = request;
      const result = await callback({ host });
      if (options.candidateSnapshot) {
        if (!onCandidateBytesSnapshot) throw new Error("CANDIDATE_SNAPSHOT_CONSUMER_MISSING");
        await onCandidateBytesSnapshot(options.candidateSnapshot);
      }
      await onWriterLeaseScopeVerified?.({ canonicalHead: head, changedPaths: [] });
      observed.writerScopeVerifiedCount = (observed.writerScopeVerifiedCount ?? 0) + 1;
      return result;
    },
  } as unknown as ManagedCompanionRuntime["ingress"];
  return runtime({ ingress });
}

function session(output: PassThrough, overrides: Partial<Parameters<typeof createCompanionStdioSession>[0]> = {}) {
  const errors: Error[] = [];
  const value = createCompanionStdioSession({
    runtime: runtime(),
    authority,
    output,
    localCapabilities: {
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1],
      features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
      requiredFeatures: [],
      issuedAt,
      expiresAt,
    },
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
    ...overrides,
  });
  return { value, errors };
}

test("strict stdio transport validates capability, lease, and identity before a directive", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const { value, errors } = session(output);
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(directive));
  assert.equal(errors.length, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.status, "FAILED");
  assert.equal(event.safeError.code, "UNAUTHORIZED_SCOPE");
  assert.equal(value.writerLease()?.leaseId, "lease-1");
});

test("invalid, unknown, and mismatched envelopes fail closed without execution", async () => {
  const output = new PassThrough();
  const { value, errors } = session(output);
  await value.handleLine(JSON.stringify({ ...capabilities, unknown: true }));
  await value.handleLine(JSON.stringify({ ...capabilities, nodeId: "adapter-1", role: "CODEX_APP_SERVER_ADAPTER" }));
  await value.handleLine(JSON.stringify({ ...lease, authorityRevision: 999 }));
  await value.handleLine(JSON.stringify({ ...directive, identity: { ...directive.identity, goalVersionId: "other-goal-version" } }));
  assert.equal(errors.length, 4);
  assert.equal(value.writerLease(), null);
});

test("owner executor receives the already-constructed runtime only after all bridge checks", async () => {
  const output = new PassThrough();
  let calls = 0;
  const { value, errors } = session(output, {
    executeDirective: async context => {
      calls += 1;
      assert.equal(context.runtime.ingress !== undefined, true);
      assert.equal(context.request.identity.goalVersionId, authority.goalVersionId);
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "bounded operation complete" };
    },
  });
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(directive));
  assert.equal(calls, 1);
  assert.equal(errors.length, 0);
});

test("CONTINUE_CLOSEOUT invokes the owner-bound runUntilStop path without an intermediate PM return", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let calls = 0;
  const result = {
    turns: 2,
    after: { outcome: "HUMAN_MATERIAL_GATE" },
  } as unknown as ContinuationRunResult;
  const { value, errors } = session(output, {
    runtime: runtime({ continueUntilStop: async () => { calls += 1; return result; } }),
  });
  const closeout = { ...directive, directive: "CONTINUE_CLOSEOUT" as const };
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(closeout));
  assert.equal(errors.length, 0);
  assert.equal(calls, 1);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "FAILED");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "MATERIAL_GATE_REQUIRED");
  assert.match(event.summary, /2 turns/);
});

test("CONTINUE_CLOSEOUT pauses with a bounded dependency result when only source-mutation ingress is configured", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let sourceMutationCalls = 0;
  const sourceMutationRuntime = {
    ingress: { run: async () => { sourceMutationCalls += 1; return undefined; } },
  } as unknown as NonNullable<Parameters<typeof createCompanionStdioSession>[0]["sourceMutationRuntime"]>;
  const { value, errors } = session(output, {
    runtime: undefined,
    sourceMutationRuntime,
  });
  const closeout = { ...directive, directive: "CONTINUE_CLOSEOUT" as const };
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(errors.length, 0);
  assert.equal(sourceMutationCalls, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(event.safeError.retryable, false);
  assert.match(event.safeError.message, /managed continuation runner is not wired/u);
});

test("V2 CONTINUE_CLOSEOUT requires the Cloud Goal DAG input and never falls back to direct source mutation", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let sourceRuntimeConstructions = 0;
  let sourceMutationCalls = 0;
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    createSourceMutationRuntime: async () => {
      sourceRuntimeConstructions += 1;
      return {
        ingress: {
          run: async () => { sourceMutationCalls += 1; throw new Error("must not fall back"); },
        },
      } as unknown as NonNullable<Parameters<typeof createCompanionStdioSession>[0]["sourceMutationRuntime"]>;
    },
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(errors.length, 0);
  assert.equal(sourceRuntimeConstructions, 0);
  assert.equal(sourceMutationCalls, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /complete Cloud Goal DAG readback/u);
});

test("V2 CONTINUE_CLOSEOUT rejects a Goal DAG readback whose authenticated Session binding drifts", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let sourceMutationCalls = 0;
  const original = trustedDirectiveV2OwnerContext({ allowContinuationCapabilities: true, includeGoalDagInput: true });
  const continuation = original.intent.continuationAuthority!;
  const originalEnvelope = continuation.goalDagCompilerInput!;
  const payload = JSON.parse(Buffer.from(originalEnvelope.payloadBase64, "base64").toString("utf8"));
  payload.sourceReadbackV1.sessionId = "other-session";
  const payloadBytes = Buffer.from(canonicalJson(payload), "utf8");
  const ownerContext = {
    ...original,
    intent: {
      ...original.intent,
      continuationAuthority: {
        ...continuation,
        goalDagCompilerInput: {
          contractVersion: 1 as const,
          payloadDigest: createHash("sha256").update(payloadBytes).digest("hex"),
          payloadBase64: payloadBytes.toString("base64"),
        },
      },
    },
  } as TrustedDirectiveExecutionV2OwnerContext;
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: {
      ingress: {
        run: async () => { sourceMutationCalls += 1; throw new Error("must not execute after readback drift"); },
      },
    } as unknown as NonNullable<Parameters<typeof createCompanionStdioSession>[0]["sourceMutationRuntime"]>,
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(sourceMutationCalls, 0);
  assert.equal(errors.some(error => error.message === "TRUSTED_CONTINUATION_DAG_READBACK_NOT_PROVEN"), true);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
});

test("V2 CONTINUE_CLOSEOUT runs Writer after READONLY and keeps post-write Verifier pending", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
    }),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(errors.length, 0);
  assert.equal(observed.releaseCount, 1, "the Writer starts after READONLY even while a post-write Verifier has no runner");
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /Goal acceptance is still pending/u);
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
});

test("V2 CONTINUE_CLOSEOUT runs authenticated Cloud READONLY lanes before the existing Writer and keeps Goal acceptance pending", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      reusableEvidenceAndPendingClaim: true,
    }),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(errors.length, 0);
  assert.equal(observed.releaseCount, 1, "the Writer may run only after both Cloud-backed READONLY lanes pass");
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /Goal acceptance is still pending/u);
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
});

test("V2 successor CONTINUE_CLOSEOUT executes only the exact Cloud-authorized READONLY-to-Writer plan", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => trustedSuccessorOwnerContext(),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(errors.length, 0, errors.map(error => error.message).join(" | "));
  assert.equal(observed.releaseCount, 1, "the authenticated successor Writer runs after its exact READONLY prerequisite");
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED", "the missing post-write Verifier remains pending");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
});

test("V2 successor CONTINUE_CLOSEOUT rejects added Verifier work and capability expansion before Runner startup", async () => {
  for (const planVariant of ["verifier", "capability-expansion"] as const) {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const sourceRuntime = successfulDirectiveRuntime(observed);
    const ownerContext = trustedSuccessorOwnerContext({ planVariant });
    await assert.rejects(
      executeTrustedGoalDagContinuationV1({
        request: { ...directiveV2, directive: "CONTINUE_CLOSEOUT" },
        ownerContext,
        runtime: sourceRuntime,
        now: Date.parse("2099-01-01T00:01:00.000Z"),
      }),
      /TRUSTED_SUCCESSOR_DISPATCH_IDENTITY_OR_CAPABILITY_MISMATCH/u,
    );
    const { value, errors } = session(output, {
      runtime: undefined,
      authority,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      localCapabilities: v2LocalCapabilities(),
      sourceMutationRuntime: { ingress: sourceRuntime.ingress },
      trustedDirectiveV2OwnerContext: async () => ownerContext,
    });

    await value.handleLine(JSON.stringify(v2PeerCapabilities()));
    await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

    assert.equal(observed.binding, undefined, `${planVariant} must be rejected before source-mutation ingress`);
    assert.equal(observed.releaseCount, 0, `${planVariant} must not reach the Writer runtime`);
    assert.equal(errors.length, 1, `${planVariant} should produce a single fail-closed diagnostic`);
    const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(event.eventType, "FAILED");
    assert.equal(event.status, "FAILED");
    assert.equal(event.safeError.code, "UNAUTHORIZED_SCOPE");
    assert.match(event.summary, /successor plan does not match/u);
  }
});

test("Desktop-owned process pauses closeout when its owner provides no continuation runtime", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const errors: Error[] = [];
  let sourceMutationRuntimeConstructions = 0;
  const processRun = runCompanionProcess({
    createSourceMutationRuntime: async () => {
      sourceMutationRuntimeConstructions += 1;
      throw new Error("source-mutation runtime must not satisfy continuation");
    },
    ownerBinding,
    authority,
    input,
    output,
    localCapabilities: companionProcessCapabilityHello(Date.parse("2099-01-01T00:01:00.000Z")),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  input.write(`${JSON.stringify(capabilities)}\n`);
  input.write(`${JSON.stringify(lease)}\n`);
  input.write(`${JSON.stringify({ ...directive, directive: "CONTINUE_CLOSEOUT" })}\n`);
  input.end();
  await processRun;

  assert.deepEqual(errors.map(error => error.message), []);
  assert.equal(sourceMutationRuntimeConstructions, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(event.safeError.retryable, false);
});

test("Desktop-owned process entrypoint defers runtime construction and does not execute on startup", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  let executions = 0;
  const promise = runCompanionProcess({
    createRuntime: owner => {
      constructions += 1;
      assert.deepEqual(Object.keys(owner.materialAuthorization).sort(), ["consume", "read", "readContext", "request"]);
      assert.equal("kind" in owner.materialAuthorization, false);
      return runtime();
    },
    ownerBinding,
    authority,
    ownerCapabilitySocketPath: "/tmp/planloop-owner-capability-not-started.sock",
    input,
    output,
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    executeDirective: async () => {
      executions += 1;
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "must not execute at startup" };
    },
  });
  input.end();
  await promise;
  assert.equal(constructions, 0);
  assert.equal(executions, 0);
  assert.equal(chunks.length, 0);
});

test("Companion exposes terminal-pending recovery as available after the saved process group stops", async () => {
  const codexHomePath = mkdtempSync(join(tmpdir(), "planloop-terminal-pending-hint-"));
  const priorCodexHome = process.env.CODEX_HOME;
  const executionAdmissionBinding = {
    ...admissionBinding(),
    engineeringExecutionJobId: "55555555-5555-4555-8555-555555555555",
  } as const;
  const recoveryDirectory = join(codexHomePath, "planloop-execution-recovery-v1");
  const repositoryPath = join(codexHomePath, "repo");
  const worktreePath = join(codexHomePath, "worktree");
  const pathDigest = createHash("sha256").update(worktreePath, "utf8").digest("hex");
  const localPayload = {
    schemaVersion: 1 as const,
    pid: 99_999_991,
    processGroupId: 99_999_991,
    leaderStartTime: "Sat Nov 14 00:00:00 2026",
    hostBootId: "terminal-pending-test-boot",
    workspacePathDigest: pathDigest,
    observedAt: issuedAt,
  };
  const localProcess: LocalExecutorProcessIdentityV1 = {
    ...localPayload,
    identityDigest: createHash("sha256").update(JSON.stringify([
      localPayload.schemaVersion, localPayload.pid, localPayload.processGroupId,
      localPayload.leaderStartTime, localPayload.hostBootId, localPayload.workspacePathDigest,
      localPayload.observedAt,
    ])).digest("hex"),
  };
  const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    jobId: executionAdmissionBinding.engineeringExecutionJobId,
    executionRunId: lease.executionRunId,
    repositoryId: ownerBinding.repositoryId,
    repositoryBindingId: executionAdmissionBinding.repositoryBindingId,
    deviceId: ownerBinding.deviceId,
    sessionId: ownerBinding.sessionId,
    authorityRevision: ownerBinding.authorityRevision,
    leaseId: lease.leaseId,
    leaseEpoch: lease.epoch,
    fencingToken: lease.fencingToken,
    expectedHead: lease.expectedHead,
    scopeDigest: lease.scopeDigest,
    allowedPathsDigest: computePayloadDigest([...lease.allowedRelativePaths].sort()),
    requestedPaths: ["runtimes/codex-companion"],
    requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["runtimes/codex-companion"]),
  };
  try {
    process.env.CODEX_HOME = codexHomePath;
    const store = new FileExecutionRunRecoveryStoreV1(recoveryDirectory);
    await store.write({
      revision: 1,
      phase: "TURN_FINISHED_AWAITING_CLOUD",
      recoveryOriginPhase: null,
      identity: recoveryIdentity,
      workspace: {
        canonicalRepositoryPath: repositoryPath,
        workspacePath: worktreePath,
        branchRef: "planloop/goal-v1",
        baselineHead: lease.expectedHead,
        currentHead: lease.expectedHead,
        workspacePathDigest: pathDigest,
        filesystemDeviceId: "1",
        filesystemInode: "2",
        baselineStatusDigest: "a".repeat(64),
        currentStatusDigest: "a".repeat(64),
      },
      threadId: "thread-terminal-pending",
      turnId: "turn-terminal-pending",
      process: null,
      localProcess,
      updatedAt: new Date().toISOString(),
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const run = runCompanionProcess({
      ownerBinding,
      executionAdmissionBinding,
      input,
      output,
      localCapabilities: v2LocalCapabilities(),
      now: () => Date.parse(issuedAt),
    });
    input.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
    input.end();
    await run;

    const messages = Buffer.concat(chunks).toString("utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    const recoveryHint = messages.find(message => message.messageType === "execution.recovery.available" || message.messageType === "execution.recovery.blocked");
    assert.ok(recoveryHint);
    assert.equal(recoveryHint.messageType, "execution.recovery.available");
    assert.equal(recoveryHint.phase, "TURN_FINISHED_AWAITING_CLOUD");
    assert.equal(recoveryHint.executionRunId, lease.executionRunId);
  } finally {
    if (priorCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = priorCodexHome;
    rmSync(codexHomePath, { recursive: true, force: true });
  }
});

test("trusted V2 gives Codex the exact requested file inside the verified Writer lease", async () => {
  const ownerContext = trustedDirectiveV2OwnerContext();
  const requestedFile = "runtimes/codex-companion/tests/regression.test.ts";
  const action = "Implement and run the regression test in the selected file.";
  const request = {
    ...directiveV2,
    allowedRelativePaths: [requestedFile],
    parameters: { action },
  };
  const observed: { releaseCount: number; turnInput?: Array<Record<string, unknown>> } = { releaseCount: 0 };

  await executeTrustedDirectiveV2({
    ...ownerContext,
    intent: {
      ...ownerContext.intent,
      requestedPaths: [requestedFile],
      action,
      executionRequest: { ...ownerContext.intent.executionRequest, scope: [requestedFile], action },
    },
    request,
    runtime: successfulDirectiveRuntime(observed),
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.deepEqual(observed.turnInput, [{
    type: "text",
    text: `${action}\n\nThe write scope for this turn is ["${requestedFile}"] (repository-relative paths).`,
  }]);
  assert.equal(observed.releaseCount, 1);
});

test("trusted V2 closeout replays the exact saved terminal proof instead of synthesizing a second result", async () => {
  const ownerContext = trustedDirectiveV2OwnerContext();
  const recoveredTerminalProof = {
    threadId: "thread-persisted-terminal",
    turnId: "turn-persisted-terminal",
    status: "completed" as const,
    testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
    buildSummary: null,
    terminalEvidence: {
      canonicalHead: head,
      changedPaths: ["runtimes/codex-companion/src/recovered.ts"],
      workspaceObservation: {
        branchRef: "planloop/goal-v1",
        worktreeStatusDigest: "a".repeat(64),
        worktreeState: "DIRTY" as const,
        indexState: "EMPTY" as const,
        currentHead: head,
        workspaceIdentity: { pathDigest: "b".repeat(64), device: "1", inode: "2" },
      },
    },
  };
  const terminalEvidence = {
    canonicalHead: head,
    changedPaths: [...recoveredTerminalProof.terminalEvidence.changedPaths],
    workspaceObservation: { ...recoveredTerminalProof.terminalEvidence.workspaceObservation },
  };
  const recorded: unknown[] = [];
  const order: string[] = [];
  const host = {
    currentState: "TERMINAL",
    currentRecoveredTerminalProof: recoveredTerminalProof,
    async start() {},
    async startTurn() { throw new Error("recovered terminal state must not start a duplicate Turn"); },
    async waitForTerminal() { throw new Error("recovered proof must be reused"); },
    async recordTerminalAfterTurn(proof: unknown) { order.push("cloud-terminal"); recorded.push(proof); },
  };
  const ingress = {
    async run(_binding: unknown, _request: unknown, callback: (context: unknown) => Promise<unknown>, onWriterLeaseScopeVerified?: (evidence: unknown) => void | Promise<void>) {
      const result = await callback({ host, executionRequest: { admission: null, decision: null } });
      order.push("writer-scope-verified");
      await onWriterLeaseScopeVerified?.(terminalEvidence);
      assert.equal(order.at(-1), "cloud-terminal");
      order.push("ingress-returned");
      return result;
    },
  } as unknown as ManagedCompanionRuntime["ingress"];

  const proof = await executeTrustedDirectiveV2({
    ...ownerContext,
    request: directiveV2,
    runtime: runtime({ ingress }),
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.deepEqual(proof, recoveredTerminalProof);
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0], recoveredTerminalProof);
  assert.deepEqual(order, ["writer-scope-verified", "cloud-terminal", "ingress-returned"]);
});

test("V2 dispatch validates owner-held authority before lazy runtime construction and releases only after terminal proof", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  let constructions = 0;
  const errors: Error[] = [];
  const bytes = candidateSnapshot();
  const candidateTempRoot = mkdtempSync(join(tmpdir(), "planloop-candidate-handoff-"));
  const candidateRoot = join(candidateTempRoot, "store");
  mkdirSync(candidateRoot, { mode: 0o700 });
  const canonicalCandidateRoot = realpathSync(candidateRoot);
  const candidateSink = new CandidateBytesEscrowSinkV1(canonicalCandidateRoot);
  const value = createCompanionStdioSession({
    createSourceMutationRuntime: async () => {
      constructions += 1;
      const runtime = successfulDirectiveRuntime(observed, { candidateSnapshot: bytes });
      return { ingress: runtime.ingress };
    },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => ({
      ...trustedDirectiveV2OwnerContext(),
      onCandidateBytesSnapshot: snapshot => candidateSink.persist(snapshot),
    }),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(directiveV2));
  await value.handleLine(JSON.stringify(directiveV2));
  await value.handleLine(JSON.stringify({
    ...directiveV2,
    parameters: { action: "different content under the same idempotency key" },
  }));

  assert.equal(errors.length, 0);
  assert.equal(constructions, 1);
  assert.equal(observed.releaseCount, 1);
  assert.equal(observed.writerScopeVerifiedCount, 1);
  assert.equal((observed.releaseProof as { candidateContentDigest?: string }).candidateContentDigest, bytes.candidateContentDigest);
  const restored = await new CandidateBytesEscrowSinkV1(canonicalCandidateRoot).read({
    jobId: bytes.jobId,
    executionRunId: bytes.executionRunId,
    writerLeaseId: bytes.writerLeaseId,
    writerEpoch: bytes.writerEpoch,
    writerFencingToken: bytes.writerFencingToken,
    baselineCommit: bytes.baselineCommit,
    changedPathsDigest: computePayloadDigest({ changedPaths: [...bytes.changedPaths].sort() }),
    candidateContentDigest: bytes.candidateContentDigest,
  });
  assert.equal(restored.candidateContentDigest, bytes.candidateContentDigest);
  assert.deepEqual((observed.binding as { writerLeaseScope: { allowedRelativePaths: string[] } }).writerLeaseScope.allowedRelativePaths, lease.allowedRelativePaths);
  assert.equal((observed.request as { authority: { authorityRef: string } }).authority.authorityRef, "scope-approval-1");
  const events = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.length, 3);
  const event = events[0];
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.parentRequestId, directiveV2.messageId);
  assert.equal(event.correlationId, directiveV2.correlationId);
  assert.equal(event.eventType, "COMPLETED");
  assert.equal(event.status, "SUCCEEDED");
  const parsedEvent = parseExecutionEvent(event, Date.parse("2099-01-01T00:01:00.000Z"));
  assert.ok(parsedEvent.evidenceRefs.includes(`candidate-content-${bytes.candidateContentDigest}`));
  assert.ok(parsedEvent.evidenceRefs.every(reference => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(reference)));
  assert.equal(events[1].eventId, event.eventId, "same idempotency key must replay the existing result");
  assert.equal(events[1].payloadDigest, event.payloadDigest);
  assert.equal(events[2].status, "FAILED", "same idempotency key with changed content must not execute");
  assert.equal(events[2].safeError.code, "UNAUTHORIZED_SCOPE");
  rmSync(candidateTempRoot, { recursive: true, force: true });
});

test("the trusted V2 Runner executes once through the existing ContinuationCoordinator lane", async () => {
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown } = { releaseCount: 0 };
  const runtimeValue = successfulDirectiveRuntime(observed);
  const attempt = await executeTrustedDirectiveContinuationAttemptV1({
    request: directiveV2,
    ownerContext: trustedDirectiveV2OwnerContext(),
    runtime: { ingress: runtimeValue.ingress },
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.equal(attempt.attemptId, directiveV2.correlationId);
  assert.equal(attempt.proof.threadId, "thread-1");
  assert.equal(attempt.proof.turnId, "turn-1");
  assert.equal(attempt.continuation.turns, 1);
  assert.equal(attempt.continuation.results.length, 1);
  assert.equal(attempt.continuation.results[0]?.laneId, attempt.laneId);
  assert.equal(attempt.continuation.results[0]?.status, "PASS");
  assert.equal(attempt.continuation.after.outcome, "WAIT_FOR_DEPENDENCY");
  assert.deepEqual(attempt.evidenceRefs, [`codex-turn-${computePayloadDigest({ threadId: "thread-1", turnId: "turn-1" })}`]);
  assert.equal(observed.releaseCount, 1);
});

test("V2 candidate persistence failure or mismatched receipt prevents WriterLease release", async () => {
  const bytes = candidateSnapshot();
  for (const failureKind of ["sink-failure", "receipt-mismatch"] as const) {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const errors: Error[] = [];
    const value = createCompanionStdioSession({
      createSourceMutationRuntime: async () => ({ ingress: successfulDirectiveRuntime(observed, { candidateSnapshot: bytes }).ingress }),
      authority,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      output,
      localCapabilities: v2LocalCapabilities(),
      trustedDirectiveV2OwnerContext: async () => ({
        ...trustedDirectiveV2OwnerContext(),
        onCandidateBytesSnapshot: async snapshot => {
          if (failureKind === "sink-failure") throw new Error("local sink unavailable");
          return {
            schemaVersion: 1,
            candidateContentDigest: "f".repeat(64),
            contentAddressedReference: `candidate-content-v1:${"f".repeat(64)}`,
            storageClass: "LOCAL_PERSISTED" as const,
          };
        },
      }),
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
      onProtocolError: error => errors.push(error),
    });

    await value.handleLine(JSON.stringify(v2PeerCapabilities()));
    await value.handleLine(JSON.stringify(directiveV2));

    assert.equal(observed.releaseCount, 0, `${failureKind} must stop before host.recordTerminalAfterTurn`);
    assert.equal(observed.writerScopeVerifiedCount ?? 0, 0, `${failureKind} must stop before the verified-release callback`);
    const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(event.messageType, "execution.event");
    assert.equal(event.eventType, "FAILED");
    assert.equal(event.status, "FAILED");
  }
});

test("Desktop-owned Companion process executes V2 through a source-only runtime factory", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number } = { releaseCount: 0 };
  let constructions = 0;
  let materialFactoryCalls = 0;
  const executionAdmissionBinding = admissionBinding();
  const process = runCompanionProcess({
    createSourceMutationRuntime: async () => {
      constructions += 1;
      const runtime = successfulDirectiveRuntime(observed);
      return { ingress: runtime.ingress };
    },
    createRuntime: async () => {
      materialFactoryCalls += 1;
      throw new Error("source mutation must not construct the MaterialOperation runtime");
    },
    ownerBinding,
    executionAdmissionBinding,
    input,
    output,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
  });

  await new Promise<void>(resolve => setImmediate(resolve));
  input.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
  input.write(`${JSON.stringify(directiveV2)}\n`);
  input.end();
  await process;

  assert.equal(constructions, 1);
  assert.equal(materialFactoryCalls, 0);
  assert.equal(observed.releaseCount, 1);
  assert.deepEqual((observed.binding as { writerLeaseScope: { allowedRelativePaths: string[] } }).writerLeaseScope.allowedRelativePaths, lease.allowedRelativePaths);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.parentRequestId, directiveV2.messageId);
  assert.equal(event.status, "SUCCEEDED");
});

test("V2 request without owner context fails closed without constructing a runtime", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  const errors: Error[] = [];
  const value = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output,
    localCapabilities: v2LocalCapabilities(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(directiveV2));

  assert.equal(errors.length, 0);
  assert.equal(constructions, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "FAILED");
  assert.equal(event.safeError.code, "UNAUTHORIZED_SCOPE");
});

test("V2 capability denial and unnegotiated V2 both fail before runtime construction", async () => {
  let constructions = 0;
  const errors: Error[] = [];
  const deniedOutput = new PassThrough();
  const deniedChunks: Buffer[] = [];
  deniedOutput.on("data", chunk => deniedChunks.push(Buffer.from(chunk)));
  const denied = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output: deniedOutput,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext({ allowSourceMutation: false }),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await denied.handleLine(JSON.stringify(v2PeerCapabilities()));
  await denied.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.message, "TRUSTED_CONTINUATION_SOURCE_WRITE_CAPABILITY_NOT_PROVEN");
  const deniedEvent = JSON.parse(Buffer.concat(deniedChunks).toString("utf8"));
  assert.equal(deniedEvent.safeError.code, "UNAUTHORIZED_SCOPE");
  assert.equal(Buffer.concat(deniedChunks).toString("utf8").includes("CAPABILITY_DENIED"), false);

  errors.length = 0;
  const missingLease = createCompanionStdioSession({
    createSourceMutationRuntime: () => { constructions += 1; return { ingress: runtime().ingress }; },
    authority,
    output: new PassThrough(),
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await missingLease.handleLine(JSON.stringify(v2PeerCapabilities()));
  await missingLease.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /WRITER_LEASE_REQUIRED/);

  errors.length = 0;
  const notNegotiated = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output: new PassThrough(),
    localCapabilities: {
      ...v2LocalCapabilities(),
      supportedVersions: [1],
    },
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await notNegotiated.handleLine(JSON.stringify(capabilities));
  await notNegotiated.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /V2_NOT_NEGOTIATED/);
});

test("Cloud execution admission supplies the initial fenced lease to the active Companion session", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  let executions = 0;
  const protocolErrors: string[] = [];
  const executionAdmissionBinding = {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: admissionRequestId,
    ownerBindingId: ownerBinding.bindingId,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    scopeApprovalId: "scope-approval-1",
    writerLease: { ...lease, ownerId: ownerBinding.deviceId },
  } as const;
  const process = runCompanionProcess({
    createRuntime: owner => {
      constructions += 1;
      assert.deepEqual(Object.keys(owner.materialAuthorization).sort(), ["consume", "read", "readContext", "request"]);
      return runtime();
    },
    ownerBinding,
    executionAdmissionBinding,
    ownerCapabilitySocketPath: "/tmp/planloop-owner-capability-not-started.sock",
    input,
    output,
    localCapabilities: {
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1],
      features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
      requiredFeatures: [],
      issuedAt,
      expiresAt,
    },
    onProtocolError: error => protocolErrors.push(error.message),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    executeDirective: async context => {
      executions += 1;
      assert.equal(context.request.identity.executionRunId, executionAdmissionBinding.writerLease.executionRunId);
      assert.equal(context.request.expectedHead, executionAdmissionBinding.writerLease.expectedHead);
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "lease-gated execution completed" };
    },
  });

  await new Promise<void>(resolve => setImmediate(resolve));
  input.write(`${JSON.stringify(capabilities)}\n`);
  input.write(`${JSON.stringify({ ...directive, allowedRelativePaths: ["runtimes/codex-companion"] })}\n`);
  input.end();
  await process;

  assert.equal(constructions, 1, `runtime construction was skipped; protocol errors: ${protocolErrors.join(", ")}`);
  assert.equal(executions, 1, `directive execution was skipped; protocol errors: ${protocolErrors.join(", ")}; output: ${Buffer.concat(chunks).toString("utf8")}`);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.executionRunId, executionAdmissionBinding.writerLease.executionRunId);
  assert.equal(event.leaseId, executionAdmissionBinding.writerLease.leaseId);
});

test("Companion rejects an admission binding for a different active owner before runtime construction", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let constructions = 0;
  await assert.rejects(
    () => runCompanionProcess({
      createRuntime: () => { constructions += 1; return runtime(); },
      ownerBinding,
      executionAdmissionBinding: {
        contractVersion: 1,
        messageType: "execution.admission.binding",
        requestId: admissionRequestId,
        ownerBindingId: ownerBinding.bindingId,
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        deviceId: ownerBinding.deviceId,
        repositoryId: "different-repository",
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        scopeApprovalId: "scope-approval-1",
        writerLease: { ...lease, ownerId: ownerBinding.deviceId },
      },
      input,
      output,
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    }),
    /ADMISSION_BINDING_MISMATCH/,
  );
  input.end();
  assert.equal(constructions, 0);
});

test("Desktop-owned process rejects an owner binding that drifts from the exact Cloud authority", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  await assert.rejects(
    () => runCompanionProcess({
      createRuntime: () => runtime(),
      ownerBinding: { ...ownerBinding, goalVersionId: "other-goal-version" },
      authority,
      input,
      output,
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    }),
    /OWNER_BINDING_MISMATCH/,
  );
  input.end();
});

test("bundled child advertises the strict bridge capability before owner binding", () => {
  const hello = parseCapabilityHello(companionProcessCapabilityHello(Date.parse("2099-01-01T00:00:00.000Z")));
  assert.equal(hello.role, "EXECUTION_COMPANION");
  assert.deepEqual(hello.supportedVersions, [1, 2]);
  assert.ok(hello.features.includes("lease.fencing"));
  assert.equal(hello.requiredFeatures.length, 0);
});

test("bundled child validates a fixture-authorized successor plan over the owner socket before fail-closed Codex runtime admission", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "planloop-companion-runtime-e2e-"));
  const socketPath = join("/tmp", `pl-owner-${randomUUID().slice(0, 8)}.sock`);
  const isolatedWorkspaceRoot = join(tempRoot, "workspace");
  const codexHomePath = join(tempRoot, "codex-home");
  const candidateBytesRoot = join(tempRoot, "candidate-bytes");
  mkdirSync(isolatedWorkspaceRoot);
  mkdirSync(codexHomePath);
  mkdirSync(candidateBytesRoot, { mode: 0o700 });
  const requests: Record<string, unknown>[] = [];
  const observedNow = Date.now();
  const originalContext = trustedSuccessorOwnerContext();
  const originalContinuation = originalContext.intent.continuationAuthority!;
  const originalEnvelope = originalContinuation.goalDagCompilerInput!;
  const compilerInput = JSON.parse(Buffer.from(originalEnvelope.payloadBase64, "base64").toString("utf8"));
  compilerInput.sourceReadbackV1.observedAt = new Date(observedNow - 1_000).toISOString();
  const compilerInputBytes = Buffer.from(canonicalJson(compilerInput), "utf8");
  const ownerIssuedAt = new Date(observedNow - 60_000).toISOString();
  const ownerExpiresAt = new Date(observedNow + 600_000).toISOString();
  const childOwnerBinding = { ...originalContext.ownerBinding, issuedAt: ownerIssuedAt, expiresAt: ownerExpiresAt };
  const childCapabilitySnapshot = {
    ...originalContext.capabilitySnapshot,
    issuedAt: ownerIssuedAt,
    expiresAt: ownerExpiresAt,
    capabilities: originalContext.capabilitySnapshot.capabilities.map(capability => ({
      ...capability,
      issuedAt: ownerIssuedAt,
      expiresAt: ownerExpiresAt,
    })),
  };
  const runtimeContext: TrustedDirectiveExecutionV2OwnerContext = {
    ...originalContext,
    ownerBinding: childOwnerBinding,
    capabilitySnapshot: childCapabilitySnapshot,
    intent: {
      ...originalContext.intent,
      continuationAuthority: {
        ...originalContinuation,
        approvedAt: ownerIssuedAt,
        goalDagCompilerInput: { contractVersion: 1, payloadDigest: createHash("sha256").update(compilerInputBytes).digest("hex"), payloadBase64: compilerInputBytes.toString("base64") },
      },
    },
  };
  const invalidSuccessorBase = trustedSuccessorOwnerContext({ planVariant: "capability-expansion" });
  const invalidContinuation = invalidSuccessorBase.intent.continuationAuthority!;
  const invalidCompilerEnvelope = invalidContinuation.goalDagCompilerInput!;
  const invalidCompilerInput = JSON.parse(Buffer.from(invalidCompilerEnvelope.payloadBase64, "base64").toString("utf8"));
  invalidCompilerInput.sourceReadbackV1.observedAt = new Date(observedNow - 1_000).toISOString();
  const invalidCompilerBytes = Buffer.from(canonicalJson(invalidCompilerInput), "utf8");
  const invalidRuntimeContext: TrustedDirectiveExecutionV2OwnerContext = {
    ...invalidSuccessorBase,
    ownerBinding: childOwnerBinding,
    capabilitySnapshot: childCapabilitySnapshot,
    intent: {
      ...invalidSuccessorBase.intent,
      continuationAuthority: {
        ...invalidContinuation,
        approvedAt: ownerIssuedAt,
        goalDagCompilerInput: {
          contractVersion: 1,
          payloadDigest: createHash("sha256").update(invalidCompilerBytes).digest("hex"),
          payloadBase64: invalidCompilerBytes.toString("base64"),
        },
      },
    },
  };
  const socketServer = createServer(socket => {
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const separator = buffer.indexOf("\n");
      if (separator < 0) return;
      const request = JSON.parse(buffer.slice(0, separator)) as Record<string, unknown>;
      requests.push(request);
      const parsedRequest = parseExecutionOwnerV2Request(request);
      const responseContext = requests.length === 1 ? runtimeContext : invalidRuntimeContext;
      const trustedIntent = { ...responseContext.intent } as Record<string, unknown>;
      delete trustedIntent.approvedRelativePaths;
      // Desktop's owner callback forwards these exact ExecutionRequest fields.
      const { goal, action, scope, source, authority: requestAuthority } = responseContext.intent.executionRequest;
      trustedIntent.executionRequest = { goal, action, scope, source, authority: requestAuthority };
      const payload = {
        trustedIntent,
        capabilityPolicyV2: responseContext.capabilitySnapshot,
        branchRef: responseContext.runBinding.branchRef,
      };
      const response = {
        protocolVersion: 2,
        requestId: request.requestId,
        operation: request.operation,
        result: "OK",
        payload,
      };
      const parsedResponse = parseExecutionOwnerV2Response(response, parsedRequest);
      assert.equal(parsedResponse.result, "OK");
      if (parsedResponse.result !== "OK") throw new Error("unexpected owner response");
      assert.deepEqual((parsedResponse.payload.trustedIntent as typeof runtimeContext.intent).continuationAuthority,
        responseContext.intent.continuationAuthority);
      const frame = JSON.stringify(response);
      assert.ok(Buffer.byteLength(frame, "utf8") < 64 * 1024, "the test uses the existing socket size limit");
      socket.end(`${frame}\n`);
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    socketServer.once("error", reject);
    socketServer.listen(socketPath, resolveListen);
  });

  const repoRoot = resolve(process.cwd(), "../..");
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/companionProcess.js", import.meta.url))], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      CODEX_HOME: codexHomePath,
      PLANLOOP_CANONICAL_REPOSITORY_PATH: repoRoot,
      PLANLOOP_ISOLATED_WORKSPACE_ROOT: isolatedWorkspaceRoot,
      PLANLOOP_OWNER_CAPABILITY_SOCKET: socketPath,
      PLANLOOP_RUNTIME_DIRECTORY: resolve(repoRoot, "apps/desktop-macos/Runtime"),
      PLANLOOP_CANDIDATE_BYTES_ROOT: candidateBytesRoot,
    },
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", chunk => stdout.push(Buffer.from(chunk)));
  child.stderr.on("data", chunk => stderr.push(Buffer.from(chunk)));

  const runtimeDirective = {
    ...directiveV2,
    directive: "CONTINUE_CLOSEOUT",
    issuedAt: new Date(observedNow - 1_000).toISOString(),
    expiresAt: new Date(observedNow + 300_000).toISOString(),
  } as const;
  const invalidPlanDirective = {
    ...runtimeDirective,
    messageId: "message-v2-successor-invalid",
    correlationId: "correlation-v2-successor-invalid",
    idempotencyKey: "request-v2-successor-invalid",
  } as const;
  const executionAdmissionBinding = {
    ...originalContext.admissionBinding,
    writerLease: {
      ...originalContext.admissionBinding.writerLease,
      issuedAt: new Date(observedNow - 1_000).toISOString(),
      renewBy: new Date(observedNow + 300_000).toISOString(),
      expiresAt: new Date(observedNow + 600_000).toISOString(),
    },
  } as const;
  const processExit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code));
  });
  child.stdin.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
  child.stdin.write(`${JSON.stringify(childOwnerBinding)}\n`);
  child.stdin.write(`${JSON.stringify(executionAdmissionBinding)}\n`);
  // Queue Execute in the same stdin burst as bootstrap to exercise buffered
  // frame handoff without installing a second readline consumer.
  child.stdin.write(`${JSON.stringify(runtimeDirective)}\n`);
  child.stdin.write(`${JSON.stringify(invalidPlanDirective)}\n`);
  child.stdin.end();

  try {
    assert.equal(await processExit, 0);
    const messages = Buffer.concat(stdout).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(messages.map(message => message.messageType), [
      "capability.hello",
      "owner.binding.accepted",
      "execution.admission.binding.accepted",
      "execution.event",
      "execution.event",
    ], `stderr=${Buffer.concat(stderr).toString("utf8")} ownerRequests=${JSON.stringify(requests)}`);
    assert.equal(messages[2].executionRunId, lease.executionRunId);
    assert.equal(messages[3].parentRequestId, runtimeDirective.messageId);
    assert.equal(messages[3].status, "FAILED");
    assert.equal(messages[3].safeError.code, "EXTERNAL_DEPENDENCY", Buffer.concat(stderr).toString("utf8"));
    assert.equal(messages[3].safeError.message, "The managed Codex runtime is not included in this build.");
    assert.equal(messages[4].parentRequestId, invalidPlanDirective.messageId);
    assert.equal(messages[4].status, "FAILED");
    assert.equal(messages[4].safeError.code, "UNAUTHORIZED_SCOPE");
    assert.match(messages[4].summary, /successor plan does not match/u);
    assert.equal(requests.length, 2);
    assert.ok(requests.every(request => request.operation === "execution.runtime-context.read"));
    assert.equal(Buffer.concat(stderr).toString("utf8").includes("COMPANION_BOOTSTRAP_MESSAGE_REJECTED"), false);
  } finally {
    await new Promise<void>(resolveClose => socketServer.close(() => resolveClose()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
