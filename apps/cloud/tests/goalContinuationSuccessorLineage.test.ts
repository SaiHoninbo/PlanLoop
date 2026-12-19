import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalGoalVersionBytes,
  computeWriterLeaseDigest,
  createGoalContinuationSuccessorIntentV3,
  createGoalContinuationSuccessorLineageV1,
  createGoalContinuationOrphanSuccessorIntentV3,
  createOrphanGoalContinuationLineageV2,
  goalContinuationOrphanAuthorizationDigestV2,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseEngineeringIntentV3,
} from "@planloop/shared-contracts";
import { assertEngineeringExecutionJobAdmissionEligible, verifyGoalContinuationSuccessorJobLineageV1 } from "../src/engineeringExecutionJobService.js";
import { createGoalContinuationSuccessorIntentJobInTransaction } from "../src/engineeringIntentService.js";
import { canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "../src/executionScopeApprovalService.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { CloudDomainError } from "../src/errors.js";
import {
  InMemoryWriterLeaseCustodyStore,
  issueWriterLeaseWithinLockedTransaction,
  recordWriterLeaseTerminal,
  recoverOrphanedWriter,
  releaseWriterLease,
} from "../src/writerLeaseRecoveryService.js";

/** This fixture uses in-memory Prisma-shaped rows. The ledger is replayed by
 * the production custody code, but these tests do not exercise a database. */
async function lineageFixture(predecessorState: "released" | "active" | "orphan_fenced" = "released") {
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const goalId = randomUUID();
  const goalVersionId = randomUUID();
  const repositoryId = randomUUID();
  const repositoryBindingId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const actorUserId = randomUUID();
  const actorMembershipId = randomUUID();
  const predecessorJobId = randomUUID();
  const predecessorRunId = randomUUID();
  const scopeApprovalId = randomUUID();
  const session = { id: sessionId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE",
    projectRef: "intent-root", deviceId, repositoryId, currentGoalRepoBindingId: repositoryBindingId, authorityRevision: 3 };
  const binding = { id: repositoryBindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, repositoryId, authorityRevision: 3 };
  const authorization = {
    contractVersion: 1,
    mode: "SAME_GOAL_BOUNDED",
    expiresAt: "2026-12-01T00:00:00.000Z",
    maxSuccessorJobs: 2,
    allowedCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY"],
  };
  const rootPayload = parseEngineeringIntentV3({
    kind: "planloop.engineering-intent",
    version: 3,
    intentId: session.projectRef,
    state: "INTENT_READY",
    originalHumanIntentReference: "request-1",
    problem: "An existing execution has finished.",
    desiredOutcome: "Continue the same authorized Goal.",
    currentReality: "The predecessor was released.",
    targetCapability: "Bounded continuation.",
    engineeringDelta: "Continue the existing work within the approved scope.",
    requestedPaths: ["apps/cloud/src"],
    nonGoals: [],
    acceptance: [{
      criterionId: "acceptance-1",
      description: "The Goal remains scoped.",
      required: true,
      verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false },
    }],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "root-revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "goal-scope", statement: "The approved scope remains fixed.", semanticClass: "INVARIANT", closureBlocking: true }],
    successorExecutionV1: authorization,
  });
  const rootDigest = engineeringIntentDigest(rootPayload);
  const contract = engineeringIntentToGoalContractPayloadV2(rootPayload);
  const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
  const plan = canonicalizeExecutionPlanPayload({
    schema: "planloop.execution-plan",
    version: 2,
    action: "Continue the authorized Goal",
    operationClass: "SOURCE_MUTATION",
    successorExecutionV1: authorization,
  });
  const planDigest = executionPlanDigest(plan.bytes);
  const scope = {
    id: scopeApprovalId,
    status: "ACTIVE",
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    planVersionId: randomUUID(),
    planPayload: plan.payload,
    planDigest,
    scopeVersion: 1,
    allowedRelativePaths: ["apps/cloud/src"],
    scopeDigest: "",
  };
  scope.scopeDigest = executionScopeDigest(scope);
  const terminalProofDigest = "d".repeat(64);
  const candidateContentDigest = "c".repeat(64);
  const changedPathsDigest = "b".repeat(64);
  const finalHead = "a".repeat(40);
  const lineage = createGoalContinuationSuccessorLineageV1({
    rootIntentId: rootPayload.intentId,
    rootIntentRevisionId: rootPayload.revisionIdentity.revisionId,
    rootIntentPayloadDigest: rootDigest,
    predecessorJobId,
    predecessorRunId,
    predecessorTerminalProofDigest: terminalProofDigest,
    goalId,
    goalVersionId,
    goalVersionDigest: contractDigest,
    repositoryId,
    repositoryBindingId,
    authorityRevision: binding.authorityRevision,
    executionScopeApprovalId: scope.id,
    scopeDigest: scope.scopeDigest,
    authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(authorization),
    sourceGraphDigest: "a".repeat(64),
    dispatchPlan: [{
      laneId: "verifier:acceptance-1",
      mode: "VERIFIER",
      strategyId: "strategy:verifier",
      dependencies: [],
      scope: ["apps/cloud/src"],
      requiredCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY"],
      materialGate: false,
    }],
  });
  const child = createGoalContinuationSuccessorIntentV3(rootPayload, lineage);
  const rootRevision = { id: rootPayload.revisionIdentity.revisionId, intentId: rootPayload.intentId, organizationId, workspaceId, revisionNumber: 1, payload: rootPayload, payloadDigest: rootDigest };
  const childRevision = { id: child.revisionIdentity.revisionId, intentId: child.intentId, organizationId, workspaceId, revisionNumber: 1, payload: child, payloadDigest: engineeringIntentDigest(child) };
  const timestamp = new Date("2026-08-27T00:00:00.000Z");
  const rootHead = { id: rootPayload.intentId, organizationId, workspaceId, goalId, currentState: "INTENT_READY", currentRevision: 1,
    frozenScopeDigest: rootDigest, createdAt: timestamp, updatedAt: timestamp };
  const childHead = { id: child.intentId, organizationId, workspaceId, goalId, currentState: "INTENT_READY", currentRevision: 1,
    frozenScopeDigest: childRevision.payloadDigest, createdAt: timestamp, updatedAt: timestamp };
  const job = { id: randomUUID(), organizationId, workspaceId, intentId: child.intentId, intentRevisionId: childRevision.id, goalId, goalVersionId,
    repositoryId, repositoryBindingId, targetDeviceId: deviceId, status: "CLAIMED", executionRunId: null, writerLeaseId: null };
  const predecessorJob = { id: predecessorJobId, organizationId, workspaceId, targetDeviceId: deviceId,
    intentId: rootPayload.intentId, intentRevisionId: rootRevision.id, goalId, goalVersionId, repositoryId,
    repositoryBindingId, status: "COMPLETED", executionRunId: predecessorRunId, writerLeaseId: "lease-predecessor",
    terminalResult: { jobId: predecessorJobId, executionRunId: predecessorRunId, deviceId, repositoryId,
      repositoryBindingId, status: "COMPLETED", terminalProofDigest, candidateContentDigest, changedPathsDigest, finalHead } };
  const goal = { id: goalId, organizationId, workspaceId, status: "ACTIVE", runtimeDisposition: null as string | null };
  const goalVersion = { id: goalVersionId, organizationId, workspaceId, goalId, version: 2, status: "ACTIVE", contractSchemaVersion: 2,
    contractPayload: contract, contractDigest };
  const tx = {
    engineeringIntent: { findUnique: async ({ where }: any) => where.id === rootHead.id ? rootHead : where.id === childHead.id ? childHead : null },
    goal: { findUnique: async ({ where }: any) => where.id === goal.id ? goal : null },
    goalVersion: { findUnique: async ({ where }: any) => where.id === goalVersion.id ? goalVersion : null,
      findFirst: async () => goalVersion },
    goalRepoBinding: { findUnique: async ({ where }: any) => where.id === binding.id ? binding : null },
    controlSession: { findUnique: async ({ where }: any) => where.id === session.id ? session : null },
    membership: { findFirst: async () => ({ id: actorMembershipId, userId: actorUserId, workspaceId, status: "ACTIVE" }) },
    device: { findUnique: async ({ where }: any) => where.id === deviceId ? { id: deviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" } : null },
    executionScopeApprovalVersion: { findUnique: async ({ where }: any) => where.id === scope.id ? scope : null },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => {
      if (where.id === rootRevision.id) return rootRevision;
      if (where.id === childRevision.id) return childRevision;
      if (where.intentId_revisionNumber?.intentId === rootHead.id && where.intentId_revisionNumber.revisionNumber === 1) return rootRevision;
      if (where.intentId_revisionNumber?.intentId === childHead.id && where.intentId_revisionNumber.revisionNumber === 1) return childRevision;
      return null;
    } },
    engineeringExecutionJob: { findUnique: async ({ where }: any) => where.id === predecessorJob.id ? predecessorJob : where.intentId === job.intentId ? job : null },
    $queryRaw: async () => [{ successorCount: 1n }],
  };

  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: predecessorJob.writerLeaseId,
    ownerId: deviceId,
    repositoryBindingId,
    executionRunId: predecessorRunId,
    scopeDigest: scope.scopeDigest,
    expectedHead: finalHead,
    allowedRelativePaths: [...scope.allowedRelativePaths],
    issuedAt: "2026-08-27T00:00:00.000Z",
    expiresAt: "2026-08-27T01:00:00.000Z",
    renewBy: "2026-08-27T00:50:00.000Z",
    epoch: 3,
    fencingToken: 7,
  };
  const terminal = { terminalProofDigest, canonicalHead: lease.expectedHead,
    changedPathsDigest, candidateContentDigest, executionStatus: "completed" as const };
  const custody = new InMemoryWriterLeaseCustodyStore();
  custody.seedLease({ organizationId, workspaceId, lease });
  if (predecessorState !== "active") {
    const base = { organizationId, workspaceId, repositoryBindingId, leaseId: lease.leaseId,
      expectedEpoch: lease.epoch, expectedFencingToken: lease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(lease) };
    await recordWriterLeaseTerminal(custody, { ...base, ...terminal, now: Date.parse("2026-08-27T00:29:00.000Z") });
    if (predecessorState === "released") {
      const integrationProofRequest = { ...base, goalId, jobId: predecessorJobId, executionRunId: predecessorRunId,
        terminalProofDigest, candidateContentDigest: terminal.candidateContentDigest, integrationCustodyRevision: 1 };
      custody.setIntegrationProofForTests({ organizationId, workspaceId, repositoryBindingId, goalId, jobId: predecessorJobId,
        executionRunId: predecessorRunId, writerLeaseId: lease.leaseId, writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken, terminalProofDigest, candidateContentDigest: terminal.candidateContentDigest,
        custodyId: randomUUID(), revision: 1, decisionDigest: "e".repeat(64), observedAt: "2026-08-27T00:29:59.000Z" });
      await releaseWriterLease(custody, { ...base, ...terminal, integrationProofRequest, now: Date.parse("2026-08-27T00:30:00.000Z") });
    } else {
      // This creates only a Cloud ledger fence in the fixture; it proves no OS
      // write isolation and must not be accepted as a normal release.
      await recoverOrphanedWriter(custody, { ...base, actorUserId, canonicalHead: finalHead,
        canonicalStatusDigest: "f".repeat(64), fencedWorktreeDigests: [], overlappingPaths: [],
        idempotencyKey: "fixture-orphan-fence", now: Date.parse("2026-08-27T01:01:00.000Z") });
    }
  }
  const readbackAt = predecessorState === "orphan_fenced" ? "2026-08-27T01:01:01.000Z" : "2026-08-27T00:31:00.000Z";
  const input = { tx, organizationId, workspaceId, session, binding, job, revision: childRevision,
    writerLeaseCustody: custody, now: new Date(readbackAt) };
  const candidate = {
    schemaVersion: 1 as const,
    state: "READY" as const,
    executionAuthority: "NONE" as const,
    scope: { organizationId, workspaceId, sessionId, membershipId: actorMembershipId, deviceId, goalId, goalVersionId,
      repositoryId, repositoryBindingId, authorityRevision: binding.authorityRevision, jobId: predecessorJobId,
      executionRunId: predecessorRunId, writerLeaseId: lease.leaseId, writerEpoch: lease.epoch,
      writerFencingToken: lease.fencingToken, terminalProofDigest, candidateContentDigest },
    readbackAt,
    sourceGraphDigest: lineage.sourceGraphDigest,
    authorizationDigest: lineage.authorizationDigest,
    dispatchPlanDigest: lineage.dispatchPlanDigest,
    readyLanes: lineage.dispatchPlan,
    blockers: [],
    lineage,
  };
  const producerInput = { organizationId, workspaceId, actorUserId, actorMembershipId, sessionId, deviceId,
    rootIntentId: rootPayload.intentId, candidate: candidate as any, writerLeaseCustody: custody,
    now: new Date(readbackAt) };
  return { input, goal, goalVersion, scope, predecessorJob, childRevision, lineage, producerInput };
}

