import { createHash, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  canonicalGoalVersionBytes, computeWriterLeaseDigest, createGoalContinuationSuccessorIntentV3,
  createGoalContinuationSuccessorLineageV1, engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2,
  goalContinuationSuccessorAuthorizationDigestV1, parseEngineeringIntentV3,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore, type ValidatedCloudIdentity } from "../src/providerBinding.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { InMemoryWriterLeaseCustodyStore, PrismaWriterLeaseCustodyStore, issueWriterLeaseWithinLockedTransaction,
  recordWriterLeaseTerminal, releaseWriterLease } from "../src/writerLeaseRecoveryService.js";
import { canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "../src/executionScopeApprovalService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
// Test rows and append-only audit events are intentionally retained. Never
// point this fixture at a network or non-disposable database.
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!new Set(["localhost", "127.0.0.1", "::1", "[::1]"]).has(url.hostname)
      || !decodeURIComponent(url.pathname).startsWith("/planloop_m2c_test_")) {
    throw new Error("TEST_DATABASE_URL must point to a disposable local planloop_m2c_test_* database");
  }
}
const clients: PrismaClient[] = [];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function client(): PrismaClient {
  if (!databaseUrl) throw new Error("A disposable local TEST_DATABASE_URL is required");
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  clients.push(prisma);
  return prisma;
}

async function createFixture(prisma: PrismaClient) {
  const identity = await createPrismaFixture(prisma);
  const deviceId = randomUUID();
  const repositoryId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const goalVersionId = randomUUID();
  const bindingId = randomUUID();
  const scopeId = randomUUID();
  const planVersionId = randomUUID();
  const intentId = `recovery-${randomUUID()}`;
  const revisionId = `revision-${randomUUID()}`;
  const jobId = randomUUID();
  const runId = randomUUID();
  const requestId = randomUUID();
  const requestDigest = "c".repeat(64);
  const expectedHead = "a".repeat(40);
  const paths = ["apps/cloud/src"];
  const started = Date.now();

  await prisma.device.create({ data: {
    id: deviceId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    membershipId: identity.membershipId, publicKeyPem: "disposable-recovery-test", publicKeyHash: sha256(deviceId),
    status: "ACTIVE", desktopLeaseExpiresAt: new Date(started + 120_000),
  } });
  await prisma.logicalRepository.create({ data: {
    id: repositoryId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    logicalKey: `recovery-${repositoryId}`, displayName: "Disposable Recovery Fixture",
    normalizedRemoteIdentity: `https://example.test/${repositoryId}`, defaultBranch: "main", status: "ACTIVE",
  } });
  await prisma.controlSession.create({ data: {
    id: sessionId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    membershipId: identity.membershipId, deviceId, repositoryId, projectRef: intentId,
    activeGoalRef: `goal-${goalId}`, authorityRevision: 1, status: "ACTIVE",
  } });
  await prisma.goal.create({ data: {
    id: goalId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    codexGoalId: `recovery-${goalId}`, createdByUserId: identity.userId,
  } });
  await prisma.goalVersion.create({ data: {
    id: goalVersionId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    goalId, version: 1, status: "ACTIVE", contractPayload: {}, contractDigest: sha256("{}"),
    contractSchemaVersion: 1, createdByUserId: identity.userId,
  } });
  await prisma.goalRepoBinding.create({ data: {
    id: bindingId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: `goal-${goalId}`,
    repositoryId, canonicalRemoteIdentity: `https://example.test/${repositoryId}`, branch: "main",
    inheritedHead: expectedHead, inheritedStatusDigest: "b".repeat(64), authorityRevision: 2,
    boundByUserId: identity.userId,
  } });
  await prisma.controlSession.update({ where: { id: sessionId }, data: {
    currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: identity.organizationId,
    currentGoalRepoBindingWorkspaceId: identity.workspaceId, authorityRevision: 2,
  } });
  const plan = canonicalizeExecutionPlanPayload({ steps: [{ id: "verify", command: "fixture" }] });
  const planDigest = executionPlanDigest(plan.bytes);
  const scopeDigest = executionScopeDigest({
    organizationId: identity.organizationId, workspaceId: identity.workspaceId, goalId, goalVersionId,
    repositoryBindingId: bindingId, planVersionId, planDigest, scopeVersion: 1, allowedRelativePaths: paths,
  });
  await prisma.executionScopeApprovalVersion.create({ data: {
    id: scopeId, organizationId: identity.organizationId, workspaceId: identity.workspaceId, goalId, goalVersionId,
    repositoryBindingId: bindingId, planVersionId, planPayload: plan.payload as Prisma.InputJsonValue,
    planDigest, scopeVersion: 1, allowedRelativePaths: paths, scopeDigest, status: "ACTIVE", approvedByUserId: identity.userId,
  } });
  await prisma.engineeringIntent.create({ data: {
    id: intentId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    currentRevision: 1, currentState: "INTENT_READY", goalId, createdByUserId: identity.userId,
  } });
  await prisma.engineeringIntentRevision.create({ data: {
    id: revisionId, intentId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    revisionNumber: 1, payload: {}, payloadDigest: sha256("{}"), reason: "HUMAN_REQUIREMENT_CHANGED", recordedByUserId: identity.userId,
  } });
  const custody = new PrismaWriterLeaseCustodyStore(prisma);
  const custodyScope = { organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    repositoryBindingId: bindingId, actorUserId: identity.userId };
  const issued = await custody.withScopeLock(custodyScope, locked => issueWriterLeaseWithinLockedTransaction(locked, {
    ...custodyScope, actorUserId: identity.userId, deviceId, executionRunId: runId, expectedHead,
    allowedRelativePaths: paths, scopeApprovalId: scopeId, scopeDigest, requestId, requestDigest,
    sessionId, now: started, leaseTtlMs: 120_000,
  }));
  await prisma.engineeringExecutionJob.create({ data: {
    id: jobId, organizationId: identity.organizationId, workspaceId: identity.workspaceId, intentId,
    intentRevisionId: revisionId, goalId, goalVersionId, repositoryBindingId: bindingId, repositoryId,
    targetDeviceId: deviceId, executionRunId: runId, status: "RUNNING", repositoryObservationId: requestId,
    repositoryObservationDigest: requestDigest, repositoryObservationHead: expectedHead,
    repositoryObservationBranch: "main", writerLeaseId: issued.lease.leaseId,
    claimedAt: new Date(started), startedAt: new Date(started),
  } });
  return { identity, jobId, runId, requestId, intentId, sessionId, bindingId, custodyScope };
}

