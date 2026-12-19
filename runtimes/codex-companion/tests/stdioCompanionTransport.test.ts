import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { OwnerCapabilitySocketClientError } from "../src/ownerCapabilitySocketClient.js";
import test from "node:test";
import {
  companionProcessCapabilityHello,
  createCompanionStdioSession,
  executionRunRecoveryRequestedPathsDigestV1,
  formatAcc2ShadowObservationSummaryV1,
  FileExecutionRunRecoveryStoreV1,
  runCompanionProcess,
  type ManagedCompanionRuntime,
  type ExecutionRunRecoveryIdentityV1,
} from "../src/index.js";
import type { LocalExecutorProcessIdentityV1 } from "../src/localProcessRecoverySafety.js";
import type { TurnTerminalStatus } from "../src/codexExecutionHost.js";
import { executeTrustedDirectiveV2, type TrustedDirectiveExecutionV2OwnerContext } from "../src/trustedDirectiveExecutionV2.js";
import {
  createAuthoritySatisfactionRecord,
  evaluateContinuation,
  FileContinuationCheckpointStore,
  type ContinuationCoordinatorInput,
  type ContinuationRunResult,
} from "../src/continuationEngine.js";
import {
  executeTrustedDirectiveContinuationAttemptV1,
  executeTrustedGoalDagContinuationV1,
  readCandidateIntegrityReadbackWithRetryV1,
  reevaluateContinuationWithCloudVerifiedPostWriteReuseV1,
  verifiedPostWriteCandidateIntegrityObligationIdsV1,
} from "../src/trustedDirectiveContinuationRunnerV1.js";
import {
  INFORMATION_GAIN_KEYS_V1,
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
  type ExecutionEventEnvelope,
  type ExecutionOwnerV2PmAcceptanceReadbackV1,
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

function outputFrames(chunks: readonly Buffer[]): Record<string, unknown>[] {
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/u).filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

async function waitForOutputMessage(
  chunks: readonly Buffer[],
  messageType: string,
  timeoutMs = 1_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = outputFrames(chunks).find(value => value.messageType === messageType);
    if (frame) return frame;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error(`TIMED_OUT_WAITING_FOR_COMPANION_FRAME:${messageType}`);
}

async function resolvesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function answerProgressReadsUntilCloseoutSettles(
  chunks: readonly Buffer[],
  sendLine: (line: string) => Promise<void>,
  closeoutWork: Promise<void>,
  mismatchScope = false,
): Promise<void> {
  let settled = false;
  let failure: unknown;
  void closeoutWork.then(
    () => { settled = true; },
    error => { failure = error; settled = true; },
  );
  const responded = new Set<string>();
  const deadline = Date.now() + 4_000;
  while (!settled && Date.now() < deadline) {
    for (const request of outputFrames(chunks).filter(frame => frame.messageType === "semantic.progress.read.request")) {
      const requestId = request.requestId;
      if (typeof requestId !== "string" || responded.has(requestId)) continue;
      responded.add(requestId);
      const attempt = request.attempt as Record<string, unknown>;
      const scope = { ...(request.scope as Record<string, unknown>) };
      if (mismatchScope) scope.jobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const response = {
        contractVersion: 1,
        messageType: "semantic.progress.read.response",
        requestId,
        scope,
        attempt,
        observedThrough: attempt.completedAt,
        sharedGoalProgressV1: {
          contractVersion: 1,
          scope: "GOAL_SHARED",
          attemptAttribution: "NOT_PROVEN",
          baselineSemanticRevision: request.baselineSemanticRevision as number,
          observedSemanticRevision: (request.baselineSemanticRevision as number) + 1,
          revisionAdvanced: true,
          sourceSnapshotDigest: "c".repeat(64),
          observedAt: attempt.completedAt,
        },
        gains: Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key, {
          value: "NOT_PROVEN",
          sourceRefs: [],
          observedAt: attempt.completedAt,
        }])),
      };
      await sendLine(JSON.stringify(response));
    }
    if (!settled) await new Promise(resolve => setTimeout(resolve, 2));
  }
  if (!settled) throw new Error("TIMED_OUT_WAITING_FOR_CLOSEOUT_AFTER_SEMANTIC_READS");
  if (failure !== undefined) throw failure;
}
const authority = {
  goalVersionId,
  repositoryBindingId: "00000000-0000-4000-8000-000000000011",
  executionRunId: "00000000-0000-4000-8000-000000000012",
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
  features: ["directive.execute", "event.sequence", "lease.fencing"],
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

function goalDagCompilerInputV1(options: {
  readonly reusableEvidenceAndPendingClaim?: boolean;
  readonly executionJobId?: string;
  readonly sourceExecutionRunId?: string;
  readonly executionClass?: "WRITER" | "REPAIR";
  readonly repairableClaimIds?: readonly string[];
  readonly allowAutoRepair?: boolean;
  readonly includeExecutableVerifierBinding?: boolean;
  readonly candidateIntegrityVerifier?: boolean;
  readonly semanticRevision?: number;
} = {}): { readonly envelope: { contractVersion: 1; payloadDigest: string; payloadBase64: string }; readonly goalVersionDigest: string } {
  const contractPayload = parseGoalContractV2Payload({
    objective: "Close the approved Goal with verified evidence.",
    acceptanceClaims: [
      { claimId: "claim-1", proposition: "The approved change is valid.", scope: options.candidateIntegrityVerifier ? { kind: "CANDIDATE_INTEGRITY_V1" } : { repository: repositoryId }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" },
      ...(options.reusableEvidenceAndPendingClaim ? [{ claimId: "claim-2", proposition: "The remaining approved change is implemented.", scope: { repository: repositoryId }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }] : []),
    ],
    proofObligations: [{ obligationId: "obligation-1", claimId: "claim-1", acceptableEvidenceClasses: options.candidateIntegrityVerifier ? ["CANDIDATE_INTEGRITY"] : ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: !options.candidateIntegrityVerifier }, completenessRequirement: options.candidateIntegrityVerifier ? { required: true, kind: "CANDIDATE_INTEGRITY_V1" } : { required: true } }],
    constraints: [], nonGoals: [], stopConditions: ["Do not complete the Goal from one Writer lane."], verificationPolicy: options.includeExecutableVerifierBinding ? {
      executableVerifierBindingsV1: {
        schemaVersion: 1,
        bindings: [{
          obligationId: "obligation-1",
          verification: {
            verifierId: options.candidateIntegrityVerifier ? "planloop.qemu.readonly.candidate.v1" : "planloop.test.semantic-fixture.v1",
            verifierVersion: options.candidateIntegrityVerifier ? "1.1.0" : "1.0.0",
            verifierPolicyVersion: options.candidateIntegrityVerifier ? "readonly-candidate-v2" : "semantic-fixture-v1",
            typedParameters: options.candidateIntegrityVerifier ? { timeoutMs: 2000 } : {},
            expectedResult: { status: "PASS" },
            freeFormCommand: false,
          },
        }],
      },
    } : {},
  });
  const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 2)).digest("hex");
  const compilerInput = {
    boundary: {
      contractVersion: 1,
      goal: { goalId, goalVersionId, goalVersionDigest, contractSchemaVersion: 2 },
      intent: { intentId: "intent-1", revisionId: "intent-revision-1", revisionNumber: 1, state: "INTENT_READY" },
      request: { action: directiveV2.parameters.action, source: "USER", authorityKind: "USER_DELEGATION", authorityRef: "scope-approval-1", admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
      executionClass: options.executionClass ?? "WRITER",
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
    coverageIdentity: { goalVersionId, goalVersionDigest, semanticRevision: options.semanticRevision ?? 0 },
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
      executionJobId: options.executionJobId ?? "job-1",
      executionRunId: options.sourceExecutionRunId ?? authority.executionRunId,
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
    repairableClaimIds: [...(options.repairableClaimIds ?? [])],
    authority: {
      valid: true,
      authorityRevision: ownerBinding.authorityRevision,
      sourceWriterId: lease.leaseId,
      allowedScope: [...lease.allowedRelativePaths],
      allowedCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "TEST_BUILD", ...(options.allowAutoRepair ? ["AUTO_REPAIR"] : [])],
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
  options: {
    allowSourceMutation?: boolean;
    allowContinuationCapabilities?: boolean;
    includeGoalDagInput?: boolean;
    reusableEvidenceAndPendingClaim?: boolean;
    engineeringExecutionJobId?: string;
    sourceExecutionRunId?: string;
    executionClass?: "WRITER" | "REPAIR";
    repairableClaimIds?: readonly string[];
    allowAutoRepair?: boolean;
    includeExecutableVerifierBinding?: boolean;
    candidateIntegrityVerifier?: boolean;
    semanticRevision?: number;
  } = {},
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
  const admission = {
    ...admissionBinding(),
    ...(options.engineeringExecutionJobId ? { engineeringExecutionJobId: options.engineeringExecutionJobId } : {}),
  };
  const capabilityIds = options.allowContinuationCapabilities
    ? ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "TEST_BUILD", ...(options.allowAutoRepair ? ["AUTO_REPAIR"] : [])]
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
  const dagInput = options.includeGoalDagInput ? goalDagCompilerInputV1({
    reusableEvidenceAndPendingClaim: options.reusableEvidenceAndPendingClaim,
    executionJobId: options.engineeringExecutionJobId,
    sourceExecutionRunId: options.sourceExecutionRunId,
    executionClass: options.executionClass,
    repairableClaimIds: options.repairableClaimIds,
    allowAutoRepair: options.allowAutoRepair,
    includeExecutableVerifierBinding: options.includeExecutableVerifierBinding,
    candidateIntegrityVerifier: options.candidateIntegrityVerifier,
    semanticRevision: options.semanticRevision,
  }) : null;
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
      ...(options.engineeringExecutionJobId ? { engineeringExecutionJobId: options.engineeringExecutionJobId } : {}),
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
    readCandidateIntegrityRunEvidenceReadback: async () => ({
      state: "ABSENT",
      readbackAt: "2099-01-01T00:01:00.000Z",
    }),
  };
}

function trustedSuccessorOwnerContext(options: { readonly planVariant?: "exact" | "verifier" | "capability-expansion" } = {}): TrustedDirectiveExecutionV2OwnerContext {
  const base = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  });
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
    admissionBinding: { ...base.admissionBinding, engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    runBinding: { ...base.runBinding, engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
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
    features: [...capabilities.features, "semantic.progress.read", "semantic.progress.attempt.report"] as const,
  };
}

function v2PeerCapabilities() {
  return { ...capabilities, supportedVersions: [1, 2] };
}

function v2PeerCapabilitiesWithSemanticProgress() {
  return { ...v2PeerCapabilities(), features: [...v2PeerCapabilities().features, "semantic.progress.read", "semantic.progress.attempt.report"] };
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
}, options: { candidateSnapshot?: CandidateBytesSnapshotV1; changedPaths?: readonly string[]; terminalStatus?: TurnTerminalStatus } = {}): ManagedCompanionRuntime {
  const proof = { threadId: "thread-1", turnId: "turn-1", status: options.terminalStatus ?? "completed" };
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
      await onWriterLeaseScopeVerified?.({ canonicalHead: head, changedPaths: options.changedPaths ?? [] });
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
      features: ["directive.execute", "event.sequence", "lease.fencing", "semantic.progress.read"],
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

test("ACC-2 Shadow summary is bounded and explicitly carries no execution control", () => {
  const shadow = {
    contractVersion: 1,
    mode: "SHADOW",
    observations: [{
      attempt: {
        goalId,
        repositoryId,
        executionRunId: "00000000-0000-4000-8000-000000000011",
        authorityRevision: 1,
        laneId: "writer:goal",
        strategyId: `acc2-v1-${"a".repeat(64)}`,
        turn: 1,
        attemptOrdinal: 1,
        completionOrdinal: 2,
        startedAt: issuedAt,
        completedAt: expiresAt,
      },
      observation: null,
      informationGain: "PRESENT",
      consecutiveNoneCount: 0,
      disposition: "OBSERVE_STRATEGY",
      reasonCodes: ["GAIN_OBSERVED"],
    }],
    wouldBlockStrategyIds: [],
    reasonCodes: ["GAIN_OBSERVED"],
    normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
    enforcement: "DISABLED",
  } as unknown as NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]>;

  assert.equal(
    formatAcc2ShadowObservationSummaryV1(shadow),
    "ACC2_SHADOW_V1 attempts=1 present=1 none=0 not_proven=0 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED",
  );
  assert.equal(formatAcc2ShadowObservationSummaryV1({ ...shadow, executionControl: "WRITE" } as unknown as NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]>), null);
  assert.equal(formatAcc2ShadowObservationSummaryV1({ ...shadow, enforcement: "ENABLED" } as unknown as NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]>), null);
  assert.equal(formatAcc2ShadowObservationSummaryV1({ ...shadow, wouldBlockStrategyIds: ["writer:goal"] }), null);
  const impossibleWouldBlock = {
    ...shadow,
    observations: [{
      ...shadow.observations[0]!,
      informationGain: "NONE",
      consecutiveNoneCount: 1,
      disposition: "WOULD_BLOCK_STRATEGY",
    }],
    wouldBlockStrategyIds: [shadow.observations[0]!.attempt.strategyId],
  } as unknown as NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]>;
  assert.equal(formatAcc2ShadowObservationSummaryV1(impossibleWouldBlock), null);
  const historyShadow = {
    ...shadow,
    observations: [{
      ...shadow.observations[0]!,
      observation: {
        sharedGoalProgressV1: {
          reportedAttemptHistoryV1: {
            source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
            attemptAttribution: "NOT_PROVEN",
            hasMore: true,
            reports: [{
              reportDigest: "b".repeat(64),
              attempt: { strategyId: shadow.observations[0]!.attempt.strategyId },
            }],
          },
        },
      },
    }],
  } as unknown as NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]>;
  assert.match(formatAcc2ShadowObservationSummaryV1(historyShadow) ?? "", /reported_attempts=1 reported_strategies=1 history_more=1 history_attribution=NOT_PROVEN/u);
});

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