async function makeCompletedV2OrphanChildPredecessor(f: Awaited<ReturnType<typeof lineageFixture>>) {
  const rootId = f.input.session.projectRef as string;
  const rootRevision = await f.input.tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: rootId, revisionNumber: 1 } } });
  if (!rootRevision) throw new Error("fixture root revision missing");
  const rootPayload = rootRevision.payload;
  const orphanAuthorization = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2099-01-01T00:00:00.000Z",
    maxSuccessorJobs: 1, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
  const orphanLineage = createOrphanGoalContinuationLineageV2({
    rootIntentId: rootId, rootIntentRevisionId: rootRevision.id, rootIntentPayloadDigest: rootRevision.payloadDigest,
    predecessorJobId: randomUUID(), predecessorRunId: randomUUID(), predecessorLeaseId: randomUUID(), predecessorBindingId: randomUUID(),
    sourceWriterEpoch: 4, sourceWriterFencingToken: 5, sourceCurrentEpoch: 5, sourceCurrentFencingToken: 6,
    dispositionId: randomUUID(), dispositionDigest: "1".repeat(64), fenceRecoveryId: randomUUID(), fenceEventDigest: "2".repeat(64),
    goalId: f.goal.id, sourceGoalVersionId: randomUUID(), sourceGoalVersion: 1, sourceContractSchemaVersion: 1, sourceGoalVersionDigest: "3".repeat(64),
    goalVersionId: f.goalVersion.id, goalVersion: 2, contractSchemaVersion: 2, goalVersionDigest: f.goalVersion.contractDigest,
    repositoryId: f.input.binding.repositoryId, successorBindingId: f.input.binding.id, authorityRevision: f.input.binding.authorityRevision,
    executionScopeApprovalId: f.scope.id, scopeDigest: f.scope.scopeDigest,
    authorizationDigest: goalContinuationOrphanAuthorizationDigestV2(orphanAuthorization), sourceGraphDigest: "4".repeat(64),
    dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: null, dependencies: [], scope: ["apps/cloud/src"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE"], materialGate: false }],
  });
  const orphanChild = createGoalContinuationOrphanSuccessorIntentV3(rootPayload, orphanLineage);
  const orphanChildRevision = { id: orphanChild.revisionIdentity.revisionId, intentId: orphanChild.intentId, organizationId: f.input.organizationId,
    workspaceId: f.input.workspaceId, revisionNumber: 1, payload: orphanChild, payloadDigest: engineeringIntentDigest(orphanChild) };
  const orphanChildHead = { id: orphanChild.intentId, organizationId: f.input.organizationId, workspaceId: f.input.workspaceId,
    goalId: f.goal.id, currentState: "INTENT_READY", currentRevision: 1 };
  f.predecessorJob.intentId = orphanChild.intentId;
  f.predecessorJob.intentRevisionId = orphanChildRevision.id;
  const oldIntentFind = f.input.tx.engineeringIntent.findUnique;
  const oldRevisionFind = f.input.tx.engineeringIntentRevision.findUnique;
  f.input.tx.engineeringIntent.findUnique = (async ({ where }: any) => where.id === orphanChildHead.id ? orphanChildHead : oldIntentFind({ where })) as any;
  f.input.tx.engineeringIntentRevision.findUnique = (async ({ where }: any) => where.id === orphanChildRevision.id
    || where.intentId_revisionNumber?.intentId === orphanChildHead.id ? orphanChildRevision : oldRevisionFind({ where })) as any;
  return orphanChild;
}