/** Full, synthetic successor lineage persisted to a disposable PostgreSQL. */
async function createSuccessorFixture(prisma: PrismaClient) {
  const identity = await createPrismaFixture(prisma);
  const { organizationId, workspaceId, membershipId, userId } = identity;
  const deviceId = randomUUID(), repositoryId = randomUUID(), sessionId = randomUUID();
  const goalId = randomUUID(), goalVersionId = randomUUID(), bindingId = randomUUID();
  const scopeId = randomUUID(), planVersionId = randomUUID();
  const rootIntentId = `root-${randomUUID()}`, rootRevisionId = `revision-${randomUUID()}`;
  const predecessorJobId = randomUUID(), predecessorRunId = randomUUID();
  const predecessorLeaseId = randomUUID(), jobId = randomUUID(), runId = randomUUID(), requestId = randomUUID();
  const started = Date.now(), expectedHead = "a".repeat(40), requestDigest = "b".repeat(64);
  const terminalProofDigest = "c".repeat(64), candidateContentDigest = "d".repeat(64), changedPathsDigest = "e".repeat(64);
  const paths = ["apps/cloud/src"];
  const authorization = { contractVersion: 1 as const, mode: "SAME_GOAL_BOUNDED" as const,
    expiresAt: new Date(started + 3_600_000).toISOString(), maxSuccessorJobs: 2,
    allowedCapabilities: ["LOCAL_REPO_READONLY"] };
  const root = parseEngineeringIntentV3({
    kind: "planloop.engineering-intent", version: 3, intentId: rootIntentId, state: "INTENT_READY",
    originalHumanIntentReference: "isolated-successor-recovery", problem: "A previous job finished.",
    desiredOutcome: "Read the original successor run.", currentReality: "A successor holds a test lease.",
    targetCapability: "Authenticated recovery readback.", engineeringDelta: "Read one existing run.",
    requestedPaths: paths, nonGoals: [], acceptance: [{ criterionId: "recovery", description: "The same run is read.", required: true,
      verification: { verifierId: "fixture", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {},
        expectedResult: { outcome: "PASS" }, freeFormCommand: false } }], assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
    revisionIdentity: { revisionId: rootRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "goal.scope", statement: "Remain in scope.", semanticClass: "INVARIANT", closureBlocking: true }],
    successorExecutionV1: authorization,
  });
  const rootDigest = engineeringIntentDigest(root);
  const goalContract = engineeringIntentToGoalContractPayloadV2(root);
  const goalDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalContract, 2)).digest("hex");
  const plan = canonicalizeExecutionPlanPayload({ schema: "planloop.execution-plan", version: 2,
    action: "Continue the authorized Goal", operationClass: "SOURCE_MUTATION", successorExecutionV1: authorization });
  const planDigest = executionPlanDigest(plan.bytes);
  const scopeDigest = executionScopeDigest({ organizationId, workspaceId, goalId, goalVersionId,
    repositoryBindingId: bindingId, planVersionId, planDigest, scopeVersion: 1, allowedRelativePaths: paths });
  const lineage = createGoalContinuationSuccessorLineageV1({
    rootIntentId, rootIntentRevisionId: rootRevisionId, rootIntentPayloadDigest: rootDigest,
    predecessorJobId, predecessorRunId, predecessorTerminalProofDigest: terminalProofDigest,
    goalId, goalVersionId, goalVersionDigest: goalDigest, repositoryId, repositoryBindingId: bindingId,
    authorityRevision: 1, executionScopeApprovalId: scopeId, scopeDigest,
    authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(authorization), sourceGraphDigest: "f".repeat(64),
    dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [],
      scope: paths, requiredCapabilities: ["LOCAL_REPO_READONLY"], materialGate: false }],
  });
  const child = createGoalContinuationSuccessorIntentV3(root, lineage);
  const childDigest = engineeringIntentDigest(child);

  await prisma.device.create({ data: { id: deviceId, organizationId, workspaceId, membershipId,
    publicKeyPem: "isolated-successor-recovery", publicKeyHash: sha256(deviceId), status: "ACTIVE",
    desktopLeaseExpiresAt: new Date(started + 3_600_000) } });
  await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId, workspaceId,
    logicalKey: `successor-${repositoryId}`, displayName: "Isolated successor recovery", status: "ACTIVE",
    normalizedRemoteIdentity: `https://example.test/${repositoryId}`, defaultBranch: "main" } });
  await prisma.goal.create({ data: { id: goalId, organizationId, workspaceId,
    codexGoalId: `successor-${goalId}`, createdByUserId: userId } });
  await prisma.goalVersion.create({ data: { id: goalVersionId, organizationId, workspaceId, goalId, version: 1,
    status: "ACTIVE", contractPayload: goalContract as unknown as Prisma.InputJsonValue, contractDigest: goalDigest,
    contractSchemaVersion: 2, createdByUserId: userId } });
  await prisma.controlSession.create({ data: { id: sessionId, organizationId, workspaceId, membershipId, deviceId,
    projectRef: rootIntentId, repositoryId, activeGoalRef: rootIntentId, authorityRevision: 1, status: "ACTIVE" } });
  await prisma.goalRepoBinding.create({ data: { id: bindingId, organizationId, workspaceId, sessionId, goalId,
    goalVersionId, goalVersion: 1, legacyActiveGoalRef: rootIntentId, repositoryId,
    canonicalRemoteIdentity: `https://example.test/${repositoryId}`, branch: "main", inheritedHead: expectedHead,
    inheritedStatusDigest: "9".repeat(64), authorityRevision: 1, boundByUserId: userId } });
  await prisma.controlSession.update({ where: { id: sessionId }, data: { currentGoalRepoBindingId: bindingId,
    currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId } });
  await prisma.executionScopeApprovalVersion.create({ data: { id: scopeId, organizationId, workspaceId, goalId,
    goalVersionId, repositoryBindingId: bindingId, planVersionId, planPayload: plan.payload as Prisma.InputJsonValue,
    planDigest, scopeVersion: 1, allowedRelativePaths: paths, scopeDigest, status: "ACTIVE", approvedByUserId: userId } });
  for (const item of [root, child]) {
    const digest = engineeringIntentDigest(item);
    await prisma.engineeringIntent.create({ data: { id: item.intentId, organizationId, workspaceId, goalId,
      currentRevision: 1, currentState: "INTENT_READY", frozenScopeDigest: digest, createdByUserId: userId } });
    await prisma.engineeringIntentRevision.create({ data: { id: item.revisionIdentity.revisionId, intentId: item.intentId,
      organizationId, workspaceId, revisionNumber: 1, payload: item as unknown as Prisma.InputJsonValue,
      payloadDigest: digest, reason: "HUMAN_REQUIREMENT_CHANGED", recordedByUserId: userId } });
  }

  const predecessorLease = { contractVersion: 1 as const, messageType: "writer.lease" as const, leaseId: predecessorLeaseId,
    ownerId: deviceId, repositoryBindingId: bindingId, executionRunId: predecessorRunId, scopeDigest, expectedHead,
    allowedRelativePaths: paths, issuedAt: new Date(started - 10_000).toISOString(),
    expiresAt: new Date(started + 60_000).toISOString(), renewBy: new Date(started + 50_000).toISOString(), epoch: 1, fencingToken: 1 };
  const terminal = { terminalProofDigest, canonicalHead: expectedHead, changedPathsDigest, candidateContentDigest,
    executionStatus: "completed" as const };
  await prisma.engineeringExecutionJob.create({ data: { id: predecessorJobId, organizationId, workspaceId,
    intentId: rootIntentId, intentRevisionId: rootRevisionId, goalId, goalVersionId, repositoryBindingId: bindingId,
    repositoryId, targetDeviceId: deviceId, executionRunId: predecessorRunId, writerLeaseId: predecessorLeaseId,
    repositoryObservationId: randomUUID(), repositoryObservationDigest: "6".repeat(64),
    repositoryObservationHead: expectedHead, repositoryObservationBranch: "main",
    claimedAt: new Date(started - 12_000), startedAt: new Date(started - 10_000),
    status: "COMPLETED", terminalAt: new Date(started - 8_000), terminalResult: {
      jobId: predecessorJobId, executionRunId: predecessorRunId, deviceId, repositoryId, repositoryBindingId: bindingId,
      status: "COMPLETED", terminalProofDigest, candidateContentDigest, changedPathsDigest, finalHead: expectedHead,
      changedPaths: ["apps/cloud/src/fixture.ts"], testSummary: "fixture", buildSummary: "fixture", failureReason: null,
      evidenceReference: `writer-lease-release:${predecessorLeaseId}:${terminalProofDigest}`,
      terminalAt: new Date(started - 8_000).toISOString(),
    } } });
  // Generate a valid predecessor release using the existing fixture custody
  // service, then persist those exact audit events via the real Prisma store.
  const seed = new InMemoryWriterLeaseCustodyStore();
  seed.seedLease({ organizationId, workspaceId, lease: predecessorLease });
  const lock = { organizationId, workspaceId, repositoryBindingId: bindingId, leaseId: predecessorLeaseId,
    expectedEpoch: 1, expectedFencingToken: 1, expectedLeaseDigest: computeWriterLeaseDigest(predecessorLease) };
  await recordWriterLeaseTerminal(seed, { ...lock, ...terminal, now: started - 8_000 });
  const proofRequest = { ...lock, goalId, jobId: predecessorJobId, executionRunId: predecessorRunId,
    terminalProofDigest, candidateContentDigest, integrationCustodyRevision: 1 };
  seed.setIntegrationProofForTests({ organizationId, workspaceId, repositoryBindingId: bindingId, goalId,
    jobId: predecessorJobId, executionRunId: predecessorRunId, writerLeaseId: predecessorLeaseId, writerEpoch: 1,
    writerFencingToken: 1, terminalProofDigest, candidateContentDigest, custodyId: randomUUID(), revision: 1,
    decisionDigest: "8".repeat(64), observedAt: new Date(started - 7_500).toISOString() });
  await releaseWriterLease(seed, { ...lock, ...terminal, integrationProofRequest: proofRequest, now: started - 7_000 });
  const custody = new PrismaWriterLeaseCustodyStore(prisma);
  const custodyScope = { organizationId, workspaceId, repositoryBindingId: bindingId, actorUserId: userId };
  // Force identical wall-clock milliseconds to cover the real database's
  // timestamp collision; no event should be ordered by its random UUID.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(started);
  try {
    for (const event of await seed.listEvents(custodyScope)) await custody.appendEvent(event);
  } finally {
    vi.useRealTimers();
  }
  const persistedRows = await prisma.auditEvent.findMany({ where: { organizationId, resourceType: "WRITER_LEASE", resourceId: bindingId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  expect(persistedRows.map(row => row.action)).toEqual(["WRITER_LEASE_ISSUED", "WRITER_LEASE_TERMINAL_RECORDED", "WRITER_LEASE_RELEASED"]);
  expect(new Set(persistedRows.map(row => row.createdAt.getTime())).size).toBe(persistedRows.length);
  const issued = await custody.withScopeLock(custodyScope, locked => issueWriterLeaseWithinLockedTransaction(locked, {
    ...custodyScope, actorUserId: userId, deviceId, executionRunId: runId, expectedHead, allowedRelativePaths: paths,
    scopeApprovalId: scopeId, scopeDigest, requestId, requestDigest, sessionId, now: started, leaseTtlMs: 120_000 }));
  await prisma.engineeringExecutionJob.create({ data: { id: jobId, organizationId, workspaceId, intentId: child.intentId,
    intentRevisionId: child.revisionIdentity.revisionId, goalId, goalVersionId, repositoryBindingId: bindingId,
    repositoryId, targetDeviceId: deviceId, executionRunId: runId, status: "RUNNING", repositoryObservationId: requestId,
    repositoryObservationDigest: requestDigest, repositoryObservationHead: expectedHead, repositoryObservationBranch: "main",
    writerLeaseId: issued.lease.leaseId, claimedAt: new Date(started), startedAt: new Date(started) } });
  return { identity, jobId, runId, sessionId, bindingId, childIntentId: child.intentId, rootIntentId, goalVersionId,
    issuedLease: issued.lease, custodyScope };
}

describe.skipIf(!databaseUrl)("PostgreSQL recovery readback persistence", () => {
  afterAll(async () => { await Promise.all(clients.map(prisma => prisma.$disconnect())); });

  it("uses persisted Prisma rows and audit custody across client restart, rejecting drift and duplicate authority", async () => {
    const writer = client();
    const f = await createFixture(writer);
    await writer.$disconnect();
    const reader = client();
    const custody = new PrismaWriterLeaseCustodyStore(reader);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(f.identity.organizationId, { userId: f.identity.userId, membershipId: f.identity.membershipId }),
      providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(reader),
      controlPlaneStore: new PrismaControlPlaneStore(reader), desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(reader),
      engineeringIntentPrisma: reader, writerLeaseCustody: custody,
      resolveMembership: async (validated: ValidatedCloudIdentity, workspaceId: string) => {
        if (validated.organizationId !== f.identity.organizationId || validated.claims.pl_user !== f.identity.userId
          || validated.claims.pl_membership !== f.identity.membershipId) return { membershipActive: false };
        const membership = await reader.membership.findUnique({ where: { id_workspaceId: { id: f.identity.membershipId, workspaceId } } });
        return { membershipActive: membership?.status === "ACTIVE", membershipId: membership?.id, userId: membership?.userId, role: "workspace_member" };
      },
    } as any);
    try {
      const token = await issueNativeApiTestBearer(f.identity.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
      const url = `/v1/engineering-execution-jobs/${f.jobId}/recovery-readback?workspaceId=${f.identity.workspaceId}&sessionId=${f.sessionId}&executionRunId=${f.runId}`;
      const before = await custody.listEvents(f.custodyScope);
      const jobCountBefore = await reader.engineeringExecutionJob.count({ where: {
        organizationId: f.identity.organizationId, workspaceId: f.identity.workspaceId, repositoryBindingId: f.bindingId,
      } });
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ executionAuthority: false, automaticContinuation: false,
          noRunOrLeaseCreated: true, admission: { requestId: f.requestId, reused: true } });
      }
      expect(await custody.listEvents(f.custodyScope)).toEqual(before);
      expect(await reader.engineeringExecutionJob.count({ where: {
        organizationId: f.identity.organizationId, workspaceId: f.identity.workspaceId, repositoryBindingId: f.bindingId,
      } })).toBe(jobCountBefore);
      expect(await reader.engineeringExecutionJob.findUnique({ where: { id: f.jobId } })).toMatchObject({ status: "RUNNING", executionRunId: f.runId });
      const forged = await app.inject({ method: "GET", url: `${url}&verifiedSuccessorRootIntentId=forged`, headers: { authorization: `Bearer ${token}` } });
      expect(forged.statusCode).toBe(400);

      const wrongActor = await issueNativeApiTestBearer(f.identity.organizationId, randomUUID(), { membershipId: f.identity.membershipId });
      const unauthorized = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${wrongActor}` } });
      expect(unauthorized.statusCode).toBe(403);

      await reader.controlSession.update({ where: { id: f.sessionId }, data: { projectRef: "foreign-root" } });
      const foreignRoot = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(foreignRoot.statusCode).toBe(409);
      expect(foreignRoot.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
      await reader.controlSession.update({ where: { id: f.sessionId }, data: { projectRef: f.intentId } });

      await reader.engineeringIntent.update({ where: { id: f.intentId }, data: { currentRevision: 2 } });
      const stale = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({ error: "RECOVERY_INTENT_REVISION_STALE" });
      expect(await custody.listEvents(f.custodyScope)).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it("recovers a persisted successor with real lineage and fencing, rejecting forged roots and expired authority", async () => {
    const writer = client();
    const f = await createSuccessorFixture(writer);
    await writer.$disconnect();
    const reader = client();
    const custody = new PrismaWriterLeaseCustodyStore(reader);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(f.identity.organizationId, { userId: f.identity.userId, membershipId: f.identity.membershipId }),
      providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(reader),
      controlPlaneStore: new PrismaControlPlaneStore(reader), desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(reader),
      engineeringIntentPrisma: reader, writerLeaseCustody: custody,
      resolveMembership: async (validated: ValidatedCloudIdentity, workspaceId: string) => {
        if (validated.organizationId !== f.identity.organizationId || validated.claims.pl_user !== f.identity.userId
          || validated.claims.pl_membership !== f.identity.membershipId) return { membershipActive: false };
        const membership = await reader.membership.findUnique({ where: { id_workspaceId: { id: f.identity.membershipId, workspaceId } } });
        return { membershipActive: membership?.status === "ACTIVE", membershipId: membership?.id, userId: membership?.userId, role: "workspace_member" };
      },
    } as any);
    try {
      const token = await issueNativeApiTestBearer(f.identity.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
      const url = `/v1/engineering-execution-jobs/${f.jobId}/recovery-readback?workspaceId=${f.identity.workspaceId}&sessionId=${f.sessionId}&executionRunId=${f.runId}`;
      const before = await custody.listEvents(f.custodyScope);
      const jobCountBefore = await reader.engineeringExecutionJob.count({ where: { repositoryBindingId: f.bindingId } });
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ executionAuthority: false, automaticContinuation: false,
          noRunOrLeaseCreated: true, job: { jobId: f.jobId, intentId: f.childIntentId, executionRunId: f.runId } });
      }
      expect(await custody.listEvents(f.custodyScope)).toEqual(before);
      expect(await reader.engineeringExecutionJob.count({ where: { repositoryBindingId: f.bindingId } })).toBe(jobCountBefore);
      const forged = await app.inject({ method: "GET", url: `${url}&verifiedSuccessorRootIntentId=${f.rootIntentId}`,
        headers: { authorization: `Bearer ${token}` } });
      expect(forged.statusCode).toBe(400);

      await reader.controlSession.update({ where: { id: f.sessionId }, data: { projectRef: "foreign-root" } });
      const crossRoot = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(crossRoot.statusCode).toBe(409);
      expect(crossRoot.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
      await reader.controlSession.update({ where: { id: f.sessionId }, data: { projectRef: f.rootIntentId } });

      const version = await reader.goalVersion.findUniqueOrThrow({ where: { id: f.goalVersionId } });
      await reader.goalVersion.update({ where: { id: f.goalVersionId }, data: { contractDigest: "7".repeat(64) } });
      const staleVersion = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(staleVersion.statusCode).toBe(409);
      await reader.goalVersion.update({ where: { id: f.goalVersionId }, data: { contractDigest: version.contractDigest } });

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.parse(f.issuedLease.expiresAt) + 1));
      const laterToken = await issueNativeApiTestBearer(f.identity.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
      const expired = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${laterToken}` } });
      expect(expired.statusCode).toBe(409);
      expect(await custody.listEvents(f.custodyScope)).toEqual(before);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });

  it("fails closed when legacy persisted lease events share an ambiguous append timestamp", async () => {
    const prisma = client();
    const f = await createFixture(prisma);
    const original = await prisma.auditEvent.findFirstOrThrow({ where: {
      organizationId: f.identity.organizationId, resourceType: "WRITER_LEASE", resourceId: f.bindingId,
    } });
    // Emulate old storage that used the same database millisecond for two
    // rows. Their random UUIDs cannot prove which append happened first.
    const duplicate = structuredClone(original.metadata) as { admission: { requestId: string } };
    duplicate.admission.requestId = randomUUID();
    await prisma.auditEvent.create({ data: { organizationId: original.organizationId, actorUserId: original.actorUserId,
      resourceType: original.resourceType, resourceId: original.resourceId, action: original.action,
      metadata: duplicate as Prisma.InputJsonValue, createdAt: original.createdAt } });
    const custody = new PrismaWriterLeaseCustodyStore(prisma);
    await expect(custody.listEvents(f.custodyScope)).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", httpStatus: 409 });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(f.identity.organizationId, { userId: f.identity.userId, membershipId: f.identity.membershipId }),
      providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(prisma),
      controlPlaneStore: new PrismaControlPlaneStore(prisma), desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
      engineeringIntentPrisma: prisma, writerLeaseCustody: custody,
      resolveMembership: async (validated: ValidatedCloudIdentity, workspaceId: string) => {
        if (validated.organizationId !== f.identity.organizationId || validated.claims.pl_user !== f.identity.userId
          || validated.claims.pl_membership !== f.identity.membershipId) return { membershipActive: false };
        const membership = await prisma.membership.findUnique({ where: { id_workspaceId: { id: f.identity.membershipId, workspaceId } } });
        return { membershipActive: membership?.status === "ACTIVE", membershipId: membership?.id, userId: membership?.userId, role: "workspace_member" };
      },
    } as any);
    try {
      const token = await issueNativeApiTestBearer(f.identity.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
      const url = `/v1/engineering-execution-jobs/${f.jobId}/recovery-readback?workspaceId=${f.identity.workspaceId}&sessionId=${f.sessionId}&executionRunId=${f.runId}`;
      const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" });
    } finally {
      await app.close();
    }
  });

  it("serializes concurrent retries without appending a second admission or Writer Lease", async () => {
    const firstClient = client();
    const f = await createFixture(firstClient);
    const firstStore = new PrismaWriterLeaseCustodyStore(firstClient);
    const initial = await firstStore.findAdmissionIssue({ organizationId: f.identity.organizationId, requestId: f.requestId });
    expect(initial?.admission).toBeDefined();
    const receipt = initial!.admission!;
    const scope = { ...f.custodyScope, actorUserId: f.identity.userId };
    const input = { ...scope, deviceId: initial!.lease.ownerId, executionRunId: initial!.lease.executionRunId,
      expectedHead: initial!.lease.expectedHead, allowedRelativePaths: initial!.lease.allowedRelativePaths,
      scopeApprovalId: receipt.scopeApprovalId, scopeDigest: receipt.scopeDigest, requestId: receipt.requestId,
      requestDigest: receipt.requestDigest, sessionId: receipt.sessionId, actorUserId: f.identity.userId };
    const secondStore = new PrismaWriterLeaseCustodyStore(client());
    const outcomes = await Promise.all([
      firstStore.withScopeLock(scope, locked => issueWriterLeaseWithinLockedTransaction(locked, input)),
      secondStore.withScopeLock(scope, locked => issueWriterLeaseWithinLockedTransaction(locked, input)),
    ]);
    expect(outcomes.map(result => result.reused)).toEqual([true, true]);
    expect(outcomes.every(result => result.lease.leaseId === initial!.lease.leaseId)).toBe(true);
    const after = await firstStore.listEvents(scope);
    expect(after).toHaveLength(1);
    expect(after[0].action).toBe("WRITER_LEASE_ISSUED");
  });
});