test("writer.lease renewal bypasses the active directive queue and reaches its managed Host", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let updateCount = 0;
  let ownerLeaseUpdateCount = 0;
  let beginDirective!: () => void;
  let finishDirective!: () => void;
  const directiveStarted = new Promise<void>(resolve => { beginDirective = resolve; });
  const directiveGate = new Promise<void>(resolve => { finishDirective = resolve; });
  const ingress = {
    updateWriterLease: (renewed: { leaseId: string; executionRunId: string; expiresAt: string }) => {
      updateCount += 1;
      assert.equal(renewed.leaseId, lease.leaseId);
      assert.equal(renewed.executionRunId, lease.executionRunId);
      return true;
    },
  } as unknown as ManagedCompanionRuntime["ingress"];
  const { value, errors } = session(output, {
    runtime: runtime({ ingress }),
    initialWriterLease: lease,
    onWriterLeaseUpdated: renewedLease => {
      ownerLeaseUpdateCount += 1;
      assert.equal(renewedLease.expiresAt, "2099-01-01T00:20:00.000Z");
    },
    executeDirective: async () => {
      beginDirective();
      await directiveGate;
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "bounded operation complete" };
    },
  });
  await value.handleLine(JSON.stringify(capabilities));
  const directiveWork = value.handleLine(JSON.stringify(directive));
  await directiveStarted;
  const renewed = {
    ...lease,
    expiresAt: "2099-01-01T00:20:00.000Z",
    renewBy: "2099-01-01T00:16:00.000Z",
  };
  await value.handleLine(JSON.stringify(renewed));
  assert.equal(updateCount, 1);
  assert.equal(value.writerLease()?.expiresAt, renewed.expiresAt);
  const acknowledgement = JSON.parse(Buffer.concat(chunks).toString("utf8").trim().split("\n").at(-1)!);
  assert.equal(acknowledgement.messageType, "writer.lease.renewal.accepted");
  assert.equal(acknowledgement.expiresAt, renewed.expiresAt);
  await value.handleLine(JSON.stringify(renewed));
  assert.equal(updateCount, 1, "an exact renewal retry must not update the Host twice");
  assert.equal(ownerLeaseUpdateCount, 1, "owner-side authority projection updates only after the Host accepts the renewal");
  const acknowledgements = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(acknowledgements.filter(message => message.messageType === "writer.lease.renewal.accepted").length, 2, "an accepted duplicate renewal must recover a lost acknowledgement");
  finishDirective();
  await directiveWork;
  assert.equal(errors.length, 0);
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

test("V2 closeout re-reads a pre-writer pause on the same idempotent request and then replays after Writer", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const withoutDag = trustedDirectiveV2OwnerContext({ engineeringExecutionJobId: jobId });
  const withDag = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: jobId,
  });
  let ownerContextReads = 0;
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => {
      ownerContextReads += 1;
      return ownerContextReads === 1 ? withoutDag : withDag;
    },
  });
  const closeout = { ...directiveV2, directive: "CONTINUE_CLOSEOUT" } as const;

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(closeout));
  assert.equal(observed.releaseCount, 0, "missing Cloud DAG must pause before Writer/Repair execution");

  await value.handleLine(JSON.stringify({ ...closeout, messageId: "different-message-same-key" }));
  assert.equal(ownerContextReads, 1, "changed request content under the same key cannot trigger reevaluation");
  assert.equal(observed.releaseCount, 0);

  await value.handleLine(JSON.stringify(closeout));
  assert.equal(ownerContextReads, 2, "a pre-writer retry re-reads the authenticated owner context");
  assert.equal(observed.releaseCount, 1, "the newly ready request reaches the existing scoped Writer once");

  await value.handleLine(JSON.stringify(closeout));
  assert.equal(observed.releaseCount, 1, "once a Writer proof exists, the same idempotency key only replays its result");
  assert.equal(errors.length, 0, errors.map(error => error.message).join(" | "));
  const events = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.length, 4);
  assert.equal(events[0].status, "PAUSED");
  assert.equal(events[1].status, "FAILED");
  assert.equal(events[1].safeError.code, "UNAUTHORIZED_SCOPE");
  assert.equal(events[2].status, "PAUSED", "post-write verifier work remains pending");
  assert.equal(events[3].eventId, events[2].eventId, "post-Writer replay is the exact cached event");
});

for (const terminalStatus of ["failed", "interrupted", "cancelled"] as const) {
  test(`V2 closeout preserves recorded ${terminalStatus} outcome without replaying the Writer`, async () => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed = { releaseCount: 0 };
    const managedRuntime = successfulDirectiveRuntime(observed, { terminalStatus });
    const ownerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    let ownerContextReads = 0;
    const { value, errors } = session(output, {
      runtime: undefined,
      authority,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      localCapabilities: v2LocalCapabilities(),
      sourceMutationRuntime: { ingress: managedRuntime.ingress },
      trustedDirectiveV2OwnerContext: async () => { ownerContextReads += 1; return ownerContext; },
    });
    await value.handleLine(JSON.stringify(v2PeerCapabilities()));
    const closeout = JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" });
    await value.handleLine(closeout);
    await value.handleLine(closeout);

    const events = outputFrames(chunks).filter(frame => frame.messageType === "execution.event");
    assert.equal(events.length, 2);
    const event = events[0]! as unknown as ExecutionEventEnvelope;
    assert.equal(event.eventType, "FAILED");
    assert.equal(event.status, terminalStatus === "failed" ? "FAILED" : "PAUSED");
    assert.equal(event.safeError?.retryable, false);
    assert.ok(event.evidenceRefs.some(ref => ref.startsWith("codex-turn-")));
    assert.deepEqual(events[1], events[0]);
    assert.equal(observed.releaseCount, 1);
    assert.equal(ownerContextReads, 1);
    assert.equal(errors.length, 0);
  });
}

test("V2 CONTINUE_CLOSEOUT keeps a drifting preflight Session ineligible for replay", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const original = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: jobId,
  });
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
  let ownerContextReads = 0;
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => {
      ownerContextReads += 1;
      return ownerContextReads === 1 ? ownerContext : original;
    },
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  const closeout = { ...directiveV2, directive: "CONTINUE_CLOSEOUT" } as const;
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(ownerContextReads, 1);
  assert.equal(observed.releaseCount, 0, "a drifting authenticated Session binding must pause before Writer/Repair");
  assert.equal(errors.some(error => error.message === "TRUSTED_CONTINUATION_DAG_READBACK_NOT_PROVEN"), true);

  await value.handleLine(JSON.stringify(closeout));
  assert.equal(ownerContextReads, 1);
  assert.equal(observed.releaseCount, 0);
  const events = outputFrames(chunks);
  assert.equal(parseExecutionEvent(events[0]).safeError?.retryable, false);
  assert.deepEqual(events[1], events[0]);
});

for (const code of ["REQUEST_TIMEOUT", "OWNER_NOT_READY"] as const) {
  test(`V2 retries an owner preflight ${code} only before execution and replays the settled result`, async () => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed = { releaseCount: 0 };
    let ownerContextReads = 0;
    const { value } = session(output, {
      runtime: undefined,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      localCapabilities: v2LocalCapabilities(),
      sourceMutationRuntime: { ingress: successfulDirectiveRuntime(observed).ingress },
      trustedDirectiveV2OwnerContext: async () => {
        if (++ownerContextReads === 1) throw new OwnerCapabilitySocketClientError(code);
        return trustedDirectiveV2OwnerContext({
          allowContinuationCapabilities: true, includeGoalDagInput: true, engineeringExecutionJobId: "job-1",
        });
      },
    });
    await value.handleLine(JSON.stringify(v2PeerCapabilities()));
    const closeout = { ...directiveV2, directive: "CONTINUE_CLOSEOUT" } as const;
    await value.handleLine(JSON.stringify(closeout));
    assert.equal(observed.releaseCount, 0);
    await value.handleLine(JSON.stringify(closeout));
    await value.handleLine(JSON.stringify(closeout));
    assert.equal(ownerContextReads, 2, "post-Writer results are replay-only");
    assert.equal(observed.releaseCount, 1, "post-Writer replay cannot start a second Writer");
    const events = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.length, 3);
    assert.equal(events[0].eventType, "PROGRESS");
    assert.equal(events[0].status, "PAUSED");
    assert.equal(events[0].safeError.retryable, true);
    assert.equal(events[0].safeError.code, "INTERNAL_RETRYABLE");
    assert.equal(events[0].safeError.retryAfterMs, 1_000);
    assert.equal(events[1].status, "PAUSED", "post-write verifier evidence is still pending");
    assert.equal(events[2].eventId, events[1].eventId, "the post-Writer result is replayed exactly");
  });
}

test("post-write Cloud reuse resolves only the exact reusable Candidate Integrity verifier lane", () => {
  const candidateContentDigest = "a".repeat(64);
  const evidenceId = "11111111-1111-4111-8111-111111111111";
  const obligationId = "obligation-candidate-integrity";
  const payloadDigest = "b".repeat(64);
  const applicabilityDigest = "c".repeat(64);
  const evidence = {
    evidenceId,
    requestId: "22222222-2222-4222-8222-222222222222",
    laneId: `verifier:${obligationId}`,
    obligationId,
    claimId: "claim-candidate-integrity",
    verifierId: "planloop.qemu.readonly.candidate.v1",
    verifierVersion: "1.1.0",
    verifierPolicyVersion: "readonly-candidate-v2",
    candidateContentDigest,
    terminalProofDigest: "f".repeat(64),
    payloadDigest,
    eventStartedAt: "2099-01-01T00:00:00.000Z",
    eventCompletedAt: "2099-01-01T00:00:01.000Z",
    cloudAcceptedAt: "2099-01-01T00:00:02.000Z",
    readbackAt: "2099-01-01T00:00:03.000Z",
    sourceRef: "candidate-integrity:test",
    freshnessExpiresAt: "2099-01-01T00:10:00.000Z",
    applicability: "REUSABLE",
    applicabilityReasons: [],
    applicabilityDigest,
    attemptAttribution: "NOT_PROVEN",
  };
  const snapshot = {
    schemaVersion: 1,
    state: "PROVEN_COMPLETE",
    scope: {
      organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", goalId: "goal-1",
      goalVersionId: "goal-version-1", repositoryId, repositoryBindingId: authority.repositoryBindingId,
      authorityRevision: 7, jobId: "33333333-3333-4333-8333-333333333333", executionRunId: admissionBinding().writerLease.executionRunId,
    },
    readbackAt: "2099-01-01T00:00:03.000Z",
    sourceSnapshotDigest: "d".repeat(64),
    candidateIntegrityEvidenceCount: 1,
    matchingRunEvidenceCount: 1,
    producerCompletion: "NOT_PROVEN",
    attemptAttribution: "NOT_PROVEN",
    evidence: [evidence],
  } as any;
  const elimination = {
    obligationId,
    contractClaimId: evidence.claimId,
    persistedClaimId: "persisted-claim-1",
    evidenceItemId: evidenceId,
    evidenceDigest: payloadDigest,
    verificationId: "44444444-4444-4444-8444-444444444444",
    verificationDigest: "e".repeat(64),
    applicabilityDigest,
    applicabilityReasons: [],
  };
  const goalDag = {
    schemaVersion: 1,
    state: "COMPILED",
    executionAuthority: "NONE",
    scope: {
      organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", membershipId: "membership-1",
      deviceId: "device-1", goalId: "goal-1", goalVersionId: "goal-version-1", repositoryId,
      repositoryBindingId: authority.repositoryBindingId, authorityRevision: 7,
      jobId: snapshot.scope.jobId, executionRunId: snapshot.scope.executionRunId, writerLeaseId: admissionBinding().writerLease.leaseId,
      writerEpoch: admissionBinding().writerLease.epoch, writerFencingToken: admissionBinding().writerLease.fencingToken,
      terminalProofDigest: "f".repeat(64), candidateContentDigest,
    },
    goalVersionDigest: "1".repeat(64), semanticRevision: 2, readbackAt: snapshot.readbackAt,
    sourceGraphDigest: "2".repeat(64), evidenceFreshUntil: "2099-01-01T00:10:00.000Z",
    sourceSnapshotDigest: "3".repeat(64), disposition: "ACCEPTANCE_PENDING",
    lanes: [
      { laneId: "readonly:claim-1", mode: "READONLY", status: "PASS", dependencies: [] },
      { laneId: "writer:goal", mode: "WRITER", status: "PASS", dependencies: ["readonly:claim-1"] },
    ],
    laneBlockers: {}, blockers: [], evidenceReuseEliminations: [elimination],
  } as any;

  assert.deepEqual(
    [...verifiedPostWriteCandidateIntegrityObligationIdsV1({ snapshot, goalDag, candidateContentDigest })],
    [obligationId],
  );
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot: { ...snapshot, scope: { ...snapshot.scope, organizationId: "other-organization" } },
    goalDag,
    candidateContentDigest,
  }).size, 0, "the Candidate Integrity snapshot must share the exact tenant scope of the Goal DAG readback");
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({ snapshot, goalDag, candidateContentDigest: "9".repeat(64) }).size, 0);
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot: { ...snapshot, evidence: [{ ...evidence, terminalProofDigest: "9".repeat(64) }] },
    goalDag,
    candidateContentDigest,
  }).size, 0, "Candidate Integrity evidence must match the exact signed terminal proof in the Goal-DAG readback");
  const legacyEvidence = Object.fromEntries(Object.entries(evidence).filter(([key]) => key !== "terminalProofDigest"));
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot: { ...snapshot, evidence: [legacyEvidence] },
    goalDag,
    candidateContentDigest,
  }).size, 0, "legacy readbacks without the terminal proof digest cannot resolve verifier work");
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot,
    goalDag: { ...goalDag, lanes: [...goalDag.lanes, { laneId: `verifier:${obligationId}`, mode: "VERIFIER", status: "BLOCKED", dependencies: ["writer:goal"] }] },
    candidateContentDigest,
  }).size, 0);
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot,
    goalDag: { ...goalDag, evidenceReuseEliminations: [{ ...elimination, applicabilityDigest: "8".repeat(64) }] },
    candidateContentDigest,
  }).size, 0);
  assert.equal(verifiedPostWriteCandidateIntegrityObligationIdsV1({
    snapshot: { ...snapshot, evidence: [] },
    goalDag,
    candidateContentDigest,
  }).size, 0, "a complete readback envelope with no matching evidence cannot resolve a verifier lane");
});

