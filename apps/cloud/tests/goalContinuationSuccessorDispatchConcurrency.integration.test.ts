import { createHash, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  canonicalGoalVersionBytes,
  computeWriterLeaseDigest,
  createGoalContinuationSuccessorLineageV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseEngineeringIntentV3,
} from "@planloop/shared-contracts";
import { createGoalContinuationSuccessorForCurrentSession } from "../src/goalContinuationSuccessorDispatchService.js";
import { readGoalContinuationTerminalAuthorityInTransaction } from "../src/candidateVerifierAuthorityService.js";
import { readGoalClaimGraphInTransaction } from "../src/claimEvidenceService.js";
import { compileGoalContinuationSuccessorCandidateV1 } from "../src/goalContinuationDagReevaluationV1.js";
import {
  createWriterLeaseLedgerReaderInTransaction,
  InMemoryWriterLeaseCustodyStore,
  issueWriterLeaseWithinLockedTransaction,
  PrismaWriterLeaseCustodyStore,
  readWriterLeaseCustody,
  recordWriterLeaseTerminal,
  releaseWriterLease,
} from "../src/writerLeaseRecoveryService.js";
import { canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "../src/executionScopeApprovalService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

vi.mock("../src/candidateVerifierAuthorityService.js", () => ({ readGoalContinuationTerminalAuthorityInTransaction: vi.fn() }));
vi.mock("../src/claimEvidenceService.js", () => ({ readGoalClaimGraphInTransaction: vi.fn() }));
vi.mock("../src/goalContinuationDagReevaluationV1.js", () => ({ compileGoalContinuationSuccessorCandidateV1: vi.fn() }));
vi.mock("../src/writerLeaseRecoveryService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/writerLeaseRecoveryService.js")>();
  return { ...original, createWriterLeaseLedgerReaderInTransaction: vi.fn(), readWriterLeaseCustody: vi.fn() };
});

const databaseUrl = process.env.TEST_DATABASE_URL;
const clients: PrismaClient[] = [];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function createClient(): PrismaClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required for PostgreSQL integration tests");
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  clients.push(prisma);
  return prisma;
}