describe("successor Job lineage revalidation (in-memory fixture)", () => {
  it("propagates ambiguous historical lease order instead of reporting a lineage mismatch", async () => {
    const f = await lineageFixture();
    const ambiguous = { listEvents: async () => {
      throw new CloudDomainError("WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "ambiguous append order", 409);
    } };
    await expect(verifyGoalContinuationSuccessorJobLineageV1({ ...f.input, writerLeaseCustody: ambiguous }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", httpStatus: 409 });
  });
  it("accepts the exact root, child, GoalVersion, scope, terminal, and released custody identity", async () => {
    const f = await lineageFixture();
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBe(f.input.session.projectRef);
  });

  it("requires independent V2 lineage verification before a completed V2 orphan child can be a V1 predecessor", async () => {
    const completedV2Child = await lineageFixture("released");
    const childPayload = await makeCompletedV2OrphanChildPredecessor(completedV2Child);
    expect(childPayload.orphanSuccessorV2?.rootIntentId).toBe(completedV2Child.input.session.projectRef);
    await expect(verifyGoalContinuationSuccessorJobLineageV1(completedV2Child.input))
      .rejects.toMatchObject({ code: "ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", httpStatus: 503 });

    const fencedButUnreleased = await lineageFixture("orphan_fenced");
    await makeCompletedV2OrphanChildPredecessor(fencedButUnreleased);
    await expect(verifyGoalContinuationSuccessorJobLineageV1(fencedButUnreleased.input))
      .rejects.toMatchObject({ code: "ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", httpStatus: 503 });
  });

  it("revalidates an already RUNNING successor against its active Lease and original root", async () => {
    const f = await lineageFixture();
    const input = f.input;
    const issued = await issueWriterLeaseWithinLockedTransaction(input.writerLeaseCustody, {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryBindingId: input.binding.id,
      actorUserId: f.producerInput.actorUserId,
      deviceId: input.session.deviceId,
      expectedHead: "a".repeat(40),
      allowedRelativePaths: f.scope.allowedRelativePaths,
      scopeApprovalId: f.scope.id,
      scopeDigest: f.scope.scopeDigest,
      requestId: randomUUID(),
      requestDigest: "9".repeat(64),
      sessionId: input.session.id,
      now: input.now.getTime(),
    });
    const running = { ...input.job, status: "RUNNING", executionRunId: issued.lease.executionRunId, writerLeaseId: issued.lease.leaseId };
    await expect(verifyGoalContinuationSuccessorJobLineageV1({ ...input, job: running }))
      .resolves.toBe(input.session.projectRef);
    const childAsRoot = { ...input.session, projectRef: running.intentId };
    await expect(verifyGoalContinuationSuccessorJobLineageV1({ ...input, job: running, session: childAsRoot }))
      .resolves.toBeNull();
  });

  it("reads a RUNNING successor through the API using the real lineage verifier without changing custody", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T00:31:00.000Z"));
    let app: ReturnType<typeof buildCloudApp> | undefined;
    try {
      const f = await lineageFixture();
      const original = f.input;
      const organizationId = original.organizationId;
      const workspaceId = original.workspaceId;
      const actorUserId = f.producerInput.actorUserId;
      const membershipId = f.producerInput.actorMembershipId;
      const requestId = randomUUID();
      const requestDigest = "9".repeat(64);
      const issued = await issueWriterLeaseWithinLockedTransaction(original.writerLeaseCustody, {
        organizationId, workspaceId, repositoryBindingId: original.binding.id, actorUserId,
        deviceId: original.session.deviceId, expectedHead: "a".repeat(40),
        allowedRelativePaths: f.scope.allowedRelativePaths, scopeApprovalId: f.scope.id,
        scopeDigest: f.scope.scopeDigest, requestId, requestDigest, sessionId: original.session.id,
        now: Date.now(),
      });
      const session = { ...original.session };
      const binding = { ...original.binding, goalVersion: 1, branch: "main" };
      const job = { ...original.job, status: "RUNNING", executionRunId: issued.lease.executionRunId,
        writerLeaseId: issued.lease.leaseId, repositoryObservationId: requestId,
        repositoryObservationDigest: requestDigest, repositoryObservationHead: issued.lease.expectedHead,
        repositoryObservationBranch: "main" };
      const scope = { ...f.scope, approvedByUserId: actorUserId };
      const goalVersion = { ...f.goalVersion, version: 1 };
      const custodyScope = { organizationId, workspaceId, repositoryBindingId: binding.id };
      const ledger = original.writerLeaseCustody;
      const auditRows = async () => (await ledger.listEvents(custodyScope)).map((event, index) => {
        const schemaVersion = event.integrationProof !== undefined ? 7 : event.terminal?.candidateContentDigest !== undefined ? 6
          : event.terminal?.testSummary !== undefined || event.terminal?.buildSummary !== undefined ? 5
          : event.terminal?.executionStatus ? 4 : event.admission?.sessionId ? 3 : event.admission ? 2 : 1;
        return { id: String(index), organizationId, resourceType: "WRITER_LEASE", resourceId: binding.id,
          action: event.action, actorUserId: event.actorUserId, createdAt: new Date(event.occurredAt),
          metadata: { schemaVersion, action: event.action, organizationId, workspaceId, repositoryBindingId: binding.id,
            lease: event.lease, occurredAt: event.occurredAt, currentEpoch: event.currentEpoch,
            currentFencingToken: event.currentFencingToken, recovery: event.recovery, terminal: event.terminal,
            ...(event.admission ? { admission: event.admission } : {}),
            ...(event.integrationProof ? { integrationProof: event.integrationProof } : {}) } };
      });
      const tx: any = {
        ...original.tx,
        controlSession: { findUnique: async () => session },
        goalRepoBinding: { findUnique: async () => binding },
        goalVersion: { findUnique: async () => goalVersion },
        executionScopeApprovalVersion: { findUnique: async () => scope, findMany: async () => [{ id: scope.id }] },
        engineeringExecutionJob: { findUnique: async ({ where }: any) => where.id === job.id ? job : f.predecessorJob },
        auditEvent: { findMany: auditRows },
      };
      const prisma = { ...tx, $transaction: async (callback: (tx: any) => unknown) => callback(tx) };
      app = buildCloudApp({
        nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId: actorUserId, membershipId }),
        providerStore: new InMemoryProviderCandidateStore([]),
        deviceStore: { getDevice: async () => ({ id: session.deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" }) } as any,
        controlPlaneStore: { getSession: async () => session } as any,
        engineeringIntentPrisma: prisma as any,
        writerLeaseCustody: ledger,
        desktopConcurrencyStore: { listDevices: async () => [{ deviceId: session.deviceId, status: "ACTIVE", leaseActive: true, desktopLeaseExpiresAt: Date.now() + 60_000 }] } as any,
        resolveMembership: async () => ({ membershipActive: true, membershipId, userId: actorUserId, role: "workspace_member" }),
      } as any);
      const token = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
      const url = `/v1/engineering-execution-jobs/${job.id}/recovery-readback?workspaceId=${workspaceId}&sessionId=${session.id}&executionRunId=${job.executionRunId}`;
      const before = await ledger.listEvents(custodyScope);
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ executionAuthority: false, automaticContinuation: false,
          noRunOrLeaseCreated: true, job: { jobId: job.id, executionRunId: job.executionRunId } });
      }
      expect(await ledger.listEvents(custodyScope)).toEqual(before);

      session.projectRef = "foreign-root";
      const rejected = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
      expect(await ledger.listEvents(custodyScope)).toEqual(before);

      session.projectRef = original.session.projectRef;
      const forged = await app.inject({ method: "GET", url: `${url}&verifiedSuccessorRootIntentId=${session.projectRef}`,
        headers: { authorization: `Bearer ${token}` } });
      expect(forged.statusCode).toBe(400);

      const originalDigest = goalVersion.contractDigest;
      goalVersion.contractDigest = "f".repeat(64);
      const changedVersion = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(changedVersion.statusCode).toBe(409);
      goalVersion.contractDigest = originalDigest;

      vi.setSystemTime(new Date(Date.parse(issued.lease.expiresAt) + 1));
      const refreshedToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
      const expired = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${refreshedToken}` } });
      expect(expired.statusCode).toBe(409);
      expect(await ledger.listEvents(custodyScope)).toEqual(before);
    } finally {
      await app?.close();
      vi.useRealTimers();
    }
  });

  it("rejects GoalVersion payload and digest changing together under the same version ID", async () => {
    const f = await lineageFixture();
    f.goalVersion.contractPayload = { ...f.goalVersion.contractPayload, objective: "A different Goal objective" };
    f.goalVersion.contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(f.goalVersion.contractPayload, 2)).digest("hex");
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it("rejects scope plan content drift even when its stored digests remain unchanged", async () => {
    const f = await lineageFixture();
    f.scope.planPayload = { ...f.scope.planPayload, action: "A different action" };
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it("rejects scope path drift even when the widened path contains the requested path", async () => {
    const f = await lineageFixture();
    f.scope.allowedRelativePaths = ["apps/cloud"];
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it("rejects expired successor authorization", async () => {
    const f = await lineageFixture();
    f.input.now = new Date("2026-12-01T00:00:00.000Z");
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it.each(["COMPLETED", "BLOCKED"])("rejects a Goal that is %s", async status => {
    const f = await lineageFixture();
    f.goal.status = status;
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it("rejects a predecessor whose Writer Lease remains active", async () => {
    const f = await lineageFixture("active");
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it("does not treat an orphan ledger fence as a normal predecessor release", async () => {
    const f = await lineageFixture("orphan_fenced");
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
    await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, f.producerInput))
      .rejects.toMatchObject({ code: "SUCCESSOR_PREDECESSOR_LEASE_NOT_CLOSED" });
  });

  it.each(["unbound", "child-as-project-ref"] as const)("refuses a V3 child without its Job when the session is %s", async projectRefState => {
    const f = await lineageFixture();
    const session = { ...f.input.session, projectRef: projectRefState === "unbound" ? null : f.input.job.intentId };
    const tx = { ...f.input.tx,
      controlSession: { findUnique: async () => session },
      engineeringExecutionJob: { findUnique: async () => null },
    };
    await expect(assertEngineeringExecutionJobAdmissionEligible(tx, {
      organizationId: f.input.organizationId,
      workspaceId: f.input.workspaceId,
      sessionId: session.id,
      deviceId: session.deviceId,
      intentId: f.input.job.intentId,
      goalId: f.input.job.goalId,
      repositoryBindingId: f.input.job.repositoryBindingId,
      writerLeaseCustody: f.input.writerLeaseCustody,
      now: f.input.now,
      requestId: "fixture-admission",
      requestDigest: "1".repeat(64),
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED" });
  });

  it("keeps the existing root direct-admission path available when it has no Job", async () => {
    const f = await lineageFixture();
    const tx = { ...f.input.tx, engineeringExecutionJob: { findUnique: async () => null } };
    await expect(assertEngineeringExecutionJobAdmissionEligible(tx, {
      organizationId: f.input.organizationId, workspaceId: f.input.workspaceId,
      sessionId: f.input.session.id, deviceId: f.input.session.deviceId,
      intentId: f.input.session.projectRef, goalId: f.input.job.goalId,
      repositoryBindingId: f.input.job.repositoryBindingId, writerLeaseCustody: f.input.writerLeaseCustody,
      now: f.input.now, requestId: "fixture-root-admission", requestDigest: "2".repeat(64),
    })).resolves.toBeUndefined();
  });

  it.each(["CLAIMED", "RUNNING"] as const)("refuses a %s successor with a plan outside the verified Writer slice", async status => {
    const f = await lineageFixture();
    const session = { ...f.input.session, projectRef: f.input.job.intentId };
    const job = { ...f.input.job, status, executionRunId: status === "RUNNING" ? randomUUID() : null,
      repositoryObservationId: "fixture-admission", repositoryObservationDigest: "1".repeat(64) };
    const tx = { ...f.input.tx, controlSession: { findUnique: async () => session },
      engineeringExecutionJob: { findUnique: async () => job } };
    await expect(assertEngineeringExecutionJobAdmissionEligible(tx, {
      organizationId: f.input.organizationId, workspaceId: f.input.workspaceId,
      sessionId: session.id, deviceId: session.deviceId, intentId: job.intentId,
      goalId: job.goalId, repositoryBindingId: job.repositoryBindingId,
      writerLeaseCustody: f.input.writerLeaseCustody, now: f.input.now,
      requestId: "fixture-admission", requestDigest: "1".repeat(64),
    })).rejects.toMatchObject({ code: "SUCCESSOR_EXECUTION_PLAN_UNSUPPORTED" });
  });

  it("keeps an exact RUNNING root admission receipt reusable", async () => {
    const f = await lineageFixture();
    const job = { ...f.input.job, intentId: f.input.session.projectRef,
      intentRevisionId: f.lineage.rootIntentRevisionId, status: "RUNNING", executionRunId: randomUUID(),
      repositoryObservationId: "fixture-root-retry", repositoryObservationDigest: "2".repeat(64) };
    const tx = { ...f.input.tx, engineeringExecutionJob: { findUnique: async () => job } };
    await expect(assertEngineeringExecutionJobAdmissionEligible(tx, {
      organizationId: f.input.organizationId, workspaceId: f.input.workspaceId,
      sessionId: f.input.session.id, deviceId: f.input.session.deviceId, intentId: job.intentId,
      goalId: job.goalId, repositoryBindingId: job.repositoryBindingId,
      writerLeaseCustody: f.input.writerLeaseCustody, now: f.input.now,
      requestId: "fixture-root-retry", requestDigest: "2".repeat(64),
    })).resolves.toBeUndefined();
  });

  it("rejects another predecessor Run and a tampered child payload", async () => {
    const f = await lineageFixture();
    f.predecessorJob.executionRunId = randomUUID();
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
    f.predecessorJob.executionRunId = f.predecessorJob.terminalResult.executionRunId;
    f.childRevision.payload = { ...f.childRevision.payload, requestedPaths: ["apps/cloud/src/other"] };
    await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
  });

  it.each(["changedPathsDigest", "candidateContentDigest", "finalHead"] as const)(
    "rejects a predecessor Job whose %s differs from its release ledger", async field => {
      const f = await lineageFixture();
      f.predecessorJob.terminalResult[field] = field === "finalHead" ? "f".repeat(40) : "f".repeat(64);
      await expect(verifyGoalContinuationSuccessorJobLineageV1(f.input)).resolves.toBeNull();
    },
  );

  it("reuses an exact durable successor and rejects changed content under the same stable identity", async () => {
    const f = await lineageFixture();
    const exact = await createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, f.producerInput);
    expect(exact.state).toBe("REUSED");
    expect(exact.job.id).toBe(f.input.job.id);

    const changedLineage = createGoalContinuationSuccessorLineageV1({
      ...f.lineage,
      dispatchPlan: [{ ...f.lineage.dispatchPlan[0], strategyId: "strategy:changed" }],
    });
    expect(changedLineage.successorIntentId).toBe(f.lineage.successorIntentId);
    const changedCandidate = { ...f.producerInput.candidate, dispatchPlanDigest: changedLineage.dispatchPlanDigest,
      readyLanes: changedLineage.dispatchPlan, lineage: changedLineage };
    await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, { ...f.producerInput, candidate: changedCandidate }))
      .rejects.toMatchObject({ code: "SUCCESSOR_INTENT_IDENTITY_CONFLICT" });
  });

  it.each(["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId"] as const)(
    "rejects a candidate projected for a different %s", async key => {
      const f = await lineageFixture();
      const candidate = { ...f.producerInput.candidate, scope: { ...f.producerInput.candidate.scope, [key]: randomUUID() } };
      await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, { ...f.producerInput, candidate }))
        .rejects.toMatchObject({ code: "SUCCESSOR_CANDIDATE_LINEAGE_MISMATCH" });
    },
  );

  it.each(["writerLeaseId", "writerEpoch", "writerFencingToken"] as const)(
    "rejects a candidate whose %s differs from the released custody", async key => {
      const f = await lineageFixture();
      const candidate = { ...f.producerInput.candidate, scope: { ...f.producerInput.candidate.scope, [key]: key === "writerLeaseId" ? "other-lease" : 99 } };
      await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, { ...f.producerInput, candidate }))
        .rejects.toMatchObject({ code: "SUCCESSOR_PREDECESSOR_LEASE_NOT_CLOSED" });
    },
  );

  it("rejects candidate content that matches the Job but not the immutable terminal ledger", async () => {
    const f = await lineageFixture();
    f.predecessorJob.terminalResult.candidateContentDigest = "f".repeat(64);
    const candidate = { ...f.producerInput.candidate, scope: { ...f.producerInput.candidate.scope, candidateContentDigest: "f".repeat(64) } };
    await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, { ...f.producerInput, candidate }))
      .rejects.toMatchObject({ code: "SUCCESSOR_TERMINAL_LEDGER_MISMATCH" });
  });

  it("rejects a terminal Job whose changed-path digest does not match the ledger", async () => {
    const f = await lineageFixture();
    f.predecessorJob.terminalResult.changedPathsDigest = "f".repeat(64);
    await expect(createGoalContinuationSuccessorIntentJobInTransaction(f.input.tx, f.producerInput))
      .rejects.toMatchObject({ code: "SUCCESSOR_TERMINAL_LEDGER_MISMATCH" });
  });
});