test("prior terminal Cloud Candidate Integrity readback resolves its exact verifier lane without Writer or Repair replay", async () => {
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const candidate = candidateSnapshot();
  const baseOwnerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: jobId,
  });
  const obligationId = "obligation-1";
  const evidenceId = "11111111-1111-4111-8111-111111111111";
  const payloadDigest = "b".repeat(64);
  const applicabilityDigest = "c".repeat(64);
  const readbackAt = "2099-01-01T00:00:03.000Z";
  const snapshot = {
    schemaVersion: 1,
    state: "PROVEN_COMPLETE",
    scope: {
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      repositoryId: ownerBinding.repositoryId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      authorityRevision: ownerBinding.authorityRevision,
      jobId,
      executionRunId: admissionBinding().writerLease.executionRunId,
    },
    readbackAt,
    sourceSnapshotDigest: "d".repeat(64),
    candidateIntegrityEvidenceCount: 1,
    matchingRunEvidenceCount: 1,
    producerCompletion: "NOT_PROVEN",
    attemptAttribution: "NOT_PROVEN",
    evidence: [{
      evidenceId,
      requestId: "22222222-2222-4222-8222-222222222222",
      laneId: `verifier:${obligationId}`,
      obligationId,
      claimId: "claim-1",
      verifierId: "planloop.qemu.readonly.candidate.v1",
      verifierVersion: "1.1.0",
      verifierPolicyVersion: "readonly-candidate-v2",
      candidateContentDigest: candidate.candidateContentDigest,
      terminalProofDigest: "f".repeat(64),
      payloadDigest,
      eventStartedAt: "2099-01-01T00:00:00.000Z",
      eventCompletedAt: "2099-01-01T00:00:01.000Z",
      cloudAcceptedAt: "2099-01-01T00:00:02.000Z",
      readbackAt,
      sourceRef: "candidate-integrity:test",
      freshnessExpiresAt: "2099-01-01T00:10:00.000Z",
      applicability: "REUSABLE",
      applicabilityReasons: [],
      applicabilityDigest,
      attemptAttribution: "NOT_PROVEN",
    }],
  } as any;
  const goalDag = {
    schemaVersion: 1,
    state: "COMPILED",
    executionAuthority: "NONE",
    scope: {
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      membershipId: "membership-1",
      deviceId: ownerBinding.deviceId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      repositoryId: ownerBinding.repositoryId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      authorityRevision: ownerBinding.authorityRevision,
      jobId,
      executionRunId: admissionBinding().writerLease.executionRunId,
      writerLeaseId: admissionBinding().writerLease.leaseId,
      writerEpoch: admissionBinding().writerLease.epoch,
      writerFencingToken: admissionBinding().writerLease.fencingToken,
      terminalProofDigest: "f".repeat(64),
      candidateContentDigest: candidate.candidateContentDigest,
    },
    goalVersionDigest: baseOwnerContext.intent.continuationAuthority!.goalVersionDigest,
    semanticRevision: 2,
    readbackAt,
    sourceGraphDigest: "2".repeat(64),
    evidenceFreshUntil: "2099-01-01T00:10:00.000Z",
    sourceSnapshotDigest: "3".repeat(64),
    disposition: "ACCEPTANCE_PENDING",
    lanes: [
      { laneId: "readonly:claim-1", mode: "READONLY", status: "PASS", dependencies: [] },
      { laneId: "writer:goal", mode: "WRITER", status: "PASS", dependencies: ["readonly:claim-1"] },
    ],
    laneBlockers: {},
    blockers: [],
    evidenceReuseEliminations: [{
      obligationId,
      contractClaimId: "claim-1",
      persistedClaimId: "persisted-claim-1",
      evidenceItemId: evidenceId,
      evidenceDigest: payloadDigest,
      verificationId: "44444444-4444-4444-8444-444444444444",
      verificationDigest: "e".repeat(64),
      applicabilityDigest,
      applicabilityReasons: [],
    }],
  } as any;
  const ownerContext = {
    ...baseOwnerContext,
    readCandidateIntegrityRunEvidenceReadback: async () => ({
      state: "RECORDED",
      candidateIntegrityRunEvidenceReadbackV1: snapshot,
      postWriteGoalDagReevaluationV1: goalDag,
    }),
  } as TrustedDirectiveExecutionV2OwnerContext;
  const observed: { binding?: unknown; request?: unknown; releaseCount: number } = { releaseCount: 0 };
  const runtime = successfulDirectiveRuntime(observed);

  const result = await executeTrustedGoalDagContinuationV1({
    request: directiveV2,
    ownerContext,
    runtime,
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.equal(result.resumeDispositionV1, "PRIOR_TERMINAL_READONLY");
  assert.equal(result.state, "BLOCKED", "a terminal Job/Run readback does not synthesize Goal acceptance");
  assert.equal(result.proof, null);
  assert.equal(observed.binding, undefined, "terminal readback cannot start another Writer/Repair execution");
  assert.equal(observed.releaseCount, 0);
  assert.equal(result.continuation?.lanes.find(lane => lane.laneId === "writer:goal")?.status, "PASS");
  assert.equal(result.continuation?.lanes.find(lane => lane.laneId === `verifier:${obligationId}`)?.status, "PASS");
  assert.ok(result.continuation?.results.some(result => result.laneId === `verifier:${obligationId}`
    && result.reason === "CLOUD_VERIFIED_EVIDENCE_REUSE"));
  assert.ok(result.blockers.includes("PRIOR_TERMINAL_RUN_REEVALUATION_ONLY"));

  const transportOutput = new PassThrough();
  const transportChunks: Buffer[] = [];
  transportOutput.on("data", chunk => transportChunks.push(Buffer.from(chunk)));
  const observedTransport: { releaseCount: number } = { releaseCount: 0 };
  const transportSession = session(transportOutput, {
    runtime: successfulDirectiveRuntime(observedTransport),
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });
  await transportSession.value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await transportSession.value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
  const transportFrames = outputFrames(transportChunks);
  const priorTerminalEvent = transportFrames.find(frame => frame.messageType === "execution.event");
  assert.ok(priorTerminalEvent, `expected prior-terminal event; errors=${transportSession.errors.map(error => error.message).join("|")}; frames=${JSON.stringify(transportFrames)}`);
  assert.equal(priorTerminalEvent.status, "PAUSED");
  assert.equal((priorTerminalEvent.safeError as { retryable: boolean }).retryable, true);
  assert.equal(observedTransport.releaseCount, 0, "the retryable signal belongs to the prior-terminal read-only branch");
});

test("Cloud verifier reuse clears only the matching closeout lane and preserves unrelated blockers", () => {
  const authority = createAuthoritySatisfactionRecord({
    recordId: "authority-postwrite-reuse-1",
    goalId: "goal-postwrite-reuse-1",
    workspaceId: "workspace-postwrite-reuse-1",
    repositoryId: "repository-postwrite-reuse-1",
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
    authorityRevision: 1,
    approvedBy: "human-postwrite-reuse-1",
    approvalEvidenceRef: "approval-postwrite-reuse-1",
    approvedAt: "2026-01-01T00:00:00.000Z",
    validUntil: "2099-01-01T00:00:00.000Z",
    executionContextId: "run-postwrite-reuse-1",
  });
  const scope = ["runtimes/codex-companion"];
  const lanes = [
    { laneId: "readonly:claim-1", mode: "READONLY" as const, status: "PASS" as const, dependencies: [], scope, requiredCapabilities: ["LOCAL_REPO_READONLY"] as const },
    { laneId: "verifier:obligation-candidate-integrity", mode: "VERIFIER" as const, status: "BLOCKED" as const, dependencies: ["readonly:claim-1"], scope, requiredCapabilities: ["INDEPENDENT_VERIFIER"] as const },
    { laneId: "verifier:obligation-functional", mode: "VERIFIER" as const, status: "BLOCKED" as const, dependencies: ["readonly:claim-1"], scope, requiredCapabilities: ["INDEPENDENT_VERIFIER"] as const },
    { laneId: "writer:goal", mode: "WRITER" as const, status: "PASS" as const, dependencies: ["readonly:claim-1"], scope, requiredCapabilities: ["LOCAL_SOURCE_WRITE"] as const },
  ];
  const criteria = [
    { criterionId: "obligation-candidate-integrity", status: "PENDING" as const, required: true },
    { criterionId: "obligation-functional", status: "PENDING" as const, required: true },
  ];
  const coordinatorInput: ContinuationCoordinatorInput = {
    authority,
    request: {
      goalId: authority.goalId,
      workspaceId: authority.workspaceId,
      repositoryId: authority.repositoryId,
      scope,
      capabilities: authority.allowedCapabilities,
      authorityRevision: authority.authorityRevision,
    },
    operation: "NONE",
    lanes,
    criteria,
  };
  const evaluation = evaluateContinuation(coordinatorInput);
  const continuation: ContinuationRunResult = {
    before: evaluation,
    after: evaluation,
    lanes,
    results: [
      { laneId: "readonly:claim-1", status: "PASS" },
      { laneId: "writer:goal", status: "PASS" },
    ],
    checkpoint: null,
    turns: 1,
  };

  const reevaluated = reevaluateContinuationWithCloudVerifiedPostWriteReuseV1({
    continuation,
    coordinatorInput,
    obligationIds: new Set(["obligation-candidate-integrity"]),
  });
  assert.equal(reevaluated.lanes.find(lane => lane.laneId === "verifier:obligation-candidate-integrity")?.status, "PASS");
  assert.equal(reevaluated.lanes.find(lane => lane.laneId === "verifier:obligation-functional")?.status, "BLOCKED");
  assert.ok(reevaluated.results.some(result => result.laneId === "verifier:obligation-candidate-integrity"
    && result.reason === "CLOUD_VERIFIED_EVIDENCE_REUSE"));
  assert.ok(reevaluated.after.schedule.blockedLaneIds.includes("verifier:obligation-functional"));
  assert.notEqual(reevaluated.after.outcome, "CLOSE_GOAL");
});

test("candidate readback retry is transient-only, attempt-bounded, and request-deadline-bounded", async () => {
  let retryableAttempts = 0;
  const recovered = await readCandidateIntegrityReadbackWithRetryV1(async () => {
    retryableAttempts += 1;
    if (retryableAttempts < 3) throw Object.assign(new Error("OWNER_NOT_READY"), { code: "OWNER_NOT_READY" });
    return "fresh-readback";
  }, Date.now() + 2_000);
  assert.equal(recovered, "fresh-readback");
  assert.equal(retryableAttempts, 3);

  let staleAttempts = 0;
  const stale = await readCandidateIntegrityReadbackWithRetryV1(async () => {
    staleAttempts += 1;
    throw Object.assign(new Error("AUTHORITY_STALE"), { code: "AUTHORITY_STALE" });
  }, Date.now() + 2_000);
  assert.equal(stale, null);
  assert.equal(staleAttempts, 1, "stale authority must never be retried as transient");

  let expiredAttempts = 0;
  const expired = await readCandidateIntegrityReadbackWithRetryV1(async () => {
    expiredAttempts += 1;
    return "too-late";
  }, Date.now() - 1);
  assert.equal(expired, null);
  assert.equal(expiredAttempts, 0, "expired request windows cannot start another readback");
});

test("candidate readback arriving at the request deadline is discarded", async () => {
  let time = Date.parse("2099-01-01T00:01:00.000Z");
  const deadline = time + 1_000;
  const result = await readCandidateIntegrityReadbackWithRetryV1(async () => {
    time = deadline;
    return { state: "ABSENT" };
  }, deadline, () => time);
  assert.equal(result, null);
});

test("candidate readback that never settles cannot exceed the remaining observation budget", async () => {
  let attempts = 0;
  const started = Date.now();
  const result = await readCandidateIntegrityReadbackWithRetryV1(async () => {
    attempts += 1;
    return new Promise<string>(() => {});
  }, started + 25);
  assert.equal(result, null);
  assert.equal(attempts, 1);
  assert.ok(Date.now() - started < 2_000, "a stalled socket must not hold the caller indefinitely");
});

test("V2 closeout never reaches the Writer when preflight readback consumes the request window", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const closeout = { ...directiveV2, directive: "CONTINUE_CLOSEOUT", expiresAt: "2099-01-01T00:02:00.000Z" } as const;
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: "job-1",
  });
  let time = Date.parse("2099-01-01T00:01:00.000Z");
  let constructions = 0;
  const observed = { releaseCount: 0 };
  const { value, errors } = session(output, {
    runtime: undefined,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    now: () => time,
    createSourceMutationRuntime: () => {
      constructions += 1;
      return { ingress: successfulDirectiveRuntime(observed).ingress };
    },
    trustedDirectiveV2OwnerContext: async () => ({
      ...ownerContext,
      readCandidateIntegrityRunEvidenceReadback: async () => {
        time = Date.parse(closeout.expiresAt);
        return { state: "ABSENT", readbackAt: closeout.expiresAt };
      },
    }),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(errors.length, 0);
  assert.equal(constructions, 0);
  assert.equal(observed.releaseCount, 0);
  const [event] = outputFrames(chunks);
  assert.equal(event?.status, "PAUSED");
  assert.match(String(event?.summary), /CANDIDATE_INTEGRITY_TERMINAL_READBACK_UNAVAILABLE/u);
});