describe.skipIf(!databaseUrl)("PostgreSQL concurrent successor dispatch", () => {
  afterAll(async () => { await Promise.all(clients.map(client => client.$disconnect())); });

  it("serializes two independent Prisma clients so one current Session creates only one open successor Job", async () => {
    vi.clearAllMocks();
    const firstClient = createClient();
    const secondClient = createClient();
    const identity = await createPrismaFixture(firstClient);
    const now = new Date();
    const goalId = randomUUID();
    const goalVersionId = randomUUID();
    const repositoryId = randomUUID();
    const repositoryBindingId = randomUUID();
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const rootIntentId = `root-${randomUUID()}`;
    const rootRevisionId = `root-revision-${randomUUID()}`;
    const predecessorJobId = randomUUID();
    const predecessorRunId = randomUUID();
    let writerLeaseId = "";
    const scopeApprovalId = randomUUID();
    const planVersionId = randomUUID();
    const authorization = {
      contractVersion: 1 as const,
      mode: "SAME_GOAL_BOUNDED" as const,
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      maxSuccessorJobs: 2,
      allowedCapabilities: ["LOCAL_REPO_READONLY"],
    };

    const rootPayload = parseEngineeringIntentV3({
      kind: "planloop.engineering-intent",
      version: 3,
      intentId: rootIntentId,
      state: "INTENT_READY",
      originalHumanIntentReference: `concurrency-${rootIntentId}`,
      problem: "A terminal Writer Job is ready for bounded continuation.",
      desiredOutcome: "Exactly one authorized successor Job is materialized.",
      currentReality: "Two Desktop claim requests may arrive together.",
      targetCapability: "PostgreSQL successor dispatch concurrency.",
      engineeringDelta: "Serialize duplicate dispatches for one current Session.",
      requestedPaths: ["apps/cloud/src"],
      nonGoals: [],
      acceptance: [{
        criterionId: "successor-concurrency",
        description: "Concurrent claims do not create duplicate successor Jobs.",
        required: true,
        verification: {
          verifierId: "planloop.integration",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: {},
          expectedResult: { outcome: "PASS" },
          freeFormCommand: false,
        },
      }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: rootRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      semanticRequirements: [{
        semanticId: "goal.scope",
        statement: "Keep continuation within the approved Goal scope.",
        semanticClass: "INVARIANT",
        closureBlocking: true,
      }],
      successorExecutionV1: authorization,
    });
    const rootDigest = engineeringIntentDigest(rootPayload);
    const goalContractPayload = engineeringIntentToGoalContractPayloadV2(rootPayload);
    const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalContractPayload, 2)).digest("hex");
    const authorizationDigest = goalContinuationSuccessorAuthorizationDigestV1(authorization);

    await firstClient.device.create({ data: {
      id: deviceId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      publicKeyPem: `postgres-successor-concurrency-${deviceId}`,
      publicKeyHash: sha256(deviceId),
      membershipId: identity.membershipId,
      status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    } });
    await firstClient.logicalRepository.create({ data: {
      id: repositoryId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      logicalKey: `successor-concurrency-${repositoryId}`,
      displayName: "Successor Dispatch Concurrency Integration",
      normalizedRemoteIdentity: `https://example.test/${repositoryId}`,
      defaultBranch: "main",
      status: "ACTIVE",
    } });
    await firstClient.membershipRepositoryAssignment.create({ data: {
      id: randomUUID(),
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      membershipId: identity.membershipId,
      repositoryId,
    } });
    await firstClient.goal.create({ data: {
      id: goalId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      codexGoalId: `successor-concurrency-${goalId}`,
      createdByUserId: identity.userId,
    } });
    await firstClient.goalVersion.create({ data: {
      id: goalVersionId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      goalId,
      version: 2,
      status: "ACTIVE",
      contractPayload: goalContractPayload as any,
      contractDigest: goalVersionDigest,
      contractSchemaVersion: 2,
      createdByUserId: identity.userId,
    } });
    await firstClient.controlSession.create({ data: {
      id: sessionId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      deviceId,
      membershipId: identity.membershipId,
      projectRef: rootIntentId,
      repositoryId,
      authorityRevision: 1,
      status: "ACTIVE",
    } });
    await firstClient.goalRepoBinding.create({ data: {
      id: repositoryBindingId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      sessionId,
      goalId,
      goalVersionId,
      goalVersion: 2,
      legacyActiveGoalRef: rootIntentId,
      repositoryId,
      canonicalRemoteIdentity: `https://example.test/${repositoryId}`,
      branch: "main",
      inheritedHead: "a".repeat(40),
      inheritedStatusDigest: "b".repeat(64),
      authorityRevision: 1,
      boundByUserId: identity.userId,
    } });
    await firstClient.controlSession.update({ where: { id: sessionId }, data: {
      currentGoalRepoBindingId: repositoryBindingId,
      currentGoalRepoBindingOrganizationId: identity.organizationId,
      currentGoalRepoBindingWorkspaceId: identity.workspaceId,
    } });
    await firstClient.engineeringIntent.create({ data: {
      id: rootIntentId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      currentRevision: 1,
      currentState: "INTENT_READY",
      frozenScopeDigest: rootDigest,
      goalId,
      createdByUserId: identity.userId,
    } });
    await firstClient.engineeringIntentRevision.create({ data: {
      id: rootRevisionId,
      intentId: rootIntentId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      revisionNumber: 1,
      payload: rootPayload as any,
      payloadDigest: rootDigest,
      reason: "HUMAN_REQUIREMENT_CHANGED",
      recordedByUserId: identity.userId,
    } });

    const executionPlan = canonicalizeExecutionPlanPayload({
      schema: "planloop.execution-plan",
      version: 2,
      action: "Continue the authorized Goal",
      operationClass: "SOURCE_MUTATION",
      successorExecutionV1: authorization,
    });
    const planDigest = executionPlanDigest(executionPlan.bytes);
    const allowedRelativePaths = ["apps/cloud/src"];
    const scopeDigest = executionScopeDigest({
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      planVersionId,
      planDigest,
      scopeVersion: 1,
      allowedRelativePaths,
    });
    await firstClient.executionScopeApprovalVersion.create({ data: {
      id: scopeApprovalId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      planVersionId,
      planPayload: executionPlan.payload as any,
      planDigest,
      scopeVersion: 1,
      allowedRelativePaths,
      scopeDigest,
      status: "ACTIVE",
      approvedByUserId: identity.userId,
    } });

    const predecessorTerminalAt = new Date(now.getTime() - 500);
    const predecessorStartedAt = new Date(now.getTime() - 5_000);
    const terminalProofDigest = "c".repeat(64);
    const candidateContentDigest = "d".repeat(64);
    const changedPathsDigest = "e".repeat(64);
    const finalHead = "f".repeat(40);
    const predecessorRequestId = `admission-${predecessorJobId}`;
    const predecessorRequestDigest = "2".repeat(64);
    const seed = new InMemoryWriterLeaseCustodyStore();
    const predecessorCustodyScope = { organizationId: identity.organizationId, workspaceId: identity.workspaceId,
      repositoryBindingId, actorUserId: identity.userId };
    const predecessorAdmission = await seed.withScopeLock(predecessorCustodyScope, locked => issueWriterLeaseWithinLockedTransaction(locked, {
      ...predecessorCustodyScope, actorUserId: identity.userId, deviceId, executionRunId: predecessorRunId,
      expectedHead: finalHead, allowedRelativePaths, scopeApprovalId, scopeDigest, requestId: predecessorRequestId,
      requestDigest: predecessorRequestDigest, sessionId, now: predecessorStartedAt.getTime(), leaseTtlMs: 60 * 60_000,
    }));
    const predecessorLease = predecessorAdmission.lease;
    writerLeaseId = predecessorLease.leaseId;
    await firstClient.engineeringExecutionJob.create({ data: {
      id: predecessorJobId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      intentId: rootIntentId,
      intentRevisionId: rootRevisionId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      repositoryId,
      targetDeviceId: deviceId,
      repositoryObservationId: predecessorRequestId,
      repositoryObservationDigest: predecessorRequestDigest,
      repositoryObservationHead: finalHead,
      repositoryObservationBranch: "main",
      executionRunId: predecessorRunId,
      writerLeaseId,
      status: "COMPLETED",
      createdAt: new Date(now.getTime() - 7_000),
      claimedAt: new Date(now.getTime() - 6_000),
      startedAt: predecessorStartedAt,
      terminalAt: predecessorTerminalAt,
      terminalResult: {
        jobId: predecessorJobId,
        executionRunId: predecessorRunId,
        deviceId,
        repositoryId,
        repositoryBindingId,
        status: "COMPLETED",
        finalHead,
        changedPaths: ["apps/cloud/src/engineeringExecutionJobService.ts"],
        changedPathsDigest,
        testSummary: "predecessor fixture completed",
        buildSummary: "predecessor fixture completed",
        failureReason: null,
        terminalProofDigest,
        candidateContentDigest,
        evidenceReference: `writer-lease-release:${writerLeaseId}:${terminalProofDigest}`,
        terminalAt: predecessorTerminalAt.toISOString(),
      } as any,
    } });
    const predecessorLeaseLock = { organizationId: identity.organizationId, workspaceId: identity.workspaceId,
      repositoryBindingId, leaseId: predecessorLease.leaseId, expectedEpoch: predecessorLease.epoch,
      expectedFencingToken: predecessorLease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(predecessorLease) };
    const terminal = { executionStatus: "completed" as const, canonicalHead: finalHead, terminalProofDigest,
      changedPathsDigest, candidateContentDigest, testSummary: "predecessor fixture completed", buildSummary: "predecessor fixture completed" };
    await recordWriterLeaseTerminal(seed, { ...predecessorLeaseLock, ...terminal, now: predecessorTerminalAt.getTime() });
    const integrationProofRequest = { ...predecessorLeaseLock, goalId, jobId: predecessorJobId, executionRunId: predecessorRunId,
      terminalProofDigest, candidateContentDigest, integrationCustodyRevision: 1 };
    seed.setIntegrationProofForTests({ organizationId: identity.organizationId, workspaceId: identity.workspaceId,
      repositoryBindingId, goalId, jobId: predecessorJobId, executionRunId: predecessorRunId,
      writerLeaseId: predecessorLease.leaseId, writerEpoch: predecessorLease.epoch, writerFencingToken: predecessorLease.fencingToken,
      terminalProofDigest, candidateContentDigest, custodyId: randomUUID(), revision: 1, decisionDigest: "8".repeat(64),
      observedAt: new Date(predecessorTerminalAt.getTime() + 50).toISOString() });
    await releaseWriterLease(seed, { ...predecessorLeaseLock, ...terminal, integrationProofRequest,
      now: predecessorTerminalAt.getTime() + 100 });
    const predecessorEvents = await seed.listEvents(predecessorCustodyScope);
    const persistentCustody = new PrismaWriterLeaseCustodyStore(firstClient);
    for (const event of predecessorEvents) await persistentCustody.appendEvent(event);

    const dispatchPlan = [{
      laneId: "writer:goal",
      mode: "WRITER" as const,
      strategyId: "strategy:writer",
      dependencies: [],
      scope: allowedRelativePaths,
      requiredCapabilities: ["LOCAL_REPO_READONLY"],
      materialGate: false as const,
    }];
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId,
      rootIntentRevisionId: rootRevisionId,
      rootIntentPayloadDigest: rootDigest,
      predecessorJobId,
      predecessorRunId,
      predecessorTerminalProofDigest: terminalProofDigest,
      goalId,
      goalVersionId,
      goalVersionDigest,
      repositoryId,
      repositoryBindingId,
      authorityRevision: 1,
      executionScopeApprovalId: scopeApprovalId,
      scopeDigest,
      authorizationDigest,
      sourceGraphDigest: "9".repeat(64),
      dispatchPlan,
    });
    const candidate = {
      schemaVersion: 1 as const,
      state: "READY" as const,
      executionAuthority: "NONE" as const,
      scope: {
        organizationId: identity.organizationId,
        workspaceId: identity.workspaceId,
        sessionId,
        membershipId: identity.membershipId,
        deviceId,
        goalId,
        goalVersionId,
        repositoryId,
        repositoryBindingId,
        authorityRevision: 1,
        jobId: predecessorJobId,
        executionRunId: predecessorRunId,
        writerLeaseId,
        writerEpoch: predecessorLease.epoch,
        writerFencingToken: predecessorLease.fencingToken,
        terminalProofDigest,
        candidateContentDigest,
      },
      readbackAt: now.toISOString(),
      sourceGraphDigest: lineage.sourceGraphDigest,
      authorizationDigest: lineage.authorizationDigest,
      dispatchPlanDigest: lineage.dispatchPlanDigest,
      readyLanes: lineage.dispatchPlan,
      blockers: [],
      lineage,
    } as any;
    const authority = {
      goalId,
      goalVersionId,
      repositoryBindingId,
      jobId: predecessorJobId,
      executionRunId: predecessorRunId,
      writerLeaseId,
      writerEpoch: predecessorLease.epoch,
      writerFencingToken: predecessorLease.fencingToken,
      goalContractPayload,
    };
    const releasedEvent = predecessorEvents.find(event => event.action === "WRITER_LEASE_RELEASED");
    if (!releasedEvent) throw new Error("the predecessor release event was not produced by the fixture custody ledger");

    vi.mocked(readGoalContinuationTerminalAuthorityInTransaction).mockResolvedValue(authority as any);
    vi.mocked(readGoalClaimGraphInTransaction).mockResolvedValue({} as any);
    vi.mocked(compileGoalContinuationSuccessorCandidateV1).mockReturnValue(candidate);
    vi.mocked(createWriterLeaseLedgerReaderInTransaction).mockReturnValue({ listEvents: async () => [releasedEvent] } as any);
    vi.mocked(readWriterLeaseCustody).mockResolvedValue({
      resolutionStatus: "FENCED",
      writerAuthority: "RELEASED",
      reason: "LEASE_RELEASED",
      lease: { leaseId: writerLeaseId, executionRunId: predecessorRunId, epoch: predecessorLease.epoch, fencingToken: predecessorLease.fencingToken },
    } as any);

    const input = {
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      actorUserId: identity.userId,
      actorMembershipId: identity.membershipId,
      sessionId,
      deviceId,
      writerLeaseCustody: {} as any,
      now,
    };
    const results = await Promise.all([
      createGoalContinuationSuccessorForCurrentSession({ prisma: firstClient, ...input }),
      createGoalContinuationSuccessorForCurrentSession({ prisma: secondClient, ...input }),
    ]);

    const openSuccessors = await firstClient.engineeringExecutionJob.findMany({
      where: {
        organizationId: identity.organizationId,
        workspaceId: identity.workspaceId,
        goalId,
        repositoryBindingId,
        status: { in: ["PENDING", "CLAIMED", "RUNNING"] },
      },
    });
    expect(results.filter(result => result.state === "CREATED"), JSON.stringify(results)).toHaveLength(1);
    expect(results.map(result => result.state).sort()).toEqual(["BLOCKED", "CREATED"]);
    expect(results.find(result => result.state === "BLOCKED")?.reason).toBe("SUCCESSOR_OR_PREDECESSOR_JOB_ALREADY_OPEN");
    expect(openSuccessors).toHaveLength(1);
    expect(openSuccessors[0]?.intentId).not.toBe(rootIntentId);
    const successorRevision = await firstClient.engineeringIntentRevision.findUnique({
      where: { intentId_revisionNumber: { intentId: openSuccessors[0]!.intentId, revisionNumber: 1 } },
    });
    expect((successorRevision?.payload as any)?.successorV1?.rootIntentId).toBe(rootIntentId);
  });
});