for (const consumeBudget of [false, true]) {
  test(`V2 terminal after dispatch expiry has bounded readonly callbacks (budget exhausted: ${consumeBudget})`, async () => {
    const observed = { releaseCount: 0 };
    let pmReads = 0;
    let candidateReads = 0;
    let elapsed = 0;
    const readNow = () => Date.parse(observed.releaseCount ? "2099-01-01T00:02:10.000Z" : "2099-01-01T00:01:00.000Z") + elapsed;
    const result = await executeTrustedGoalDagContinuationV1({
      request: { ...directiveV2, directive: "CONTINUE_CLOSEOUT", expiresAt: "2099-01-01T00:02:00.000Z", timeoutMs: 300_000 },
      runtime: successfulDirectiveRuntime(observed),
      readNow,
      ownerContext: {
        ...trustedDirectiveV2OwnerContext({ allowContinuationCapabilities: true, includeGoalDagInput: true, engineeringExecutionJobId: "job-1" }),
        readPmAcceptanceReadback: async () => {
          pmReads++;
          if (consumeBudget) elapsed = 30_000;
          return { state: "ABSENT", readbackAt: new Date(readNow()).toISOString() };
        },
        readCandidateIntegrityRunEvidenceReadback: async () => {
          candidateReads++;
          return { state: "ABSENT", readbackAt: new Date(readNow()).toISOString() };
        },
      },
    });
    assert.equal(observed.releaseCount, 1);
    assert.equal(pmReads, 1);
    assert.equal(candidateReads, consumeBudget ? 1 : 2);
    assert.equal(result.pmAcceptanceReadback?.state, consumeBudget ? "UNAVAILABLE" : "ABSENT");
    assert.equal(result.terminalReadbackConfirmedV1, undefined);
    assert.notEqual(result.continuation?.after.outcome, "CLOSE_GOAL");
  });
}

test("V2 lazy ingress receives the active renewal and reports a late terminal without reopening dispatch", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed = { releaseCount: 0 };
  const runtime = successfulDirectiveRuntime(observed);
  const original = runtime.ingress.run.bind(runtime.ingress);
  let updates = 0;
  let time = Date.parse("2099-01-01T00:01:00.000Z");
  let constructions = 0;
  const renewed = { ...lease, ownerId: ownerBinding.deviceId, expiresAt: "2099-01-01T00:20:00.000Z", renewBy: "2099-01-01T00:16:00.000Z" };
  const { value, errors } = session(output, {
    runtime: undefined,
    now: () => time,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    createSourceMutationRuntime: () => {
      constructions++;
      return { ingress: runtime.ingress };
    },
  });
  runtime.ingress.updateWriterLease = replacement => {
    assert.deepEqual(replacement, renewed);
    updates++;
    return true;
  };
  runtime.ingress.run = async (...args) => {
    await value.handleLine(JSON.stringify(renewed));
    await value.handleLine(JSON.stringify(renewed));
    time = Date.parse("2099-01-01T00:02:12.000Z");
    return original(...args);
  };
  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  const request = JSON.stringify({ ...directiveV2, expiresAt: "2099-01-01T00:02:00.000Z", timeoutMs: 300_000 });
  await value.handleLine(request);
  await value.handleLine(request);
  assert.deepEqual(errors, []);
  assert.equal(updates, 1);
  assert.equal(constructions, 1);
  assert.equal(observed.releaseCount, 1);
  const frames = outputFrames(chunks);
  assert.equal(frames.filter(frame => frame.messageType === "writer.lease.renewal.accepted").length, 2);
  const events = frames.filter(frame => frame.messageType === "execution.event");
  assert.equal(events.length, 2);
  assert.equal(parseExecutionEvent(events[0], time).status, "SUCCEEDED");
  assert.deepEqual(events[0], events[1]);
});

test("V2 closeout rechecks its request window after the runtime factory returns", async () => {
  const request = { ...directiveV2, directive: "CONTINUE_CLOSEOUT", expiresAt: "2099-01-01T00:02:00.000Z" } as const;
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: "job-1",
  });
  let time = Date.parse("2099-01-01T00:01:00.000Z");
  let constructions = 0;
  const observed = { releaseCount: 0 };
  await assert.rejects(executeTrustedGoalDagContinuationV1({
    request,
    ownerContext,
    readNow: () => time,
    createRuntime: async () => {
      constructions += 1;
      time = Date.parse(request.expiresAt);
      return { ingress: successfulDirectiveRuntime(observed).ingress };
    },
  }), /TRUSTED_DIRECTIVE_REQUEST_EXPIRED/u);
  assert.equal(constructions, 1);
  assert.equal(observed.releaseCount, 0);
});

test("ACC-2 progress readback binds the exact Cloud Job and malformed/mismatched observations stay NOT_PROVEN", async () => {
  const observations: Array<{
    scope: { jobId: string; executionRunId: string; goalId: string; repositoryId: string; authorityRevision: number };
    baselineSemanticRevision: number;
    attempt: Record<string, unknown>;
  }> = [];
  for (const kind of ["missing", "mismatched-attempt"] as const) {
    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const sourceRuntime = successfulDirectiveRuntime(observed);
    const ownerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      allowAutoRepair: true,
      includeGoalDagInput: true,
      reusableEvidenceAndPendingClaim: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "job-1",
      executionClass: "REPAIR",
      repairableClaimIds: ["persisted-claim-2"],
    });
    const continuation = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext,
      runtime: { ingress: sourceRuntime.ingress },
      now: Date.parse("2099-01-01T00:01:00.000Z"),
      readSemanticProgressObservationV1: async ({ scope, baselineSemanticRevision, attempt }) => {
        observations.push({ scope, baselineSemanticRevision, attempt: { ...attempt } });
        if (kind === "missing") return null;
        return {
          contractVersion: 1,
          attempt: { ...attempt, goalId: "00000000-0000-4000-8000-000000000099" },
          gains: Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key, {
            value: "NOT_PROVEN",
            sourceRefs: [],
            observedAt: attempt.completedAt,
          }])),
        };
      },
    });
    const shadow = continuation.continuation?.accelerationNoNewEvidenceV1;
    assert.equal(shadow?.mode, "SHADOW");
    assert.equal(shadow?.enforcement, "DISABLED");
    assert.equal(shadow?.executionControl, "NONE");
    assert.ok(shadow && shadow.observations.length > 0);
    assert.ok(shadow.observations.every(observation => observation.informationGain === "NOT_PROVEN"));
    const expectedReasons = kind === "missing"
      ? ["OBSERVATION_INVALID"]
      : ["OBSERVATION_INVALID", "ATTEMPT_MISMATCH"];
    assert.ok(shadow.observations.some(observation => observation.reasonCodes.some(reason =>
      expectedReasons.includes(reason))),
    JSON.stringify({ kind, reasons: shadow.observations.map(observation => observation.reasonCodes) }));
  }
  assert.ok(observations.length > 0);
  assert.ok(observations.every(readback => readback.scope.jobId === "job-1"));
  assert.ok(observations.every(readback => readback.scope.executionRunId === lease.executionRunId));
  assert.ok(observations.every(readback => readback.scope.goalId === ownerBinding.goalId));
  assert.ok(observations.every(readback => readback.scope.repositoryId === ownerBinding.repositoryId));
  assert.ok(observations.every(readback => readback.scope.authorityRevision === ownerBinding.authorityRevision));
  assert.ok(observations.every(readback => readback.baselineSemanticRevision === 0));
  assert.ok(observations.every(readback => typeof readback.attempt.strategyId === "string" && /^acc2-v1-[a-f0-9]{64}$/u.test(readback.attempt.strategyId)));
});

async function assertCandidateArtifactProgress(
  scenario: "compiled" | "dag-unavailable" | "receipt-before-absence" | "other-terminal",
  verifierCase?: "exact" | "wrong-job" | "wrong-run" | "wrong-candidate" | "wrong-goal-digest" | "expired" | "unsupported" | "poll-absent" | "poll-timeout",
) {
  const candidate = candidateSnapshot();
  const candidateBytesRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-acc2-candidate-artifact-")));
  const candidateBytesSink = new CandidateBytesEscrowSinkV1(candidateBytesRoot);
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed, { candidateSnapshot: candidate, changedPaths: candidate.changedPaths });
  let writerCloudReads = 0;
  try {
    const ownerContextBase = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      candidateIntegrityVerifier: verifierCase !== undefined && verifierCase !== "unsupported",
      engineeringExecutionJobId: candidate.jobId,
    });
    const obligationId = "obligation-1";
    const claimId = "claim-1";
    const evidenceId = randomUUID();
    const evidenceDigest = "b".repeat(64);
    const applicabilityDigest = "c".repeat(64);
    const cloudReadbackAt = "2099-01-01T00:01:05.000Z";
    const candidateEvidence = {
      evidenceId,
      requestId: randomUUID(),
      laneId: `verifier:${obligationId}`,
      obligationId,
      claimId,
      verifierId: "planloop.qemu.readonly.candidate.v1",
      verifierVersion: "1.1.0",
      verifierPolicyVersion: "readonly-candidate-v2",
      candidateContentDigest: candidate.candidateContentDigest,
      terminalProofDigest: (scenario === "other-terminal" ? "a" : "e").repeat(64),
      payloadDigest: evidenceDigest,
      eventStartedAt: scenario === "receipt-before-absence" ? "2099-01-01T00:00:57.000Z" : "2099-01-01T00:01:01.000Z",
      eventCompletedAt: scenario === "receipt-before-absence" ? "2099-01-01T00:00:58.000Z" : "2099-01-01T00:01:02.000Z",
      cloudAcceptedAt: scenario === "receipt-before-absence" ? "2099-01-01T00:00:59.000Z" : "2099-01-01T00:01:03.000Z",
      readbackAt: "2099-01-01T00:01:04.000Z",
      sourceRef: `CandidateIntegrityProof:${evidenceDigest}`,
      freshnessExpiresAt: "2099-01-01T00:10:00.000Z",
      applicability: "REUSABLE",
      applicabilityReasons: [],
      applicabilityDigest,
      attemptAttribution: "NOT_PROVEN",
    } as const;
    const candidateIntegrityRunEvidenceReadbackV1 = {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: {
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryId: ownerBinding.repositoryId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        jobId: candidate.jobId,
        executionRunId: lease.executionRunId,
      },
      readbackAt: cloudReadbackAt,
      sourceSnapshotDigest: "d".repeat(64),
      candidateIntegrityEvidenceCount: 1,
      matchingRunEvidenceCount: 1,
      producerCompletion: "NOT_PROVEN",
      attemptAttribution: "NOT_PROVEN",
      evidence: [candidateEvidence],
    } as const;
    const postWriteGoalDagReevaluationV1 = {
      schemaVersion: 1,
      state: "COMPILED",
      executionAuthority: "NONE",
      scope: {
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        membershipId: "00000000-0000-4000-8000-000000000013",
        deviceId: ownerBinding.deviceId,
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryId: ownerBinding.repositoryId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        jobId: candidate.jobId,
        executionRunId: lease.executionRunId,
        writerLeaseId: lease.leaseId,
        writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken,
        terminalProofDigest: "e".repeat(64),
        candidateContentDigest: candidate.candidateContentDigest,
      },
      goalVersionDigest: ownerContextBase.intent.continuationAuthority!.goalVersionDigest,
      semanticRevision: 2,
      readbackAt: cloudReadbackAt,
      sourceGraphDigest: "2".repeat(64),
      evidenceFreshUntil: "2099-01-01T00:10:00.000Z",
      sourceSnapshotDigest: "3".repeat(64),
      disposition: "ACCEPTANCE_PENDING",
      lanes: [
        { laneId: "readonly:claim-1", mode: "READONLY", status: "PASS", dependencies: [] },
        { laneId: "writer:goal", mode: "WRITER", status: "PASS", dependencies: ["readonly:claim-1"] },
      ],
      laneBlockers: {},
      blockers: [],
      evidenceReuseEliminations: [{
        obligationId,
        contractClaimId: claimId,
        persistedClaimId: "persisted-claim-1",
        evidenceItemId: evidenceId,
        evidenceDigest,
        verificationId: randomUUID(),
        verificationDigest: "f".repeat(64),
        applicabilityDigest,
        applicabilityReasons: [],
      }],
    } as const;
    let candidateReadbackCount = 0;
    let verifierCalls = 0;
    const fixedNow = Date.parse("2099-01-01T00:01:00.000Z");
    let consumptionNow = fixedNow;
    const verifierReadback = () => ({
      state: "RECORDED" as const,
      candidateIntegrityRunEvidenceReadbackV1: {
        ...candidateIntegrityRunEvidenceReadbackV1,
        scope: {
          ...candidateIntegrityRunEvidenceReadbackV1.scope,
          ...(verifierCase === "wrong-job" ? { jobId: "other-job" } : {}),
          ...(verifierCase === "wrong-run" ? { executionRunId: "other-run" } : {}),
        },
        evidence: [{ ...candidateEvidence,
          ...(verifierCase === "wrong-candidate" ? { candidateContentDigest: "9".repeat(64) } : {}),
          ...(verifierCase === "expired" ? { freshnessExpiresAt: new Date(consumptionNow).toISOString() } : {}),
        }],
      },
      postWriteGoalDagReevaluationV1: verifierCase === "wrong-goal-digest"
        ? { ...postWriteGoalDagReevaluationV1, goalVersionDigest: "9".repeat(64) }
        : postWriteGoalDagReevaluationV1,
    });
    const ownerContext: TrustedDirectiveExecutionV2OwnerContext = {
      ...ownerContextBase,
      onCandidateBytesSnapshot: snapshot => candidateBytesSink.persist(snapshot),
      ...(verifierCase === undefined ? {} : { verifyCandidateIntegrity: async () => {
        verifierCalls += 1;
        assert.equal(observed.releaseCount, 1, "verification follows the completed Writer");
        if (verifierCase === "poll-absent") return { state: "ABSENT" as const, readbackAt: "2099-01-01T00:01:01.000Z" };
        if (verifierCase === "poll-timeout") throw new OwnerCapabilitySocketClientError("REQUEST_TIMEOUT");
        // Leave just 1 ms in the observation budget for the expired receipt
        // case, so bounded readonly polling can finish without a long wait.
        if (verifierCase === "expired") consumptionNow = fixedNow + 29_999;
        return verifierReadback();
      } }),
      readCandidateIntegrityRunEvidenceReadback: async () => {
        candidateReadbackCount += 1;
        if (verifierCase === "expired" && candidateReadbackCount > 1) return verifierReadback();
        return candidateReadbackCount === 1 || (verifierCase !== undefined && verifierCase !== "poll-absent" && verifierCase !== "poll-timeout")
          ? { state: "ABSENT", readbackAt: "2099-01-01T00:01:00.000Z" }
          : {
            state: "RECORDED",
            candidateIntegrityRunEvidenceReadbackV1,
            postWriteGoalDagReevaluationV1: scenario === "compiled" ? postWriteGoalDagReevaluationV1 : {
              ...postWriteGoalDagReevaluationV1,
              state: "NOT_PROVEN",
              semanticRevision: null,
              sourceGraphDigest: null,
              evidenceFreshUntil: null,
              sourceSnapshotDigest: null,
              disposition: "NOT_PROVEN",
              lanes: [],
              blockers: ["GOAL_DAG_REEVALUATION_NOT_PROVEN"],
              evidenceReuseEliminations: [],
            },
          };
      },
    };
    const result = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext,
      runtime: { ingress: sourceRuntime.ingress },
      readNow: () => consumptionNow,
      readSemanticProgressObservationV1: async ({ attempt }) => {
        if (attempt.laneId === "writer:goal") writerCloudReads += 1;
        return null;
      },
    });
    const writerObservation = result.continuation?.accelerationNoNewEvidenceV1?.observations
      .find(observation => observation.attempt.laneId === "writer:goal");
    assert.ok(writerObservation, "the completed exact Writer attempt is observed");
    assert.equal(writerObservation.informationGain, "PRESENT");
    assert.equal(writerObservation.observation?.gains.NEW_ARTIFACT.value, true);
    assert.deepEqual(writerObservation.observation?.gains.NEW_ARTIFACT.sourceRefs, [`candidate-content-${candidate.candidateContentDigest}`]);
    const polled = verifierCase === "poll-absent" || verifierCase === "poll-timeout";
    const receiptIsNew = verifierCase === "exact" || polled || (verifierCase === undefined && (scenario === "compiled" || scenario === "dag-unavailable"));
    const stateChanged = verifierCase === "exact" || polled || (verifierCase === undefined && scenario === "compiled");
    assert.equal(writerObservation.observation?.gains.NEW_EVIDENCE.value, receiptIsNew ? true : "NOT_PROVEN");
    assert.deepEqual(writerObservation.observation?.gains.NEW_EVIDENCE.sourceRefs,
      receiptIsNew ? [`candidate-integrity-evidence-${evidenceId}-${evidenceDigest}`] : []);
    assert.equal(writerObservation.observation?.gains.NEW_STATE.value, stateChanged ? true : "NOT_PROVEN");
    assert.deepEqual(writerObservation.observation?.gains.NEW_STATE.sourceRefs,
      stateChanged ? [`post-write-goal-dag-${"3".repeat(64)}`] : []);
    for (const key of INFORMATION_GAIN_KEYS_V1.filter(key => key !== "NEW_ARTIFACT" && key !== "NEW_EVIDENCE" && key !== "NEW_STATE")) {
      assert.equal(writerObservation.observation?.gains[key].value, "NOT_PROVEN", key);
    }
    assert.equal(writerCloudReads, 0, "the exact local terminal artifact source avoids an unnecessary Cloud read for this attempt");
    if (verifierCase !== undefined) {
      assert.equal(verifierCalls, verifierCase === "unsupported" ? 0 : 1, "only the typed candidate verifier may be requested once");
      assert.equal(result.continuation?.lanes.find(lane => lane.laneId === `verifier:${obligationId}`)?.status === "PASS", verifierCase === "exact" || polled);
      if (polled) assert.equal(candidateReadbackCount, 2, "one preflight and one fresh readonly poll after scheduling");
    } else {
      assert.equal(candidateReadbackCount, 2, "the new gain requires an absent preflight followed by exact same-Run Cloud verifier evidence");
      assert.equal(result.continuation?.lanes.find(lane => lane.laneId === `verifier:${obligationId}`)?.status === "PASS", stateChanged);
    }
    assert.equal(observed.releaseCount, 1);
    assert.equal(result.continuation?.accelerationNoNewEvidenceV1?.enforcement, "DISABLED");
    assert.equal(result.continuation?.accelerationNoNewEvidenceV1?.executionControl, "NONE");
  } finally {
    rmSync(candidateBytesRoot, { recursive: true, force: true });
  }
}

for (const scenario of ["compiled", "dag-unavailable", "receipt-before-absence", "other-terminal"] as const) {
  test(`ACC-2 attributes a persisted changed candidate artifact only to its exact completed mutation attempt (${scenario})`,
    () => assertCandidateArtifactProgress(scenario));
}

for (const verifierCase of ["exact", "wrong-job", "wrong-run", "wrong-candidate", "wrong-goal-digest", "expired", "unsupported", "poll-absent", "poll-timeout"] as const) {
  test(`explicit Candidate Integrity verification accepts only the exact Cloud receipt (${verifierCase})`,
    () => assertCandidateArtifactProgress("compiled", verifierCase));
}

test("ACC-2 reports the exact completed Writer without a redundant semantic read", async () => {
  const candidate = candidateSnapshot();
  const candidateBytesRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-acc2-attempt-history-")));
  try {
    const sink = new CandidateBytesEscrowSinkV1(candidateBytesRoot);
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed = { releaseCount: 0 };
    const managedRuntime = successfulDirectiveRuntime(observed, {
      candidateSnapshot: candidate,
      changedPaths: candidate.changedPaths,
    });
    const base = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: candidate.jobId,
      semanticRevision: 7,
    });
    const ownerContext: TrustedDirectiveExecutionV2OwnerContext = {
      ...base,
      onCandidateBytesSnapshot: value => sink.persist(value),
    };
    const { value, errors } = session(output, {
      runtime: undefined,
      authority,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      localCapabilities: v2LocalCapabilities(),
      sourceMutationRuntime: { ingress: managedRuntime.ingress },
      trustedDirectiveV2OwnerContext: async () => ownerContext,
    });
    await value.handleLine(JSON.stringify(v2PeerCapabilitiesWithSemanticProgress()));
    const closeout = value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
    await answerProgressReadsUntilCloseoutSettles(chunks, line => value.handleLine(line), closeout);

    const frames = outputFrames(chunks);
    const isWriterAttempt = (frame: Record<string, unknown>) =>
      (frame.attempt as { laneId?: string } | undefined)?.laneId === "writer:goal";
    const reports = frames.filter(frame => frame.messageType === "semantic.progress.attempt.report.request" && isWriterAttempt(frame));
    assert.equal(reports.length, 1);
    const report = reports[0]!;
    assert.equal(report.baselineSemanticRevision, 7);
    assert.equal((report.scope as Record<string, unknown>).jobId, candidate.jobId);
    assert.equal((report.scope as Record<string, unknown>).executionRunId, lease.executionRunId);
    assert.equal((report.attempt as Record<string, unknown>).authorityRevision, ownerBinding.authorityRevision);
    assert.equal(frames.some(frame => frame.messageType === "semantic.progress.read.request" && isWriterAttempt(frame)), false);
    assert.equal(errors.length, 0);
    assert.equal(observed.releaseCount, 1);
  } finally {
    rmSync(candidateBytesRoot, { recursive: true, force: true });
  }
});

test("ACC-2 read sidecar is optional for peers without the negotiated feature", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    allowAutoRepair: true,
    includeGoalDagInput: true,
    includeExecutableVerifierBinding: true,
    reusableEvidenceAndPendingClaim: true,
    engineeringExecutionJobId: "00000000-0000-4000-8000-000000000099",
    executionClass: "REPAIR",
    repairableClaimIds: ["persisted-claim-2"],
  });
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });
  const legacyPeer = v2PeerCapabilities();
  await value.handleLine(JSON.stringify(legacyPeer));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
  const frames = outputFrames(chunks);
  assert.equal(frames.some(frame => frame.messageType === "semantic.progress.read.request"), false);
  assert.equal(observed.releaseCount, 1);
  assert.equal(errors.length, 0);
});

for (const scenario of ["prior run", "different baseline", "different binding revision", "oversize page"] as const) {
  test(`ACC-2 Desktop history across stdio stays scoped and observational (${scenario})`, async () => {
    const observed = { releaseCount: 0 };
    const ownerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      reusableEvidenceAndPendingClaim: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "abababab-abab-4bab-8bab-abababababab",
      semanticRevision: 7,
    });
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const { value, errors } = session(output, {
      runtime: undefined,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      localCapabilities: v2LocalCapabilities(),
      sourceMutationRuntime: { ingress: successfulDirectiveRuntime(observed).ingress },
      trustedDirectiveV2OwnerContext: async () => ownerContext,
    });
    await value.handleLine(JSON.stringify(v2PeerCapabilitiesWithSemanticProgress()));
    const closeout = value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
    const request = await waitForOutputMessage(chunks, "semantic.progress.read.request");
    const priorAttempt = {
      ...request.attempt as Record<string, unknown> & { completedAt: string },
      executionRunId: "44444444-4444-4444-8444-444444444444",
      authorityRevision: scenario === "different binding revision" ? authority.authorityRevision - 1 : authority.authorityRevision,
    };
    const reports = Array.from({ length: scenario === "oversize page" ? 65 : 1 }, (_, index) => ({
      reportId: randomUUID(),
      sequence: index + 2,
      reportDigest: createHash("sha256").update(String(index)).digest("hex"),
      acceptedAt: priorAttempt.completedAt,
      jobId: "55555555-5555-4555-8555-555555555555",
      attempt: priorAttempt,
    }));
    // The same Cloud page may arrive for several concurrent reads.
    await answerProgressReadsUntilCloseoutSettles(chunks, async line => {
      const response = JSON.parse(line);
      const progress = response.sharedGoalProgressV1;
      if (scenario === "different baseline") progress.baselineSemanticRevision -= 1;
      progress.reportedAttemptHistoryV1 = {
        contractVersion: 1,
        source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
        attemptAttribution: "NOT_PROVEN",
        observedThrough: priorAttempt.completedAt,
        reports,
        hasMore: true,
        nextBeforeSequence: reports[0]!.sequence,
      };
      await value.handleLine(JSON.stringify(response));
    }, closeout);

    assert.deepEqual(errors, []);
    assert.equal(observed.releaseCount, 1);
    const event = outputFrames(chunks).find(frame => frame.messageType === "execution.event");
    assert.equal(event?.status, "PAUSED");
    assert.match(String(event?.summary), /ACC2_SHADOW_V1 attempts=[1-9]\d* present=0 none=0 not_proven=[1-9]\d* would_block_strategies=0/u);
    assert.match(String(event?.summary), scenario === "prior run"
      ? /reported_attempts=1 reported_strategies=1 history_more=1/u
      : /reported_attempts=0 reported_strategies=0 history_more=0/u);
    assert.match(String(event?.summary), /history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED/u);
  });
}

test("ACC-2 refuses owner progress reads when Cloud source readback Run mismatches admission", async () => {
  const observed: { binding?: unknown; request?: unknown; releaseCount: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    allowAutoRepair: true,
    includeGoalDagInput: true,
    reusableEvidenceAndPendingClaim: true,
    includeExecutableVerifierBinding: true,
    engineeringExecutionJobId: "00000000-0000-4000-8000-000000000099",
    sourceExecutionRunId: "different-source-run",
    executionClass: "REPAIR",
    repairableClaimIds: ["persisted-claim-2"],
  });
  let sourceReads = 0;
  await assert.rejects(
    executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext,
      runtime: { ingress: sourceRuntime.ingress },
      readSemanticProgressObservationV1: async () => { sourceReads += 1; return null; },
      now: Date.parse("2099-01-01T00:01:00.000Z"),
    }),
    /TRUSTED_CONTINUATION_DAG_READBACK_NOT_PROVEN/u,
  );
  assert.equal(sourceReads, 0);
  assert.equal(observed.releaseCount, 0);
});

test("V2 closeout executes an exact READY repair lane through the existing scoped Codex executor", async () => {
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    allowAutoRepair: true,
    includeGoalDagInput: true,
    reusableEvidenceAndPendingClaim: true,
    includeExecutableVerifierBinding: true,
    engineeringExecutionJobId: "00000000-0000-4000-8000-000000000099",
    executionClass: "REPAIR",
    repairableClaimIds: ["persisted-claim-2"],
  });
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilitiesWithSemanticProgress()));
  const closeoutWork = value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
  const progressRequest = await waitForOutputMessage(chunks, "semantic.progress.read.request");
  const dagEnvelope = ownerContext.intent.continuationAuthority?.goalDagCompilerInput;
  assert.ok(dagEnvelope);
  const compilerInput = JSON.parse(Buffer.from(dagEnvelope.payloadBase64, "base64").toString("utf8")) as {
    coverageIdentity: { semanticRevision: number };
    sourceReadbackV1: { executionJobId: string };
  };
  assert.deepEqual(Object.keys(progressRequest).sort(), [
    "attempt", "baselineSemanticRevision", "contractVersion", "messageType", "requestId", "scope",
  ]);
  assert.equal(progressRequest.contractVersion, 1);
  assert.equal(progressRequest.messageType, "semantic.progress.read.request");
  const scope = progressRequest.scope as Record<string, unknown>;
  assert.deepEqual(Object.keys(scope).sort(), [
    "authorityRevision", "deviceId", "executionRunId", "goalId", "goalVersionDigest", "goalVersionId",
    "jobId", "organizationId", "repositoryBindingId", "repositoryId", "sessionId", "workspaceId",
  ]);
  assert.equal(scope.organizationId, ownerBinding.organizationId);
  assert.equal(scope.workspaceId, ownerBinding.workspaceId);
  assert.equal(scope.sessionId, ownerBinding.sessionId);
  assert.equal(scope.deviceId, ownerBinding.deviceId);
  assert.equal(scope.goalId, ownerBinding.goalId);
  assert.equal(scope.goalVersionId, ownerBinding.goalVersionId);
  assert.equal(scope.goalVersionDigest, ownerContext.intent.continuationAuthority?.goalVersionDigest);
  assert.equal(scope.repositoryId, ownerBinding.repositoryId);
  assert.equal(scope.repositoryBindingId, ownerBinding.goalRepoBindingId);
  assert.equal(scope.jobId, compilerInput.sourceReadbackV1.executionJobId);
  assert.equal(scope.executionRunId, lease.executionRunId);
  assert.equal(scope.authorityRevision, ownerBinding.authorityRevision);
  assert.equal(progressRequest.baselineSemanticRevision, compilerInput.coverageIdentity.semanticRevision);
  assert.equal(typeof progressRequest.requestId, "string");
  const attempt = progressRequest.attempt as Record<string, unknown>;
  assert.equal(attempt.goalId, ownerBinding.goalId);
  assert.equal(attempt.repositoryId, ownerBinding.repositoryId);
  assert.equal(attempt.executionRunId, lease.executionRunId);
  assert.ok(typeof attempt.strategyId === "string" && /^acc2-v1-[a-f0-9]{64}$/u.test(attempt.strategyId));
  // Answer every concurrent lane read. This also proves responses stay
  // out-of-band while the single WriterLease lane remains serialized.
  await answerProgressReadsUntilCloseoutSettles(
    chunks,
    line => value.handleLine(line),
    closeoutWork,
  );

  assert.equal(errors.length, 0, errors.map(error => error.message).join(" | "));
  assert.equal(observed.releaseCount, 1, "the existing WriterLease scoped executor performs the authorized repair turn");
  assert.equal((observed.binding as { execution: { executionRunId: string } }).execution.executionRunId, lease.executionRunId);
  assert.equal((observed.binding as { execution: { leaseId: string } }).execution.leaseId, lease.leaseId);
  assert.deepEqual((observed.binding as { writerLeaseScope: { allowedRelativePaths: string[] } }).writerLeaseScope.allowedRelativePaths, lease.allowedRelativePaths);
  const event = outputFrames(chunks).reverse().find(frame => frame.eventType === "PROGRESS") as ExecutionEventEnvelope | undefined;
  assert.ok(event);
  assert.ok(event.safeError);
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /authorized Repair lane finished/u);
  assert.match(event.summary, /Goal acceptance is still pending/u);
  assert.match(event.summary, /ACC2_SHADOW_V1 .*control=NONE enforcement=DISABLED/u,
    "the bounded ACC-2 observation reaches Desktop without gaining execution control");
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
});

test("V2 closeout does not execute a repairable claim without current AUTO_REPAIR capability", async () => {
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    reusableEvidenceAndPendingClaim: true,
    engineeringExecutionJobId: "job-1",
    executionClass: "REPAIR",
    repairableClaimIds: ["persisted-claim-2"],
  });
  const result = await executeTrustedGoalDagContinuationV1({
    request: directiveV2,
    ownerContext,
    runtime: { ingress: sourceRuntime.ingress },
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.equal(result.state, "BLOCKED");
  assert.equal(observed.releaseCount, 0, "a repairable claim is not enough without the current AUTO_REPAIR capability");
  assert.ok(result.blockers.includes("repair:goal"));
});

test("V2 closeout does not execute a claim the Cloud DAG has not marked repairable", async () => {
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    allowAutoRepair: true,
    includeGoalDagInput: true,
    reusableEvidenceAndPendingClaim: true,
    engineeringExecutionJobId: "job-1",
    executionClass: "REPAIR",
    repairableClaimIds: [],
  });
  const result = await executeTrustedGoalDagContinuationV1({
    request: directiveV2,
    ownerContext,
    runtime: { ingress: sourceRuntime.ingress },
    now: Date.parse("2099-01-01T00:01:00.000Z"),
  });

  assert.equal(result.state, "BLOCKED");
  assert.equal(observed.releaseCount, 0, "AUTO_REPAIR capability cannot substitute for Cloud-proven repairability");
  assert.ok(result.blockers.includes("repair:goal"));
});

test("V2 CONTINUE_CLOSEOUT runs Writer after READONLY and keeps post-write Verifier pending", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const candidate = candidateSnapshot();
  const jobId = candidate.jobId;
  const candidateBytesRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-candidate-readback-")));
  const candidateBytesSink = new CandidateBytesEscrowSinkV1(candidateBytesRoot);
  const sourceRuntime = successfulDirectiveRuntime(observed, { candidateSnapshot: candidate });
  let candidateReadbackAttempts = 0;
  const pmAcceptanceReadback: ExecutionOwnerV2PmAcceptanceReadbackV1 = {
    state: "RECORDED",
    readbackAt: "2099-01-01T00:01:00.000Z",
    acceptance: {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      goalId: ownerBinding.goalId,
      jobId,
      goalVersionId: ownerBinding.goalVersionId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      repositoryId: ownerBinding.repositoryId,
      deviceId: ownerBinding.deviceId,
      executionRunId: admissionBinding().writerLease.executionRunId,
      terminalProofDigest: "9".repeat(64),
      reviewedCandidate: {
        custodyRevision: 1,
        baselineCommit: lease.expectedHead,
        candidateContentDigest: candidate.candidateContentDigest,
        diffSha256: "8".repeat(64),
        changedPathsDigest: "7".repeat(64),
      },
      decision: "ACCEPTED_WITH_DECLARED_LIMITS",
      acceptedClaimCeiling: "FRESH_REPO_EVIDENCE",
      decisionDigest: "6".repeat(64),
      auditEventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      decidedAt: "2099-01-01T00:00:30.000Z",
      verifierId: "planloop.test.readonly.v1",
      verifierVersion: "1.0.0",
      evidenceDigest: "5".repeat(64),
    },
  };
  const ownerContext: TrustedDirectiveExecutionV2OwnerContext = {
    ...trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      engineeringExecutionJobId: jobId,
    }),
    onCandidateBytesSnapshot: snapshot => candidateBytesSink.persist(snapshot),
    readPmAcceptanceReadback: async () => pmAcceptanceReadback,
    readCandidateIntegrityRunEvidenceReadback: async () => {
      candidateReadbackAttempts += 1;
      const readbackAt = candidateReadbackAttempts >= 4
        ? "2099-01-01T00:01:02.000Z"
        : "2099-01-01T00:01:00.000Z";
      if (candidateReadbackAttempts === 1) {
        return { state: "ABSENT", readbackAt };
      }
      if (candidateReadbackAttempts === 2) {
        throw Object.assign(new Error("OWNER_NOT_READY"), { code: "OWNER_NOT_READY" });
      }
      return {
        state: "RECORDED",
        candidateIntegrityRunEvidenceReadbackV1: {
        schemaVersion: 1,
        state: "PROVEN_COMPLETE",
        scope: {
          organizationId: ownerBinding.organizationId,
          workspaceId: ownerBinding.workspaceId,
          sessionId: ownerBinding.sessionId,
          goalId: ownerBinding.goalId,
          goalVersionId: ownerBinding.goalVersionId,
          repositoryId: ownerBinding.repositoryId,
          repositoryBindingId: ownerBinding.goalRepoBindingId,
          authorityRevision: ownerBinding.authorityRevision,
          jobId,
          executionRunId: admissionBinding().writerLease.executionRunId,
        },
        readbackAt,
        sourceSnapshotDigest: "f".repeat(64),
        candidateIntegrityEvidenceCount: 0,
        matchingRunEvidenceCount: 0,
        producerCompletion: "NOT_PROVEN",
        attemptAttribution: "NOT_PROVEN",
        evidence: [],
      },
      postWriteGoalDagReevaluationV1: {
        schemaVersion: 1,
        state: "NOT_PROVEN",
        executionAuthority: "NONE",
        scope: {
          organizationId: ownerBinding.organizationId,
          workspaceId: ownerBinding.workspaceId,
          sessionId: ownerBinding.sessionId,
          membershipId: "00000000-0000-4000-8000-000000000014",
          deviceId: ownerBinding.deviceId,
          goalId: ownerBinding.goalId,
          goalVersionId: ownerBinding.goalVersionId,
          repositoryId: ownerBinding.repositoryId,
          repositoryBindingId: ownerBinding.goalRepoBindingId,
          authorityRevision: ownerBinding.authorityRevision,
          jobId,
          executionRunId: admissionBinding().writerLease.executionRunId,
          writerLeaseId: admissionBinding().writerLease.leaseId,
          writerEpoch: admissionBinding().writerLease.epoch,
          writerFencingToken: admissionBinding().writerLease.fencingToken,
          terminalProofDigest: "b".repeat(64),
          candidateContentDigest: candidate.candidateContentDigest,
        },
        goalVersionDigest: "d".repeat(64),
        semanticRevision: null,
        readbackAt,
        sourceGraphDigest: null,
        evidenceFreshUntil: null,
        sourceSnapshotDigest: null,
        disposition: "NOT_PROVEN",
        lanes: [],
        laneBlockers: {},
        blockers: [],
        evidenceReuseEliminations: [],
      },
      };
    },
  };
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  const closeout = { ...directiveV2, directive: "CONTINUE_CLOSEOUT" } as const;
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(errors.length, 0, errors.map(error => error.message).join(" | "));
  assert.equal(observed.releaseCount, 1, "the Writer starts after READONLY even while a post-write Verifier has no runner");
  const firstEvent = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line))[0];
  assert.equal(firstEvent.messageType, "execution.event");
  assert.equal(firstEvent.eventType, "PROGRESS");
  assert.equal(firstEvent.status, "PAUSED", JSON.stringify(firstEvent));
  assert.equal(firstEvent.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(firstEvent.summary, /Goal acceptance is still pending/u);
  assert.match(firstEvent.summary, /PM acceptance aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa is recorded as ACCEPTED_WITH_DECLARED_LIMITS through FRESH_REPO_EVIDENCE/u);
  assert.match(firstEvent.summary, /decision [0-9a-f]{64}/u);
  assert.equal(candidateReadbackAttempts, 3, "the exact terminal Run is read before Writer; its post-write readback retries transient owner-not-ready once");
  assert.ok(firstEvent.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(firstEvent.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
  assert.ok(firstEvent.evidenceRefs.includes(`candidate-integrity-run-snapshot-${"f".repeat(64)}`));
  assert.ok(firstEvent.evidenceRefs.some((reference: string) => reference.startsWith("pm-acceptance-readback-")));

  await value.handleLine(JSON.stringify({
    ...closeout,
    messageId: "message-v2-closeout-resume",
    correlationId: "correlation-v2-closeout-resume",
    idempotencyKey: "request-v2-closeout-resume",
    issuedAt: "2099-01-01T00:01:01.000Z",
    expiresAt: "2099-01-01T00:06:01.000Z",
  }));
  assert.equal(observed.releaseCount, 1, "the Cloud terminal readback prevents a second Writer on the same Job/Run");
  assert.equal(candidateReadbackAttempts, 4, "a fresh continuation request reads the exact terminal Job/Run before re-evaluating closeout");
  const resumedEvents = Buffer.concat(chunks).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(resumedEvents.length, 2);
  assert.equal(resumedEvents[1].status, "PAUSED", `errors=${errors.map(error => error.message).join(" | ")} event=${JSON.stringify(resumedEvents[1])}`);
  assert.equal(resumedEvents[1].safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(resumedEvents[1].safeError.retryable, false, "an incomplete Goal-DAG terminal readback must not authorize another reevaluation");
  assert.match(resumedEvents[1].summary, /terminal Job\/Run readback is incomplete/u);
  rmSync(candidateBytesRoot, { recursive: true, force: true });
});

test("V2 closeout persists a private same-Job/Run checkpoint when independent verification remains pending", async () => {
  const checkpointRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-continuation-checkpoint-root-")));
  try {
    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number; turnInput?: Array<Record<string, unknown>> } = { releaseCount: 0 };
    const sourceRuntime = successfulDirectiveRuntime(observed);
    const ownerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "job-1",
    });
    const result = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext,
      runtime: { ingress: sourceRuntime.ingress },
      continuationCheckpointRoot: checkpointRoot,
      now: Date.parse("2099-01-01T00:01:00.000Z"),
    });

    assert.equal(observed.releaseCount, 1);
    assert.equal(result.state, "EXECUTED");
    assert.ok(result.blockers.some(blocker => blocker.startsWith("VERIFIER_LANE_RUNNER_UNAVAILABLE:")));
    const turnText = String(observed.turnInput?.[0]?.text ?? "");
    const contextStart = turnText.indexOf("--- PlanLoop Goal Progress Context V1 (read-only data; no execution authority) ---");
    const contextBodyStart = turnText.indexOf("\n{", contextStart) + 1;
    const contextEnd = turnText.indexOf("\n--- End PlanLoop Goal Progress Context V1 ---", contextBodyStart);
    assert.ok(contextStart >= 0 && contextBodyStart > 0 && contextEnd > contextBodyStart, turnText);
    const progressContext = JSON.parse(turnText.slice(contextBodyStart, contextEnd)) as {
      contractVersion: number;
      sourceCompilerInputDigest: string;
      bodyDigest: string;
      body: {
        identity: { jobId: string; executionRunId: string; repositoryBindingId: string };
        coverage: { unresolvedRequiredClaimIds: string[] };
        lanes: Array<{ laneId: string; status: string; scope?: unknown }>;
      };
    };
    assert.equal(progressContext.contractVersion, 1);
    assert.equal(progressContext.sourceCompilerInputDigest, ownerContext.intent.continuationAuthority!.goalDagCompilerInput!.payloadDigest);
    assert.match(progressContext.bodyDigest, /^[a-f0-9]{64}$/u);
    assert.equal(progressContext.body.identity.jobId, "job-1");
    assert.equal(progressContext.body.identity.executionRunId, lease.executionRunId);
    assert.equal(progressContext.body.identity.repositoryBindingId, ownerBinding.goalRepoBindingId);
    assert.deepEqual(progressContext.body.coverage.unresolvedRequiredClaimIds, ["persisted-claim-1"]);
    assert.equal(progressContext.body.lanes.find(lane => lane.laneId === "readonly:claim-1")?.status, "PASS");
    assert.ok(progressContext.body.lanes.every(lane => lane.scope === undefined), "context does not widen or duplicate the separately checked write scope");
    assert.match(turnText, /The write scope for this turn is \["runtimes\/codex-companion"\]/u);
    const checkpointFiles = readdirSync(checkpointRoot).filter(name => name.endsWith(".json"));
    assert.equal(checkpointFiles.length, 1);
    const checkpoint = JSON.parse(readFileSync(join(checkpointRoot, checkpointFiles[0]!), "utf8")) as {
      checkpointVersion: number;
      goalId: string;
      repositoryId: string;
      executionRunBindingV1?: { jobId: string; executionRunId: string; goalId: string; repositoryId: string };
    };
    assert.equal(checkpoint.checkpointVersion, 2);
    assert.equal(checkpoint.goalId, ownerBinding.goalId);
    assert.equal(checkpoint.repositoryId, ownerBinding.repositoryId);
    assert.deepEqual(checkpoint.executionRunBindingV1, {
      contractVersion: 1,
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      deviceId: ownerBinding.deviceId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      goalVersionDigest: ownerContext.intent.continuationAuthority!.goalVersionDigest.toLowerCase(),
      repositoryId: ownerBinding.repositoryId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      jobId: "job-1",
      executionRunId: lease.executionRunId,
      scopeDigest: lease.scopeDigest.toLowerCase(),
      semanticRevision: 0,
      authorityRevision: ownerBinding.authorityRevision,
    });
  } finally {
    rmSync(checkpointRoot, { recursive: true, force: true });
  }
});

test("packaged V2 closeout pauses before Writer when Desktop omits the durable checkpoint root", async () => {
  assert.equal(process.env.PLANLOOP_CONTINUATION_CHECKPOINT_ROOT, undefined, "test requires the checkpoint root to be absent");
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  let ownerContextReads = 0;
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContext = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    engineeringExecutionJobId: "job-1",
  });
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => { ownerContextReads += 1; return ownerContext; },
    requireDurableV2ContinuationCheckpoint: true,
  });
  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));

  assert.equal(ownerContextReads, 0, "a missing local checkpoint path pauses before even obtaining executable owner context");
  assert.equal(observed.releaseCount, 0);
  assert.deepEqual(errors, []);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /durable continuation checkpoint store/u);
});

test("V2 closeout does not replay a settled same-Run mutation when semantic revision advances without terminal reconciliation", async () => {
  const checkpointRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-continuation-no-replay-root-")));
  try {
    const firstObserved: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const firstRuntime = successfulDirectiveRuntime(firstObserved);
    const firstOwnerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "job-1",
      semanticRevision: 0,
    });
    await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext: firstOwnerContext,
      runtime: { ingress: firstRuntime.ingress },
      continuationCheckpointRoot: checkpointRoot,
      now: Date.parse("2099-01-01T00:01:00.000Z"),
    });
    assert.equal(firstObserved.releaseCount, 1, "first admitted closeout executes its exact Writer lane");
    const checkpointFile = join(checkpointRoot, readdirSync(checkpointRoot).find(name => name.endsWith(".json"))!);
    const originalCheckpoint = JSON.parse(readFileSync(checkpointFile, "utf8"));
    assert.equal(originalCheckpoint.mutationSettled, true);
    // Older V2 checkpoints encode the just-settled Writer only in the lane state.
    delete originalCheckpoint.mutationSettled;
    writeFileSync(checkpointFile, JSON.stringify(originalCheckpoint));

    const retryObserved: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const retryRuntime = successfulDirectiveRuntime(retryObserved);
    const refreshedOwnerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "job-1",
      semanticRevision: 1,
    });
    const resumed = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext: refreshedOwnerContext,
      runtime: { ingress: retryRuntime.ingress },
      continuationCheckpointRoot: checkpointRoot,
      now: Date.parse("2099-01-01T00:02:00.000Z"),
    });

    assert.equal(retryObserved.releaseCount, 0, "semantic revision alone is not a reconciliation proof for a prior Writer");
    assert.ok(resumed.blockers.includes("CHECKPOINT_MUTATION_REPLAY_NOT_RECONCILED:writer:goal"));
    const pausedCheckpoint = JSON.parse(readFileSync(checkpointFile, "utf8"));
    assert.equal(pausedCheckpoint.mutationSettled, true);

    const restarted = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext: trustedDirectiveV2OwnerContext({
        allowContinuationCapabilities: true,
        includeGoalDagInput: true,
        includeExecutableVerifierBinding: true,
        engineeringExecutionJobId: "job-1",
        semanticRevision: 2,
      }),
      runtime: { ingress: retryRuntime.ingress },
      continuationCheckpointRoot: checkpointRoot,
      now: Date.parse("2099-01-01T00:03:00.000Z"),
    });

    assert.equal(restarted.state, "BLOCKED");
    assert.ok(restarted.blockers.includes("CHECKPOINT_MUTATION_REPLAY_NOT_RECONCILED:writer:goal"));
    assert.equal(retryObserved.releaseCount, 0, "an intervening paused checkpoint cannot erase settled mutation history");
  } finally {
    rmSync(checkpointRoot, { recursive: true, force: true });
  }
});

test("V2 closeout resumes a previously WAITING same-Run mutation after a fresh semantic revision unblocks it", async () => {
  const checkpointRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-continuation-ready-resume-root-")));
  try {
    const ownerContext = trustedDirectiveV2OwnerContext({
      allowContinuationCapabilities: true,
      includeGoalDagInput: true,
      includeExecutableVerifierBinding: true,
      engineeringExecutionJobId: "job-1",
      semanticRevision: 1,
    });
    const envelope = ownerContext.intent.continuationAuthority!.goalDagCompilerInput!;
    const compilerInput = JSON.parse(Buffer.from(envelope.payloadBase64, "base64").toString("utf8")) as GoalContinuationDagCompilerInput;
    const compiled = compileGoalToContinuationDag(compilerInput);
    assert.equal(compiled.state, "COMPILED");
    const savedBinding = {
      contractVersion: 1 as const,
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      deviceId: ownerBinding.deviceId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      goalVersionDigest: ownerContext.intent.continuationAuthority!.goalVersionDigest.toLowerCase(),
      repositoryId: ownerBinding.repositoryId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      jobId: "job-1",
      executionRunId: lease.executionRunId,
      scopeDigest: lease.scopeDigest.toLowerCase(),
      semanticRevision: 0,
      authorityRevision: ownerBinding.authorityRevision,
    };
    const currentRunKey = createHash("sha256").update(JSON.stringify([
      ownerBinding.organizationId,
      ownerBinding.workspaceId,
      ownerBinding.sessionId,
      ownerBinding.deviceId,
      ownerBinding.goalId,
      ownerBinding.repositoryId,
      "job-1",
      lease.executionRunId,
    ]), "utf8").digest("hex");
    const checkpointStore = new FileContinuationCheckpointStore(join(checkpointRoot, `${currentRunKey}.json`));
    await checkpointStore.write({
      checkpointVersion: 2,
      goalId: ownerBinding.goalId,
      repositoryId: ownerBinding.repositoryId,
      authorityRecordId: ownerContext.intent.scopeApprovalId,
      executionRunBindingV1: savedBinding,
      lanes: compiled.lanes.map(lane => lane.laneId === "writer:goal"
        ? { ...lane, status: "WAITING" as const }
        : lane),
      criteria: [{ criterionId: "claim-1", status: "PENDING", required: true }],
      lastOutcome: "WAIT_FOR_DEPENDENCY",
      updatedAt: "2099-01-01T00:01:00.000Z",
    });

    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const sourceRuntime = successfulDirectiveRuntime(observed);
    const result = await executeTrustedGoalDagContinuationV1({
      request: directiveV2,
      ownerContext,
      runtime: { ingress: sourceRuntime.ingress },
      continuationCheckpointRoot: checkpointRoot,
      now: Date.parse("2099-01-01T00:02:00.000Z"),
    });
    assert.equal(observed.releaseCount, 1, "fresh Cloud input may run a mutation lane saved as WAITING");
    assert.equal(result.state, "EXECUTED");
    assert.equal(result.continuation?.checkpoint?.executionRunBindingV1?.executionRunId, lease.executionRunId);
    assert.equal(result.continuation?.checkpoint?.executionRunBindingV1?.semanticRevision, 1);
  } finally {
    rmSync(checkpointRoot, { recursive: true, force: true });
  }
});

test("V2 CONTINUE_CLOSEOUT runs authenticated Cloud READONLY lanes before the existing Writer and keeps Goal acceptance pending", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const sourceRuntime = successfulDirectiveRuntime(observed);
  const ownerContextBase = trustedDirectiveV2OwnerContext({
    allowContinuationCapabilities: true,
    includeGoalDagInput: true,
    reusableEvidenceAndPendingClaim: true,
    includeExecutableVerifierBinding: true,
    engineeringExecutionJobId: "abababab-abab-4bab-8bab-abababababab",
  });
  const postWriteReadbackStates: string[] = [];
  const ownerContext: TrustedDirectiveExecutionV2OwnerContext = {
    ...ownerContextBase,
    readCandidateIntegrityRunEvidenceReadback: async () => {
      const reader = ownerContextBase.readCandidateIntegrityRunEvidenceReadback;
      if (!reader) throw new Error("test readback fixture unavailable");
      const readback = await reader();
      postWriteReadbackStates.push(readback.state ?? "RECORDED");
      return readback;
    },
  };
  const { value, errors } = session(output, {
    runtime: undefined,
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    localCapabilities: v2LocalCapabilities(),
    sourceMutationRuntime: { ingress: sourceRuntime.ingress },
    trustedDirectiveV2OwnerContext: async () => ownerContext,
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilitiesWithSemanticProgress()));
  const closeoutWork = value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
  const progressRequest = await waitForOutputMessage(chunks, "semantic.progress.read.request");
  const dagEnvelope = ownerContext.intent.continuationAuthority?.goalDagCompilerInput;
  assert.ok(dagEnvelope);
  const compilerInput = JSON.parse(Buffer.from(dagEnvelope.payloadBase64, "base64").toString("utf8")) as {
    coverageIdentity: { semanticRevision: number };
    sourceReadbackV1: { executionJobId: string };
  };
  assert.deepEqual(Object.keys(progressRequest).sort(), [
    "attempt", "baselineSemanticRevision", "contractVersion", "messageType", "requestId", "scope",
  ]);
  assert.equal(progressRequest.contractVersion, 1);
  const progressScope = progressRequest.scope as Record<string, unknown>;
  assert.equal(progressScope.jobId, compilerInput.sourceReadbackV1.executionJobId);
  assert.equal(progressScope.executionRunId, lease.executionRunId);
  assert.equal(progressScope.goalVersionId, ownerBinding.goalVersionId);
  assert.equal(progressScope.goalVersionDigest, ownerContext.intent.continuationAuthority?.goalVersionDigest);
  assert.equal(progressRequest.baselineSemanticRevision, compilerInput.coverageIdentity.semanticRevision);
  assert.equal(typeof progressRequest.requestId, "string");
  const attempt = progressRequest.attempt as Record<string, unknown>;
  assert.equal(attempt.goalId, ownerBinding.goalId);
  assert.equal(attempt.repositoryId, ownerBinding.repositoryId);
  assert.equal(attempt.executionRunId, lease.executionRunId);
  assert.ok(typeof attempt.strategyId === "string" && /^acc2-v1-[a-f0-9]{64}$/u.test(attempt.strategyId));
  // Exact correlation with a wrong Job scope must resolve NOT_PROVEN. Answer
  // every lane read with that wrong scope to keep the test deterministic.
  await answerProgressReadsUntilCloseoutSettles(
    chunks,
    line => value.handleLine(line),
    closeoutWork,
    true,
  );

  const semanticReadRequests = outputFrames(chunks).filter(frame => frame.messageType === "semantic.progress.read.request");
  const attemptReportRequests = outputFrames(chunks).filter(frame => frame.messageType === "semantic.progress.attempt.report.request");
  assert.equal(attemptReportRequests.length, semanticReadRequests.length);
  for (const [index, report] of attemptReportRequests.entries()) {
    const read = semanticReadRequests[index]!;
    assert.equal(report.contractVersion, 1);
    assert.deepEqual(Object.keys(report).sort(), ["attempt", "baselineSemanticRevision", "contractVersion", "issuedAt", "messageType", "nonce", "requestId", "scope"].sort());
    assert.deepEqual(report.scope, read.scope);
    assert.equal(report.baselineSemanticRevision, read.baselineSemanticRevision);
    assert.deepEqual(report.attempt, read.attempt);
    assert.match(String(report.requestId), /^[0-9a-f-]{36}$/iu);
    assert.match(String(report.nonce), /^[0-9a-f-]{36}$/iu);
    assert.equal(new Date(String(report.issuedAt)).toISOString(), report.issuedAt);
  }

  assert.equal(errors.length, 0);
  assert.equal(observed.releaseCount, 1, `the Writer may run only after both Cloud-backed READONLY lanes pass; readbacks=${postWriteReadbackStates.join(",")}; errors=${errors.map(error => error.message).join(" | ")}; output=${Buffer.concat(chunks).toString("utf8")}`);
  const event = outputFrames(chunks).reverse().find(frame => frame.eventType === "PROGRESS") as ExecutionEventEnvelope | undefined;
  assert.ok(event);
  assert.ok(event.safeError);
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.match(event.summary, /Goal acceptance is still pending/u);
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));
});

test("V2 successor CONTINUE_CLOSEOUT re-evaluates an exact terminal Job/Run without replaying its Writer", async t => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  const candidate = candidateSnapshot();
  const candidateBytesRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-terminal-reread-candidate-")));
  t.after(() => rmSync(candidateBytesRoot, { recursive: true, force: true }));
  const candidateBytesSink = new CandidateBytesEscrowSinkV1(candidateBytesRoot);
  const sourceRuntime = successfulDirectiveRuntime(observed, { candidateSnapshot: candidate, changedPaths: candidate.changedPaths });
  const baseOwnerContext = trustedSuccessorOwnerContext();
  const terminalReadbackAt = "2099-01-01T00:01:05.000Z";
  const terminalReadback = {
    state: "RECORDED",
    candidateIntegrityRunEvidenceReadbackV1: {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: {
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryId: ownerBinding.repositoryId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        jobId: candidate.jobId,
        executionRunId: lease.executionRunId,
      },
      readbackAt: terminalReadbackAt,
      sourceSnapshotDigest: "a".repeat(64),
      candidateIntegrityEvidenceCount: 0,
      matchingRunEvidenceCount: 0,
      producerCompletion: "NOT_PROVEN",
      attemptAttribution: "NOT_PROVEN",
      evidence: [],
    },
    postWriteGoalDagReevaluationV1: {
      schemaVersion: 1,
      state: "COMPILED",
      executionAuthority: "NONE",
      scope: {
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        membershipId: "00000000-0000-4000-8000-000000000013",
        deviceId: ownerBinding.deviceId,
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryId: ownerBinding.repositoryId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        jobId: candidate.jobId,
        executionRunId: lease.executionRunId,
        writerLeaseId: lease.leaseId,
        writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken,
        terminalProofDigest: "b".repeat(64),
        candidateContentDigest: candidate.candidateContentDigest,
      },
      goalVersionDigest: baseOwnerContext.intent.continuationAuthority!.goalVersionDigest,
      semanticRevision: 2,
      readbackAt: terminalReadbackAt,
      sourceGraphDigest: "c".repeat(64),
      evidenceFreshUntil: "2099-01-01T00:10:00.000Z",
      sourceSnapshotDigest: "d".repeat(64),
      disposition: "VERIFICATION_REQUIRED",
      lanes: [
        { laneId: "readonly:claim-1", mode: "READONLY", status: "PASS", dependencies: [] },
        { laneId: "writer:goal", mode: "WRITER", status: "PASS", dependencies: ["readonly:claim-1"] },
        { laneId: "verifier:obligation-1", mode: "VERIFIER", status: "BLOCKED", dependencies: ["writer:goal"] },
      ],
      laneBlockers: { "verifier:obligation-1": ["VERIFIER_EVIDENCE_PENDING"] },
      blockers: ["VERIFIER_EVIDENCE_PENDING"],
      evidenceReuseEliminations: [],
    },
  } as const;
  let terminalReadbackCalls = 0;
  const ownerContext: TrustedDirectiveExecutionV2OwnerContext = {
    ...baseOwnerContext,
    onCandidateBytesSnapshot: snapshot => candidateBytesSink.persist(snapshot),
    readCandidateIntegrityRunEvidenceReadback: async () => {
      terminalReadbackCalls += 1;
      return terminalReadbackCalls === 1 || terminalReadbackCalls >= 4
        ? { state: "ABSENT", readbackAt: "2099-01-01T00:01:00.000Z" }
        : terminalReadback;
    },
  };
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

  assert.equal(errors.length, 0, errors.map(error => error.message).join(" | "));
  assert.equal(observed.releaseCount, 1, "the authenticated successor Writer runs after its exact READONLY prerequisite");
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED", "the missing post-write Verifier remains pending");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(event.safeError.retryable, true, "a fresh exact terminal readback allows only read-only same-Run reevaluation");
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("cloud-goal-readback-")));
  assert.ok(event.evidenceRefs.some((reference: string) => reference.startsWith("codex-turn-")));

  await value.handleLine(JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" }));
  assert.equal(observed.releaseCount, 1, "retrying the exact closeout key after terminal evidence must not replay the Writer");
  const reevaluated = outputFrames(chunks).filter(frame => frame.eventType === "PROGRESS").at(-1) as ExecutionEventEnvelope | undefined;
  assert.ok(reevaluated);
  assert.equal(reevaluated.status, "PAUSED", "terminal re-evaluation remains pending until formal acceptance");
  assert.equal(reevaluated.safeError?.retryable, true, "prior-terminal read-only evaluation remains re-evaluable");
  assert.equal(reevaluated.summary.includes("PRIOR_TERMINAL_RUN_REEVALUATION_ONLY"), false, "safe summary remains bounded and non-diagnostic");
  assert.equal(terminalReadbackCalls, 3, "post-write retry re-reads the exact terminal Job/Run before reevaluation");
  const sameKey = JSON.stringify({ ...directiveV2, directive: "CONTINUE_CLOSEOUT" });
  await value.handleLine(sameKey);
  const stopped = parseExecutionEvent(outputFrames(chunks).at(-1));
  assert.equal(stopped.status, "PAUSED");
  assert.equal(stopped.safeError?.retryable, false);
  assert.match(stopped.summary, /terminal Job\/Run readback is incomplete/u);
  assert.equal(errors.at(-1)?.message, "TRUSTED_CONTINUATION_PRIOR_TERMINAL_READBACK_IDENTITY_MISMATCH");
  await value.handleLine(sameKey);
  assert.equal(terminalReadbackCalls, 4);
  assert.equal(observed.releaseCount, 1, "missing terminal history cannot reopen a settled mutation");
  assert.deepEqual(parseExecutionEvent(outputFrames(chunks).at(-1)), stopped);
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

async function observeExactRecoveryJournal(blocked: boolean) {
  const codexHomePath = mkdtempSync(join(tmpdir(), "planloop-terminal-pending-hint-"));
  const priorCodexHome = process.env.CODEX_HOME;
  const executionAdmissionBinding = {
    ...admissionBinding(),
    engineeringExecutionJobId: "55555555-5555-4555-8555-555555555555",
    recoveryRequired: true,
    recoveryRequestedPaths: ["runtimes/codex-companion"],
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
      phase: blocked ? "PROCESS_STARTING" : "TURN_FINISHED_AWAITING_CLOUD",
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
      threadId: blocked ? null : "thread-terminal-pending",
      turnId: blocked ? null : "turn-terminal-pending",
      process: null,
      localProcess: blocked ? null : localProcess,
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
    return recoveryHint;
  } finally {
    if (priorCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = priorCodexHome;
    rmSync(codexHomePath, { recursive: true, force: true });
  }
}

test("Companion exposes terminal-pending recovery as available after the saved process group stops", async () => {
  const hint = await observeExactRecoveryJournal(false);
  assert.equal(hint.messageType, "execution.recovery.available", JSON.stringify(hint));
  assert.equal(hint.phase, "TURN_FINISHED_AWAITING_CLOUD");
  assert.equal(hint.executionRunId, lease.executionRunId);
  assert.match(String(hint.recoveryRecordDigest), /^[a-f0-9]{64}$/u);
  assert.equal("reason" in hint, false);
});

test("Companion blocked exact journal emits only the Desktop rejection fields", async () => {
  assert.deepEqual(await observeExactRecoveryJournal(true), {
    contractVersion: 1, messageType: "execution.recovery.blocked",
    jobId: "55555555-5555-4555-8555-555555555555", executionRunId: lease.executionRunId,
    leaseId: lease.leaseId, scopeDigest: lease.scopeDigest, expectedHead: lease.expectedHead,
    requestedPaths: ["runtimes/codex-companion"], phase: "PROCESS_STARTING", reason: "PROCESS_IDENTITY_NOT_PROVEN",
  });
});

test("recovery-required admission reports a missing local journal as blocked", async () => {
  const codexHomePath = mkdtempSync(join(tmpdir(), "planloop-recovery-required-missing-"));
  const priorCodexHome = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = codexHomePath;
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const run = runCompanionProcess({
      ownerBinding,
      executionAdmissionBinding: {
        ...admissionBinding(),
        engineeringExecutionJobId: "55555555-5555-4555-8555-555555555555",
        recoveryRequired: true,
        recoveryRequestedPaths: ["runtimes/codex-companion"],
      },
      input,
      output,
      localCapabilities: v2LocalCapabilities(),
      now: () => Date.parse(issuedAt),
    });
    input.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
    input.end();
    await run;

    const messages = Buffer.concat(chunks).toString("utf8").trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, unknown>);
    const blocked = messages.find(message => message.messageType === "execution.recovery.blocked");
    assert.ok(blocked);
    assert.equal(blocked.reason, "RECOVERY_RECORD_UNAVAILABLE");
    assert.equal(blocked.executionRunId, admissionBinding().writerLease.executionRunId);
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
      features: ["directive.execute", "event.sequence", "lease.fencing"],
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
  assert.equal(hello.features.includes("thread.resume"), false, "resume uses owner-admitted execution recovery, not the unwired bridge frame");
  assert.equal(hello.requiredFeatures.length, 0);
});

test("Companion rejects an unsolicited thread.resume bridge frame instead of silently accepting a no-op", async () => {
  const errors: string[] = [];
  const session = createCompanionStdioSession({
    runtime: runtime(),
    authority,
    output: new PassThrough(),
    localCapabilities: companionProcessCapabilityHello(Date.parse("2099-01-01T00:00:00.000Z")),
    initialPeerCapabilities: capabilities,
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error.message),
  });
  await session.handleLine(JSON.stringify({
    contractVersion: 1,
    messageType: "thread.resume",
    messageId: "resume-message-1",
    correlationId: "resume-correlation-1",
    bindingId: "thread-binding-1",
    idempotencyKey: "resume-idempotency-1",
    executionRunId: authority.executionRunId,
    repositoryBindingId: authority.repositoryBindingId,
    expectedHead: authority.expectedHead,
    authorityRevision: authority.authorityRevision,
    lastEventSequence: 0,
    expiresAt: "2099-01-01T00:02:00.000Z",
    requestedAt: "2099-01-01T00:01:00.000Z",
  }));
  assert.deepEqual(errors, [
    "COMPANION_BRIDGE_THREAD_RESUME_UNAVAILABLE: this bridge has no thread.resume adapter; use the existing owner-admitted execution recovery path",
  ]);
  assert.equal(session.threadBinding(), null);
});

test("bundled child validates a fixture-authorized successor plan over the owner socket before fail-closed Codex runtime admission", async context => {
  const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "planloop-companion-runtime-e2e-")));
  const socketPath = join("/tmp", `pl-owner-${randomUUID().slice(0, 8)}.sock`);
  const isolatedWorkspaceRoot = join(tempRoot, "workspace");
  const codexHomePath = join(tempRoot, "codex-home");
  const candidateBytesRoot = join(tempRoot, "candidate-bytes");
  const continuationCheckpointRoot = join(tempRoot, "continuation-checkpoints");
  const runtimeDirectory = join(tempRoot, "runtime");
  mkdirSync(isolatedWorkspaceRoot);
  mkdirSync(codexHomePath);
  mkdirSync(candidateBytesRoot, { mode: 0o700 });
  mkdirSync(continuationCheckpointRoot, { mode: 0o700 });
  mkdirSync(runtimeDirectory);
  writeFileSync(join(runtimeDirectory, "runtime-manifest.json"), JSON.stringify({
    manifest_version: 1,
    codex_runtime: { status: "NOT_INCLUDED" },
  }));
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
      let payload: Record<string, unknown>;
      if (parsedRequest.operation === "execution.candidate-integrity.readback") {
        payload = {
          state: "ABSENT",
          readbackAt: new Date(Date.parse(parsedRequest.requestedAt) + 1).toISOString(),
        };
      } else {
        const responseContext = requests.length === 1 ? runtimeContext : invalidRuntimeContext;
        const trustedIntent = { ...responseContext.intent } as Record<string, unknown>;
        delete trustedIntent.approvedRelativePaths;
        // Desktop's owner callback forwards these exact ExecutionRequest fields.
        const { goal, action, scope, source, authority: requestAuthority } = responseContext.intent.executionRequest;
        trustedIntent.executionRequest = { goal, action, scope, source, authority: requestAuthority };
        payload = {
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
        return;
      }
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
      const frame = JSON.stringify(response);
      assert.ok(Buffer.byteLength(frame, "utf8") < 64 * 1024, "the test uses the existing socket size limit");
      socket.end(`${frame}\n`);
    });
  });
  try {
    await new Promise<void>((resolveListen, reject) => {
      socketServer.once("error", reject);
      socketServer.listen(socketPath, resolveListen);
    });
  } catch (error) {
    rmSync(tempRoot, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      context.skip("sandbox does not permit binding the local Unix owner-capability socket");
      return;
    }
    throw error;
  }

  const repoRoot = resolve(process.cwd(), "../..");
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/companionProcess.js", import.meta.url))], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      CODEX_HOME: codexHomePath,
      PLANLOOP_CANONICAL_REPOSITORY_PATH: repoRoot,
      PLANLOOP_ISOLATED_WORKSPACE_ROOT: isolatedWorkspaceRoot,
      PLANLOOP_OWNER_CAPABILITY_SOCKET: socketPath,
      PLANLOOP_RUNTIME_DIRECTORY: runtimeDirectory,
      PLANLOOP_CANDIDATE_BYTES_ROOT: candidateBytesRoot,
      PLANLOOP_CONTINUATION_CHECKPOINT_ROOT: continuationCheckpointRoot,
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
    assert.equal(messages[3].status, "FAILED", `stderr=${Buffer.concat(stderr).toString("utf8")} ownerRequests=${JSON.stringify(requests)} event=${JSON.stringify(messages[3])}`);
    assert.equal(messages[3].safeError.code, "EXTERNAL_DEPENDENCY", Buffer.concat(stderr).toString("utf8"));
    assert.equal(messages[3].safeError.message, "The managed Codex runtime is not included in this build.");
    assert.equal(messages[4].parentRequestId, invalidPlanDirective.messageId);
    assert.equal(messages[4].status, "FAILED");
    assert.equal(messages[4].safeError.code, "UNAUTHORIZED_SCOPE");
    assert.match(messages[4].summary, /successor plan does not match/u);
    assert.equal(requests.length, 4);
    assert.equal(requests[0]?.operation, "execution.runtime-context.read");
    assert.equal(requests[1]?.operation, "execution.candidate-integrity.readback");
    assert.equal(requests[2]?.operation, "execution.runtime-context.read");
    assert.equal(requests[3]?.operation, "execution.candidate-integrity.readback");
    assert.equal(Buffer.concat(stderr).toString("utf8").includes("COMPANION_BOOTSTRAP_MESSAGE_REJECTED"), false);
  } finally {
    await new Promise<void>(resolveClose => socketServer.close(() => resolveClose()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
