import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  canonicalGoalVersionBytes, computePayloadDigest, computeWriterLeaseDigest, createGoalContinuationSuccessorIntentV3,
  hasEffectiveCapabilityV2,
  createGoalContinuationSuccessorLineageV1, engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2,
  canonicalExecutionAdmissionObservationV1Bytes, goalContinuationSuccessorAuthorizationDigestV1, parseEngineeringIntent,
  parseEngineeringIntentV3, unstartedExecutionRunObservationDigestV1, type ExecutionAdmissionObservationV1ProofPayload,
  canonicalWriterLeaseRenewalProofV1Bytes,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { admitExecutionAndIssueWriterLease, readUnstartedWriterRecoveryCandidate } from "../src/executionAdmissionService.js";
import { persistEngineeringExecutionTerminalResult } from "../src/engineeringExecutionJobService.js";
import { readMaterialAuthorization } from "../src/materialAuthorizationService.js";
import { projectTrustedExecutionIntent } from "../src/trustedExecutionIntentProjection.js";
import {
  issueUnstartedWriterRecoveryAuthorization, projectUnstartedWriterRecoveryCapability, unstartedWriterRecoveryAuthorizationTarget,
} from "../src/unstartedWriterRecoveryAuthorization.js";
import { InMemoryProviderCandidateStore, type ValidatedCloudIdentity } from "../src/providerBinding.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { publicKeyHashFromPem } from "../src/deviceService.js";
import { InMemoryWriterLeaseCustodyStore, PrismaWriterLeaseCustodyStore, issueWriterLeaseWithinLockedTransaction, readWriterLeaseCustody,
  recordWriterLeaseTerminal, recoverOrphanedWriter, releaseWriterLease, renewWriterLeaseWithinLockedTransaction,
  type WriterLeaseRenewalProofReceipt } from "../src/writerLeaseRecoveryService.js";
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

async function createFixture(prisma: PrismaClient, elapsedMs = 0, typedRootGoal = false) {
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
  const paths = ["components/planloop-mcp/tests/engineeringIntentMcpAdapter.test.ts"];
  const started = Date.now() - elapsedMs;
  const keys = generateKeyPairSync("ed25519");
  const publicKeyPem = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  const pathDigest = sha256(bindingId);
  const statusDigest = "b".repeat(64);

  const payload = parseEngineeringIntent({
    kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_READY", originalHumanIntentReference: "fixture",
    problem: "Test immutable recovery bindings.", desiredOutcome: "Resume one original Run.", currentReality: "A fixture lease exists.",
    targetCapability: "Source mutation", engineeringDelta: "Update the selected test file.", requestedPaths: paths,
    nonGoals: [], assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [], acceptance: [{
      criterionId: "recovery", description: "Preserve the original Run.", required: true,
      verification: { verifierId: "fixture", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false },
    }], revisionIdentity: { revisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  });
  const goalContract = typedRootGoal ? engineeringIntentToGoalContractPayloadV2(payload) : null;

  await prisma.device.create({ data: {
    id: deviceId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    membershipId: identity.membershipId, publicKeyPem, publicKeyHash: publicKeyHashFromPem(publicKeyPem),
    status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 600_000),
  } });
  await prisma.logicalRepository.create({ data: {
    id: repositoryId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    logicalKey: `recovery-${repositoryId}`, displayName: "Disposable Recovery Fixture",
    normalizedRemoteIdentity: `https://example.test/${repositoryId}`, defaultBranch: "main", status: "ACTIVE",
  } });
  await prisma.repositoryAlias.create({ data: {
    organizationId: identity.organizationId, workspaceId: identity.workspaceId, repositoryId,
    kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop",
  } });
  await prisma.deviceRepositoryLocation.create({ data: {
    organizationId: identity.organizationId, workspaceId: identity.workspaceId, membershipId: identity.membershipId,
    deviceId, repositoryId, canonicalRepoPathHash: pathDigest, locationRevision: 1, observedAt: new Date(started),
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
    goalId, version: 1, status: "ACTIVE", contractPayload: (goalContract ?? {}) as unknown as Prisma.InputJsonValue,
    contractDigest: goalContract ? createHash("sha256").update(canonicalGoalVersionBytes(goalContract, 2)).digest("hex") : sha256("{}"),
    contractSchemaVersion: goalContract ? 2 : 1, createdByUserId: identity.userId,
  } });
  await prisma.goalRepoBinding.create({ data: {
    id: bindingId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: `goal-${goalId}`,
    repositoryId, canonicalRemoteIdentity: `https://example.test/${repositoryId}`, branch: "main",
    inheritedHead: expectedHead, inheritedStatusDigest: statusDigest, authorityRevision: 2,
    boundByUserId: identity.userId,
  } });
  await prisma.controlSession.update({ where: { id: sessionId }, data: {
    currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: identity.organizationId,
    currentGoalRepoBindingWorkspaceId: identity.workspaceId, authorityRevision: 2,
  } });
  const plan = canonicalizeExecutionPlanPayload({
    schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
    action: "Implement the approved regression test",
  });
  const planDigest = executionPlanDigest(plan.bytes);
  const scopeDigest = executionScopeDigest({
    organizationId: identity.organizationId, workspaceId: identity.workspaceId, goalId, goalVersionId,
    repositoryBindingId: bindingId, planVersionId, planDigest, scopeVersion: 1, allowedRelativePaths: paths,
  });
  await prisma.executionScopeApprovalVersion.create({ data: {
    id: scopeId, organizationId: identity.organizationId, workspaceId: identity.workspaceId, goalId, goalVersionId,
    repositoryBindingId: bindingId, planVersionId, planPayload: plan.payload as Prisma.InputJsonValue,
    planDigest, scopeVersion: 1, allowedRelativePaths: paths, scopeDigest, status: "ACTIVE", approvedByUserId: identity.userId, approvedAt: new Date(started),
  } });
  await prisma.engineeringIntent.create({ data: {
    id: intentId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    currentRevision: 1, currentState: "INTENT_READY", goalId, createdByUserId: identity.userId,
  } });
  await prisma.engineeringIntentRevision.create({ data: {
    id: revisionId, intentId, organizationId: identity.organizationId, workspaceId: identity.workspaceId,
    revisionNumber: 1, payload: payload as unknown as Prisma.InputJsonValue, payloadDigest: engineeringIntentDigest(payload),
    reason: "HUMAN_REQUIREMENT_CHANGED", recordedByUserId: identity.userId,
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
  return { identity, jobId, runId, requestId, intentId, sessionId, bindingId, custodyScope, goalId, goalVersionId, scopeId,
    deviceId, repositoryId, revisionId, pathDigest, statusDigest, expectedHead, issuedLease: issued.lease, keys };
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
  let predecessorLeaseId = "";
  const predecessorRequestId = randomUUID(), predecessorRequestDigest = sha256("predecessor-admission");
  const jobId = randomUUID(), runId = randomUUID(), requestId = randomUUID();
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

  const terminal = { terminalProofDigest, canonicalHead: expectedHead, changedPathsDigest, candidateContentDigest,
    executionStatus: "completed" as const };
  // Generate a valid predecessor release using the existing fixture custody
  // service, then persist those exact audit events via the real Prisma store.
  const seed = new InMemoryWriterLeaseCustodyStore();
  const predecessorAdmission = await seed.withScopeLock({ organizationId, workspaceId, repositoryBindingId: bindingId, actorUserId: userId }, locked =>
    issueWriterLeaseWithinLockedTransaction(locked, { organizationId, workspaceId, repositoryBindingId: bindingId, actorUserId: userId,
      deviceId, executionRunId: predecessorRunId, expectedHead, allowedRelativePaths: paths, scopeApprovalId: scopeId,
      scopeDigest, requestId: predecessorRequestId, requestDigest: predecessorRequestDigest, sessionId,
      now: started - 10_000, leaseTtlMs: 70_000 }));
  const predecessorLease = predecessorAdmission.lease;
  predecessorLeaseId = predecessorLease.leaseId;
  await prisma.engineeringExecutionJob.create({ data: { id: predecessorJobId, organizationId, workspaceId,
    intentId: rootIntentId, intentRevisionId: rootRevisionId, goalId, goalVersionId, repositoryBindingId: bindingId,
    repositoryId, targetDeviceId: deviceId, executionRunId: predecessorRunId, writerLeaseId: predecessorLeaseId,
    repositoryObservationId: predecessorRequestId, repositoryObservationDigest: predecessorRequestDigest,
    repositoryObservationHead: expectedHead, repositoryObservationBranch: "main",
    claimedAt: new Date(started - 12_000), startedAt: new Date(started - 10_000),
    status: "COMPLETED", terminalAt: new Date(started - 8_000), terminalResult: {
      jobId: predecessorJobId, executionRunId: predecessorRunId, deviceId, repositoryId, repositoryBindingId: bindingId,
      status: "COMPLETED", terminalProofDigest, candidateContentDigest, changedPathsDigest, finalHead: expectedHead,
      changedPaths: ["apps/cloud/src/fixture.ts"], testSummary: "fixture", buildSummary: "fixture", failureReason: null,
      evidenceReference: `writer-lease-release:${predecessorLeaseId}:${terminalProofDigest}`,
      terminalAt: new Date(started - 8_000).toISOString(),
    } } });
  const lock = { organizationId, workspaceId, repositoryBindingId: bindingId, leaseId: predecessorLeaseId,
    expectedEpoch: predecessorLease.epoch, expectedFencingToken: predecessorLease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(predecessorLease) };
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

  it("lets a separate workspace administrator observe an expired stale Run without adopting its identity or restoring authority", async () => {
    const prisma = client();
    const f = await createFixture(prisma, 180_000, true);
    const { organizationId, workspaceId } = f.identity;
    const observerUserId = randomUUID(), observerMembershipId = randomUUID();
    await prisma.user.create({ data: { id: observerUserId, subjectHash: sha256(observerUserId) } });
    await prisma.membership.create({ data: { id: observerMembershipId, userId: observerUserId, workspaceId, role: "workspace_admin", status: "ACTIVE" } });
    await prisma.device.update({ where: { id: f.deviceId }, data: { desktopLeaseExpiresAt: new Date(Date.now() - 60_000) } });
    const session = await prisma.controlSession.update({ where: { id: f.sessionId }, data: { authorityRevision: { increment: 1 } } });
    const store = new PrismaWriterLeaseCustodyStore(prisma);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId: observerUserId, membershipId: observerMembershipId }),
      providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(prisma),
      controlPlaneStore: new PrismaControlPlaneStore(prisma), goalBindingPrisma: prisma, engineeringIntentPrisma: prisma, writerLeaseCustody: store,
      resolveMembership: async (validated, requestedWorkspaceId) => ({ membershipActive: validated.organizationId === organizationId && requestedWorkspaceId === workspaceId, userId: observerUserId, membershipId: observerMembershipId, role: "workspace_admin" }),
    });
    onTestFinished(() => app.close());
    const token = await issueNativeApiTestBearer(organizationId, observerUserId, { membershipId: observerMembershipId });
    const headers = { authorization: `Bearer ${token}` };
    const before = await store.listEvents(f.custodyScope);
    const auditCount = await prisma.auditEvent.count({ where: { organizationId } });
    const url = `/v1/admin/sessions/${f.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1`;
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    const response = await app.inject({ method: "GET", url, headers });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json().readback.staleBindingDiagnostics.historicalRunRecovery).toMatchObject({
      authority: "NOT_PROVEN", executionAuthority: false, automaticContinuation: false, processTermination: "NOT_PROVEN", disposition: "NOT_EVALUATED",
      originalMembership: { membershipId: f.identity.membershipId, status: "ACTIVE", userActive: true, sameAsObserver: false },
      runs: [{ job: { id: f.jobId, executionRunId: f.runId, repositoryBindingId: f.bindingId, status: "RUNNING" },
        admission: { matchingRequestCount: 1, recordMatchesOriginalJob: true, originalActorMatchesMembership: true, issuedLeaseDigest: computeWriterLeaseDigest(f.issuedLease) },
        scopeApproval: { id: f.scopeId, digestVerified: true, uniqueActiveScopeMatches: true },
        custody: { resolutionStatus: "EXPIRED", writerAuthority: "UNPROVEN", matchesJob: true, matchesOriginalAdmission: true, renewalAfterRenewByObserved: false, lease: { leaseId: f.issuedLease.leaseId, digest: computeWriterLeaseDigest(f.issuedLease) } },
        evidence: { dispatchedRunEvidenceClear: true, terminalLedgerEventCount: 0 } }],
    });
    const denied = await app.inject({ method: "GET", url: `/v1/engineering-execution-jobs/${f.jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${f.sessionId}&executionRunId=${f.runId}&mode=dispatched-reconciliation`, headers });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
    await expect(store.listEvents(f.custodyScope)).resolves.toEqual(before);
    await expect(prisma.auditEvent.count({ where: { organizationId } })).resolves.toBe(auditCount);
    await expect(prisma.engineeringExecutionJob.findUnique({ where: { id: f.jobId } })).resolves.toMatchObject({ status: "RUNNING", writerLeaseId: f.issuedLease.leaseId, terminalAt: null });
    await expect(prisma.controlSession.findUnique({ where: { id: f.sessionId } })).resolves.toMatchObject({ authorityRevision: session.authorityRevision, currentGoalRepoBindingId: f.bindingId });
  });


  it("persists a same-Run V10 renewal receipt and replays an exact lost response without a second append", async () => {
    const prisma = client();
    const f = await createFixture(prisma, 72_000, true);
    const store = new PrismaWriterLeaseCustodyStore(prisma);
    const now = Date.now();
    const requestId = randomUUID();
    const nonce = randomUUID();
    const facts = {
      organizationId: f.identity.organizationId,
      workspaceId: f.identity.workspaceId,
      sessionId: f.sessionId,
      deviceId: f.deviceId,
      goalId: f.goalId,
      goalVersionId: f.goalVersionId,
      repositoryId: f.repositoryId,
      repositoryBindingId: f.bindingId,
      jobId: f.jobId,
      executionRunId: f.runId,
      leaseId: f.issuedLease.leaseId,
      expectedEpoch: f.issuedLease.epoch,
      expectedFencingToken: f.issuedLease.fencingToken,
      expectedExpiresAt: f.issuedLease.expiresAt,
      expectedRenewBy: f.issuedLease.renewBy,
      requestId,
      nonce,
      issuedAt: new Date(now).toISOString(),
      locationRevision: 1,
      locationPathDigest: f.pathDigest,
    };
    const canonicalBytes = Buffer.from(canonicalWriterLeaseRenewalProofV1Bytes(facts));
    const signature = sign(null, canonicalBytes, f.keys.privateKey).toString("base64url");
    const publicKeyPem = f.keys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const renewalProof: WriterLeaseRenewalProofReceipt = {
      proofVersion: 1,
      purpose: "PLANLOOP_WRITER_LEASE_RENEWAL_V1",
      httpMethod: "POST",
      requestPath: "/v1/writer-leases/renew",
      ...facts,
      devicePublicKeyHash: publicKeyHashFromPem(publicKeyPem),
      requestDigest: createHash("sha256").update(canonicalBytes).digest("hex"),
      proofDigest: createHash("sha256").update(Buffer.from(signature, "base64url")).digest("hex"),
      deviceKeySignature: signature,
    };
    const renewalInput = {
      organizationId: f.identity.organizationId,
      workspaceId: f.identity.workspaceId,
      repositoryBindingId: f.bindingId,
      deviceId: f.deviceId,
      executionRunId: f.runId,
      leaseId: f.issuedLease.leaseId,
      expectedEpoch: f.issuedLease.epoch,
      expectedFencingToken: f.issuedLease.fencingToken,
      expectedExpiresAt: f.issuedLease.expiresAt,
      expectedRenewBy: f.issuedLease.renewBy,
      actorUserId: f.identity.userId,
      renewalProof,
    };
    const first = await store.withScopeLock(f.custodyScope, locked =>
      renewWriterLeaseWithinLockedTransaction(locked, renewalInput));
    expect(first.resolutionStatus).toBe("ACTIVE");
    expect(first.lease).toMatchObject({
      leaseId: f.issuedLease.leaseId,
      executionRunId: f.runId,
      repositoryBindingId: f.bindingId,
      epoch: f.issuedLease.epoch,
      fencingToken: f.issuedLease.fencingToken,
    });
    expect(Date.parse(first.lease!.expiresAt)).toBeGreaterThan(Date.parse(f.issuedLease.expiresAt));
    const rows = await prisma.auditEvent.findMany({
      where: { organizationId: f.identity.organizationId, resourceType: "WRITER_LEASE", resourceId: f.bindingId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(rows.map(row => row.action)).toEqual(["WRITER_LEASE_ISSUED", "WRITER_LEASE_RENEWED"]);
    expect(rows[1]?.metadata).toMatchObject({ schemaVersion: 10, action: "WRITER_LEASE_RENEWED", terminal: null, renewalProof });
    await expect(readWriterLeaseCustody(store, f.custodyScope)).resolves.toMatchObject({
      resolutionStatus: "ACTIVE",
      lease: { leaseId: f.issuedLease.leaseId, executionRunId: f.runId, expiresAt: first.lease!.expiresAt },
    });

    const retry = await store.withScopeLock(f.custodyScope, locked =>
      renewWriterLeaseWithinLockedTransaction(locked, renewalInput));
    expect(retry).toEqual(first);
    await expect(prisma.auditEvent.count({
      where: { organizationId: f.identity.organizationId, resourceType: "WRITER_LEASE", resourceId: f.bindingId },
    })).resolves.toBe(2);
  });

  it("replaces an expired, never-dispatched root lease exactly once while preserving the original Run and old receipt", async () => {
    const prisma = client();
    const f = await createFixture(prisma, 180_000, true);
    const scope = f.custodyScope;
    const original = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: f.jobId } });
    const recovery = { jobId: f.jobId, executionRunId: f.runId, predecessorLeaseId: f.issuedLease.leaseId };
    const makeRequest = (overrides: Partial<ExecutionAdmissionObservationV1ProofPayload> = {}) => {
      const facts: ExecutionAdmissionObservationV1ProofPayload = {
        organizationId: scope.organizationId, workspaceId: scope.workspaceId, sessionId: f.sessionId, deviceId: f.deviceId,
        intentId: f.intentId, repositoryId: f.repositoryId, goalId: f.goalId, goalVersionId: f.goalVersionId,
        repositoryBindingId: f.bindingId, branch: "main", head: f.expectedHead, statusDigest: f.statusDigest,
        worktreeIdentity: { pathDigest: f.pathDigest, device: "1", inode: "2", locationRevision: 1 },
        requestId: randomUUID(), nonce: randomUUID(), issuedAt: new Date().toISOString(),
        unstartedRecovery: { ...recovery, companionObservationDigest: unstartedExecutionRunObservationDigestV1({ ...recovery, goalId: f.goalId, head: f.expectedHead }) },
        ...overrides,
      };
      return { requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts,
        signature: sign(null, canonicalExecutionAdmissionObservationV1Bytes(facts), f.keys.privateKey).toString("base64url") };
    };
    const request = makeRequest();
    const store = new PrismaWriterLeaseCustodyStore(prisma);
    const lookup = { organizationId: scope.organizationId, workspaceId: scope.workspaceId, userId: f.identity.userId, deviceId: f.deviceId, sessionId: f.sessionId };
    const admit = (body: typeof request, db: PrismaClient = prisma) => admitExecutionAndIssueWriterLease({
      prisma: db, writerLeaseCustody: new PrismaWriterLeaseCustodyStore(db), organizationId: scope.organizationId,
      actorUserId: f.identity.userId, request: body,
    });
    const policyStore = new PrismaControlPlaneStore(prisma);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(f.identity.organizationId, { userId: f.identity.userId, membershipId: f.identity.membershipId }),
      providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(prisma),
      controlPlaneStore: policyStore, goalBindingPrisma: prisma, engineeringIntentPrisma: prisma, writerLeaseCustody: store,
      resolveMembership: async (validated, workspaceId) => ({
        membershipActive: validated.organizationId === scope.organizationId && workspaceId === scope.workspaceId,
        userId: f.identity.userId, membershipId: f.identity.membershipId, role: "workspace_owner",
      }),
    });
    onTestFinished(() => app.close());
    const token = await issueNativeApiTestBearer(scope.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
    const headers = { authorization: `Bearer ${token}` };
    const authorizeUrl = `/v1/engineering-execution-jobs/${f.jobId}/unstarted-writer-recovery-authorization`;
    const authorizationBody = {
      workspaceId: scope.workspaceId, sessionId: f.sessionId, deviceId: f.deviceId, repositoryBindingId: f.bindingId,
      executionRunId: f.runId, predecessorLeaseId: f.issuedLease.leaseId, scopeApprovalId: f.scopeId,
      scopeDigest: f.issuedLease.scopeDigest, expectedHead: f.expectedHead,
      allowedRelativePaths: [...f.issuedLease.allowedRelativePaths], expectedPolicyRevision: 0,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    };
    const authorize = (payload = authorizationBody, authenticated = true) =>
      app.inject({ method: "POST", url: authorizeUrl, headers: authenticated ? headers : {}, payload });
    const basePolicy = await policyStore.readWorkspaceCapabilityPolicy(scope.organizationId, scope.workspaceId);
    expect(basePolicy).toMatchObject({ revision: 0, overrides: [] });
    const reviewUrl = `/v1/admin/sessions/${f.sessionId}/unstarted-writer-recovery?workspaceId=${scope.workspaceId}&deviceId=${f.deviceId}`;
    expect((await app.inject({ method: "GET", url: reviewUrl })).statusCode).toBe(401);
    const preview = await app.inject({ method: "GET", url: reviewUrl, headers });
    expect(preview.statusCode, preview.body).toBe(200);
    const review = preview.json().review;
    expect(review).toMatchObject({
      jobId: f.jobId, intentId: f.intentId, goalId: f.goalId, activeAuthorizationExpiresAt: null,
      approval: { ...authorizationBody, expiresAt: expect.any(String) },
    });
    expect(Date.parse(review.approval.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    await expect(prisma.auditEvent.count({ where: { organizationId: scope.organizationId, resourceType: "MATERIAL_AUTHORIZATION" } }))
      .resolves.toBe(0);
    await expect(admit(request)).rejects.toMatchObject({ code: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });
    await expect(readUnstartedWriterRecoveryCandidate(prisma, store, lookup)).resolves.toBeNull();
    expect((await authorize(authorizationBody, false)).statusCode).toBe(401);
    expect((await authorize({ ...authorizationBody, allowedRelativePaths: ["other.ts"] })).json())
      .toEqual({ error: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
    expect((await authorize({ ...authorizationBody, executionRunId: randomUUID() })).json())
      .toEqual({ error: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
    expect((await authorize({ ...authorizationBody, expiresAt: new Date(Date.now() + 16 * 60_000).toISOString() })).json())
      .toEqual({ error: "RECOVERY_AUTHORIZATION_EXPIRY_INVALID" });
    const approved = await authorize();
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.headers["cache-control"]).toBe("no-store");
    const grant = approved.json();
    expect(grant).toMatchObject({ status: "ACTIVE", replayPolicy: "SINGLE_USE", expiresAt: authorizationBody.expiresAt });
    expect((await authorize()).json()).toEqual(grant);
    const current = await app.inject({ method: "GET", url: reviewUrl, headers });
    expect(current.json().review.activeAuthorizationExpiresAt).toBe(grant.expiresAt);
    expect((await authorize({ ...authorizationBody, expiresAt: new Date(Date.now() + 6 * 60_000).toISOString() })).json())
      .toEqual({ error: "RECOVERY_AUTHORIZATION_ALREADY_ACTIVE" });
    await expect(readUnstartedWriterRecoveryCandidate(prisma, store, lookup, Date.parse(grant.expiresAt))).resolves.toBeNull();
    await expect(policyStore.readWorkspaceCapabilityPolicy(scope.organizationId, scope.workspaceId)).resolves.toEqual(basePolicy);
    await expect(admit(makeRequest({ statusDigest: "d".repeat(64) }))).rejects.toMatchObject({ code: "RECOVERY_CURRENT_AUTHORITY_MISMATCH" });
    await expect(admit(makeRequest({ unstartedRecovery: { ...request.facts.unstartedRecovery!, companionObservationDigest: "e".repeat(64) } })))
      .rejects.toMatchObject({ code: "RECOVERY_COMPANION_OBSERVATION_INVALID" });
    await expect(readUnstartedWriterRecoveryCandidate(prisma, store, lookup)).resolves.toMatchObject({
      id: f.jobId, executionRunId: f.runId, unstartedRecoveryLeaseId: f.issuedLease.leaseId, requestedPaths: f.issuedLease.allowedRelativePaths,
    });
    await expect(store.listEvents(scope)).resolves.toHaveLength(1);
    await expect(prisma.engineeringExecutionJob.update({ where: { id: f.jobId }, data: { writerLeaseId: randomUUID() } })).rejects.toThrow();
    const [first, second] = await Promise.all([admit(request), admit(request, client())]);
    expect([first.reused, second.reused].sort()).toEqual([false, true]);
    expect(first.writerLease).toEqual(second.writerLease);
    expect(first.executionRunId).toBe(f.runId);
    expect(first.executionJobId).toBe(f.jobId);
    expect(first.writerLease.leaseId).not.toBe(f.issuedLease.leaseId);
    expect(first.writerLease.epoch).toBeGreaterThan(f.issuedLease.epoch);
    expect(first.writerLease.fencingToken).toBeGreaterThan(f.issuedLease.fencingToken);
    expect(first.writerLease.allowedRelativePaths).toEqual(f.issuedLease.allowedRelativePaths);
    expect(first.writerLease.expiresAt).toBe(authorizationBody.expiresAt);
    await expect(readMaterialAuthorization(prisma, scope.organizationId, grant.approvalRef)).resolves.toMatchObject({
      status: "CONSUMED", consumedBy: f.deviceId, consumptionRef: request.facts.requestId,
    });
    const events = await store.listEvents(scope);
    expect(events.map(event => event.action)).toEqual(["WRITER_LEASE_ISSUED", "WRITER_LEASE_FENCED", "WRITER_LEASE_ISSUED"]);
    expect(events[0].admission?.requestId).toBe(f.requestId);
    expect(events[1].lease).toEqual(f.issuedLease);
    expect(events[2].replacement).toMatchObject({ jobId: f.jobId, predecessorLeaseId: f.issuedLease.leaseId, fenceRecoveryId: events[1].recovery?.recoveryId });
    await expect(admit(makeRequest())).rejects.toMatchObject({ code: "RECOVERY_WRITER_LEASE_ALREADY_REPLACED" });
    await expect(readWriterLeaseCustody(store, scope)).resolves.toMatchObject({ resolutionStatus: "ACTIVE", lease: first.writerLease });
    await expect(readUnstartedWriterRecoveryCandidate(prisma, store, lookup)).resolves.toBeNull();
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: f.jobId } })).resolves.toMatchObject({
      intentRevisionId: original.intentRevisionId, executionRunId: original.executionRunId, startedAt: original.startedAt,
      repositoryObservationHead: original.repositoryObservationHead, repositoryObservationBranch: original.repositoryObservationBranch,
      writerLeaseId: first.writerLease.leaseId, repositoryObservationId: request.facts.requestId,
    });
    const trustedIntentUrl = `/v1/execution-admissions/${request.facts.requestId}/trusted-intent`;
    const readIntent = (requestedPaths = [...first.writerLease.allowedRelativePaths]) =>
      app.inject({ method: "POST", url: trustedIntentUrl, headers, payload: { requestedPaths } });
    const workspaceSnapshot = await policyStore.readCapabilityPolicyV2ForSession(f.sessionId, Date.now());
    expect(hasEffectiveCapabilityV2(workspaceSnapshot, "LOCAL_SOURCE_WRITE")).toBe(false);
    const trustedIntent = await readIntent();
    expect(trustedIntent.statusCode, trustedIntent.body).toBe(200);
    const trustedPayload = trustedIntent.json();
    expect(trustedPayload.directiveIntent).toMatchObject({ executionRunId: f.runId, writerLeaseId: first.writerLease.leaseId });
    const projection = await projectTrustedExecutionIntent({
      prisma, writerLeaseCustody: store, organizationId: scope.organizationId, actorUserId: f.identity.userId,
      admissionRequestId: request.facts.requestId, requestedPaths: first.writerLease.allowedRelativePaths,
    });
    expect(projection.directiveIntent?.continuationAuthority?.goalVersionId).toBe(f.goalVersionId);
    expect(trustedPayload.directiveIntent).not.toHaveProperty("continuationAuthority");
    expect(projection.directiveIntent?.executionRequest.materialGate).toBe("NONE");
    expect(Object.keys(trustedPayload.directiveIntent.executionRequest).sort()).toEqual(["action", "authority", "goal", "scope", "source"]);
    expect(hasEffectiveCapabilityV2(trustedPayload.capabilityPolicyV2, "LOCAL_SOURCE_WRITE")).toBe(true);
    expect((await readIntent(["other.ts"])).json()).toEqual({ error: "EXECUTION_SCOPE_EXPANSION_REQUIRED" });
    const nestedPath = first.writerLease.allowedRelativePaths[0] + "/outside.test.ts";
    expect((await readIntent([nestedPath])).json()).toEqual({ error: "EXECUTION_SCOPE_EXPANSION_REQUIRED" });
    const expiresAt = Date.parse(first.writerLease.expiresAt);
    const laterSnapshot = await policyStore.readCapabilityPolicyV2ForSession(f.sessionId, expiresAt - 1_000);
    const boundedSnapshot = await projectUnstartedWriterRecoveryCapability(prisma, events[2]!, laterSnapshot, expiresAt - 1_000);
    expect(hasEffectiveCapabilityV2(boundedSnapshot, "LOCAL_SOURCE_WRITE", expiresAt - 1)).toBe(true);
    expect(hasEffectiveCapabilityV2(boundedSnapshot, "LOCAL_SOURCE_WRITE", expiresAt)).toBe(false);
    await expect(projectUnstartedWriterRecoveryCapability(prisma, events[2]!, laterSnapshot, expiresAt))
      .rejects.toMatchObject({ code: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });

    const expiryClock = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
    try {
      const replay = await app.inject({ method: "POST", url: "/v1/execution-admissions", headers, payload: request });
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toMatchObject({ executionRunId: f.runId, reused: true, writerLease: first.writerLease });
      await expect(readWriterLeaseCustody(store, scope, expiresAt)).resolves.toMatchObject({
        resolutionStatus: "EXPIRED", lease: first.writerLease,
      });
      const rejectedIntent = await readIntent();
      expect(rejectedIntent.statusCode).toBe(403);
      expect(rejectedIntent.json()).toEqual({ error: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });

      const nextRecovery = { ...recovery, predecessorLeaseId: first.writerLease.leaseId };
      const nextRequest = makeRequest({
        issuedAt: new Date(expiresAt).toISOString(),
        unstartedRecovery: {
          ...nextRecovery,
          companionObservationDigest: unstartedExecutionRunObservationDigestV1({
            ...nextRecovery, goalId: f.goalId, head: f.expectedHead,
          }),
        },
      });
      const denied = await app.inject({ method: "POST", url: "/v1/execution-admissions", headers, payload: nextRequest });
      expect(denied.statusCode).toBe(409);
      expect(denied.json()).toEqual({ error: "RECOVERY_WRITER_LEASE_ALREADY_REPLACED" });
      await expect(store.listEvents(scope)).resolves.toEqual(events);
      await expect(readMaterialAuthorization(prisma, scope.organizationId, grant.approvalRef)).resolves.toMatchObject({
        status: "CONSUMED", consumptionRef: request.facts.requestId,
      });
    } finally {
      expiryClock.mockRestore();
    }

    const changedPaths = [...first.writerLease.allowedRelativePaths];
    const terminal = {
      ...scope, actorUserId: f.identity.userId, executionStatus: "completed" as const, canonicalHead: f.expectedHead,
      changedPathsDigest: computePayloadDigest({ changedPaths }), terminalProofDigest: "f".repeat(64),
      candidateContentDigest: "1".repeat(64), testSummary: "isolated test fixture passed", buildSummary: null,
    };
    const terminalWithLease = (lease: typeof first.writerLease) => ({
      ...terminal, leaseId: lease.leaseId, expectedEpoch: lease.epoch, expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
    });
    await expect(recordWriterLeaseTerminal(store, terminalWithLease(f.issuedLease))).rejects.toMatchObject({ code: "WRITER_LEASE_ALREADY_FENCED" });
    await expect(recordWriterLeaseTerminal(store, terminalWithLease(first.writerLease))).resolves.toMatchObject({ lease: first.writerLease });
    expect((await readIntent()).json()).toEqual({ error: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });
    await expect(persistEngineeringExecutionTerminalResult({ prisma, writerLeaseCustody: store, result: {
      ...scope, jobId: f.jobId, executionRunId: f.runId, writerLeaseId: first.writerLease.leaseId, deviceId: f.deviceId,
      status: "COMPLETED", finalHead: f.expectedHead, changedPaths, changedPathsDigest: terminal.changedPathsDigest,
      terminalProofDigest: terminal.terminalProofDigest, candidateContentDigest: terminal.candidateContentDigest,
      testSummary: terminal.testSummary, buildSummary: null, failureReason: null,
    } })).resolves.toMatchObject({
      status: "COMPLETED", terminalResult: {
        executionRunId: f.runId, candidateContentDigest: terminal.candidateContentDigest,
        evidenceReference: `writer-lease-release:${first.writerLease.leaseId}:${terminal.terminalProofDigest}`,
      },
    });
    expect((await readIntent()).json()).toEqual({ error: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });
    expect((await app.inject({ method: "GET", url: reviewUrl, headers })).json()).toEqual({ review: null });
    await expect(policyStore.readWorkspaceCapabilityPolicy(scope.organizationId, scope.workspaceId)).resolves.toEqual(basePolicy);
  });


  it.each(["unstarted", "terminal", "competing Writer"] as const)(
    "requires the selected second-stage authorization and original Run when predecessor state is %s",
    async (predecessorState) => {
      const prisma = client();
      const f = await createFixture(prisma, 180_000, true);
      const scope = f.custodyScope;
      const store = new PrismaWriterLeaseCustodyStore(prisma);
      const lookup = { organizationId: scope.organizationId, workspaceId: scope.workspaceId, userId: f.identity.userId, deviceId: f.deviceId, sessionId: f.sessionId };
      const makeRequest = (predecessorLeaseId: string, issuedAt = new Date().toISOString()) => {
        const recovery = { jobId: f.jobId, executionRunId: f.runId, predecessorLeaseId };
        const facts: ExecutionAdmissionObservationV1ProofPayload = {
          organizationId: scope.organizationId, workspaceId: scope.workspaceId, sessionId: f.sessionId, deviceId: f.deviceId,
          intentId: f.intentId, repositoryId: f.repositoryId, goalId: f.goalId, goalVersionId: f.goalVersionId,
          repositoryBindingId: f.bindingId, branch: "main", head: f.expectedHead, statusDigest: f.statusDigest,
          worktreeIdentity: { pathDigest: f.pathDigest, device: "1", inode: "2", locationRevision: 1 },
          requestId: randomUUID(), nonce: randomUUID(), issuedAt,
          unstartedRecovery: { ...recovery, companionObservationDigest: unstartedExecutionRunObservationDigestV1({ ...recovery, goalId: f.goalId, head: f.expectedHead }) },
        };
        return {
          requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts,
          signature: sign(null, canonicalExecutionAdmissionObservationV1Bytes(facts), f.keys.privateKey).toString("base64url"),
        };
      };
      const admit = (body: ReturnType<typeof makeRequest>, allowedSecondStageTargetDigest?: string) => admitExecutionAndIssueWriterLease({
        prisma, writerLeaseCustody: store, organizationId: scope.organizationId, actorUserId: f.identity.userId, request: body,
        allowedSecondStageTargetDigest,
      });
      const policy = new PrismaControlPlaneStore(prisma);
      const firstAuthorization = await issueUnstartedWriterRecoveryAuthorization(prisma, {
        organizationId: scope.organizationId, workspaceId: scope.workspaceId, sessionId: f.sessionId, deviceId: f.deviceId, userId: f.identity.userId,
        jobId: f.jobId, executionRunId: f.runId, repositoryBindingId: f.bindingId, predecessorLeaseId: f.issuedLease.leaseId,
        scopeApprovalId: f.scopeId, scopeDigest: f.issuedLease.scopeDigest, expectedHead: f.expectedHead,
        allowedRelativePaths: f.issuedLease.allowedRelativePaths, expectedPolicyRevision: 0,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const first = await admit(makeRequest(f.issuedLease.leaseId));
      expect(first.writerLease.leaseId).not.toBe(f.issuedLease.leaseId);
      expect(firstAuthorization.status).toBe("ACTIVE");

      const firstExpiry = Date.parse(first.writerLease.expiresAt);
      const firstEvents = await store.listEvents(scope);
      const firstIssue = firstEvents[2]!;
      const currentJob = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: f.jobId } });
      const session = await prisma.controlSession.findUniqueOrThrow({ where: { id: f.sessionId } });
      const { targetDigest } = unstartedWriterRecoveryAuthorizationTarget(
        currentJob, session, f.identity.userId, first.writerLease.leaseId, firstIssue.admission!, 0, 2,
      );

      if (predecessorState === "terminal") {
        await recordWriterLeaseTerminal(store, {
          ...scope, leaseId: first.writerLease.leaseId, expectedEpoch: first.writerLease.epoch,
          expectedFencingToken: first.writerLease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(first.writerLease),
          executionStatus: "completed", canonicalHead: f.expectedHead, terminalProofDigest: "f".repeat(64),
          changedPathsDigest: computePayloadDigest({ changedPaths: [...first.writerLease.allowedRelativePaths] }),
          candidateContentDigest: "a".repeat(64), testSummary: null, buildSummary: null,
        });
      } else if (predecessorState === "competing Writer") {
        // The repo-wide custody gate requires a real retained sibling Binding; an unmapped audit row is not a valid competing Writer fixture.
        const competingBindingId = randomUUID();
        await prisma.goalRepoBinding.create({ data: {
          id: competingBindingId, organizationId: scope.organizationId, workspaceId: scope.workspaceId,
          sessionId: f.sessionId, goalId: f.goalId, goalVersionId: f.goalVersionId, goalVersion: 1,
          legacyActiveGoalRef: f.intentId, repositoryId: f.repositoryId,
          canonicalRemoteIdentity: `https://example.test/${f.repositoryId}`, branch: "main",
          inheritedHead: f.expectedHead, inheritedStatusDigest: "9".repeat(64), authorityRevision: 1,
          boundByUserId: f.identity.userId,
        } });
        const competingPlanVersionId = randomUUID();
        const competingPlan = canonicalizeExecutionPlanPayload({ schema: "planloop.execution-plan", version: 2,
          operationClass: "SOURCE_MUTATION", action: "Hold a competing Repo Writer" });
        const competingScopeDigest = executionScopeDigest({ organizationId: scope.organizationId, workspaceId: scope.workspaceId,
          goalId: f.goalId, goalVersionId: f.goalVersionId, repositoryBindingId: competingBindingId,
          planVersionId: competingPlanVersionId, planDigest: executionPlanDigest(competingPlan.bytes), scopeVersion: 1,
          allowedRelativePaths: first.writerLease.allowedRelativePaths });
        const competingScopeId = randomUUID();
        await prisma.executionScopeApprovalVersion.create({ data: { id: competingScopeId, organizationId: scope.organizationId,
          workspaceId: scope.workspaceId, goalId: f.goalId, goalVersionId: f.goalVersionId, repositoryBindingId: competingBindingId,
          planVersionId: competingPlanVersionId, planPayload: competingPlan.payload as Prisma.InputJsonValue,
          planDigest: executionPlanDigest(competingPlan.bytes), scopeVersion: 1,
          allowedRelativePaths: [...first.writerLease.allowedRelativePaths], scopeDigest: competingScopeDigest,
          status: "ACTIVE", approvedByUserId: f.identity.userId } });
        const competingBinding = { organizationId: scope.organizationId, workspaceId: scope.workspaceId,
          repositoryBindingId: competingBindingId, actorUserId: f.identity.userId };
        await store.withScopeLock(competingBinding, locked => issueWriterLeaseWithinLockedTransaction(locked, {
          ...competingBinding, deviceId: f.deviceId, expectedHead: f.expectedHead,
          allowedRelativePaths: first.writerLease.allowedRelativePaths, scopeApprovalId: competingScopeId,
          scopeDigest: competingScopeDigest, requestId: randomUUID(), requestDigest: "c".repeat(64),
          sessionId: f.sessionId, leaseTtlMs: 15 * 60_000,
        }));
      }

      const app = buildCloudApp({
        nativeHumanAuth: createNativeApiTestRuntime(f.identity.organizationId, { userId: f.identity.userId, membershipId: f.identity.membershipId }),
        providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new PrismaDeviceStore(prisma),
        controlPlaneStore: policy, goalBindingPrisma: prisma, engineeringIntentPrisma: prisma, writerLeaseCustody: store,
        desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
        secondStageWriterRecoveryTargetDigest: targetDigest,
        resolveMembership: async (identity, workspaceId) => ({
          membershipActive: identity.organizationId === scope.organizationId && workspaceId === scope.workspaceId,
          userId: f.identity.userId, membershipId: f.identity.membershipId, role: "workspace_owner",
        }),
      });
      onTestFinished(() => app.close());
      const token = await issueNativeApiTestBearer(scope.organizationId, f.identity.userId, { membershipId: f.identity.membershipId });
      const headers = { authorization: `Bearer ${token}` };
      const reviewUrl = `/v1/admin/sessions/${f.sessionId}/unstarted-writer-recovery?workspaceId=${scope.workspaceId}&deviceId=${f.deviceId}`;
      const authorizeUrl = `/v1/engineering-execution-jobs/${f.jobId}/unstarted-writer-recovery-authorization`;
      const owner = { ...lookup, jobId: f.jobId, executionRunId: f.runId, repositoryBindingId: f.bindingId,
        predecessorLeaseId: first.writerLease.leaseId, scopeApprovalId: f.scopeId, scopeDigest: first.scopeDigest,
        expectedHead: f.expectedHead, allowedRelativePaths: first.writerLease.allowedRelativePaths, expectedPolicyRevision: 0,
        recoveryStage: 2 as const, expiresAt: new Date(firstExpiry + 4 * 60_000),
      };
      const review = () => app.inject({ method: "GET", url: reviewUrl, headers });
      expect((await review()).json()).toEqual({ review: null });

      const clock = vi.spyOn(Date, "now").mockReturnValue(firstExpiry);
      try {
        const secondRequest = makeRequest(first.writerLease.leaseId, new Date(firstExpiry).toISOString());
        await expect(admit(secondRequest)).rejects.toMatchObject({
          code: predecessorState === "competing Writer" ? "REPOSITORY_WRITER_CUSTODY_UNRESOLVED" : "RECOVERY_WRITER_LEASE_ALREADY_REPLACED",
        });
        await expect(issueUnstartedWriterRecoveryAuthorization(prisma, owner, "d".repeat(64)))
          .rejects.toMatchObject({ code: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
        if (predecessorState !== "unstarted") {
          expect((await review()).json()).toEqual({ review: null });
          await expect(issueUnstartedWriterRecoveryAuthorization(prisma, owner, targetDigest))
            .rejects.toMatchObject({ code: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
          await expect(admit(secondRequest, targetDigest)).rejects.toMatchObject({
            code: predecessorState === "competing Writer" ? "REPOSITORY_WRITER_CUSTODY_UNRESOLVED" : "SECOND_STAGE_WRITER_RECOVERY_NOT_ELIGIBLE",
          });
          return;
        }

        const preview = await review();
        expect(preview.statusCode, preview.body).toBe(200);
        const approval = preview.json().review.approval;
        expect(approval).toMatchObject({ recoveryStage: 2, executionRunId: f.runId,
          predecessorLeaseId: first.writerLease.leaseId, expectedHead: f.expectedHead,
          allowedRelativePaths: first.writerLease.allowedRelativePaths });
        await expect(admit(secondRequest, targetDigest)).rejects.toMatchObject({ code: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });
        const approve = (payload: object) => app.inject({ method: "POST", url: authorizeUrl, headers, payload });
        const secondPayload = { ...approval, expiresAt: owner.expiresAt.toISOString() };
        expect((await approve({ ...secondPayload, recoveryStage: 1 })).json()).toEqual({ error: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
        expect((await approve({ ...secondPayload, allowedRelativePaths: ["other.ts"] })).json()).toEqual({ error: "RECOVERY_AUTHORIZATION_SCOPE_MISMATCH" });
        const approved = await approve(secondPayload);
        expect(approved.statusCode, approved.body).toBe(200);
        const approvedGrant = approved.json();
        expect(approvedGrant).toMatchObject({ operation: "WRITER_RECOVERY_STAGE_2", status: "ACTIVE",
          replayPolicy: "SINGLE_USE", expiresAt: owner.expiresAt.toISOString() });
        expect(approvedGrant.approvalRef).not.toBe(firstAuthorization.approvalRef);

        await expect(admit(makeRequest(first.writerLease.leaseId, new Date(firstExpiry - 1).toISOString()), targetDigest))
          .rejects.toMatchObject({ code: "SECOND_STAGE_WRITER_OBSERVATION_STALE" });
        const [second, identical] = await Promise.all([
          admit(secondRequest, targetDigest),
          admit(secondRequest, targetDigest),
        ]);
        expect([second.reused, identical.reused].sort()).toEqual([false, true]);
        expect(second.writerLease).toEqual(identical.writerLease);
        expect(second.executionRunId).toBe(f.runId);
        expect(second.writerLease.leaseId).not.toBe(first.writerLease.leaseId);
        expect(second.writerLease.epoch).toBeGreaterThan(first.writerLease.epoch);
        expect(second.writerLease.fencingToken).toBeGreaterThan(first.writerLease.fencingToken);
        expect(second.writerLease.allowedRelativePaths).toEqual(first.writerLease.allowedRelativePaths);
        expect(second.writerLease.expiresAt).toBe(owner.expiresAt.toISOString());
        const events = await store.listEvents(scope);
        expect(events.slice(0, 3)).toEqual(firstEvents);
        expect(events.slice(3).map(event => event.action)).toEqual(["WRITER_LEASE_FENCED", "WRITER_LEASE_ISSUED"]);
        expect(events[3]!.lease.leaseId).toBe(first.writerLease.leaseId);
        expect(events[4]!.replacement).toMatchObject({ recoveryStage: 2, predecessorLeaseId: first.writerLease.leaseId,
          authorizationRef: approvedGrant.approvalRef });
        await expect(readMaterialAuthorization(prisma, scope.organizationId, firstAuthorization.approvalRef))
          .resolves.toMatchObject({ status: "CONSUMED", operation: "NEW_CAPABILITY_AUTHORITY" });
        await expect(readMaterialAuthorization(prisma, scope.organizationId, approvedGrant.approvalRef))
          .resolves.toMatchObject({ status: "CONSUMED", consumptionRef: secondRequest.facts.requestId });
        const readIntent = (requestId: string, requestedPaths = [...first.writerLease.allowedRelativePaths]) =>
          app.inject({ method: "POST", url: `/v1/execution-admissions/${requestId}/trusted-intent`, headers, payload: { requestedPaths } });
        const liveIntent = await readIntent(secondRequest.facts.requestId);
        expect(liveIntent.statusCode, liveIntent.body).toBe(200);
        expect(Object.keys(liveIntent.json().directiveIntent.executionRequest).sort())
          .toEqual(["action", "authority", "goal", "scope", "source"]);
        expect(liveIntent.json().directiveIntent).toMatchObject({
          executionRunId: f.runId, writerLeaseId: second.writerLease.leaseId, expectedHead: f.expectedHead,
          requestedPaths: first.writerLease.allowedRelativePaths,
        });
        expect((await readIntent(secondRequest.facts.requestId, ["other.ts"])).statusCode).toBe(409);
        expect((await readIntent(firstIssue.admission!.requestId)).statusCode).toBe(403);
        const workspaceSnapshot = await policy.readCapabilityPolicyV2ForSession(f.sessionId, firstExpiry);
        expect(hasEffectiveCapabilityV2(workspaceSnapshot, "LOCAL_SOURCE_WRITE", firstExpiry)).toBe(false);
        const runSnapshot = await projectUnstartedWriterRecoveryCapability(prisma, events[4]!, workspaceSnapshot, firstExpiry);
        expect(hasEffectiveCapabilityV2(runSnapshot, "LOCAL_SOURCE_WRITE", firstExpiry)).toBe(true);
        await expect(policy.readWorkspaceCapabilityPolicy(scope.organizationId, scope.workspaceId)).resolves.toMatchObject({ revision: 0, overrides: [] });

        const secondExpiry = Date.parse(second.writerLease.expiresAt);
        clock.mockReturnValue(secondExpiry);
        const expiredIntent = await readIntent(secondRequest.facts.requestId);
        expect(expiredIntent.statusCode).toBe(403);
        expect(expiredIntent.json()).toEqual({ error: "RECOVERY_AUTHORIZATION_NOT_ACTIVE" });
        await expect(admit(makeRequest(second.writerLease.leaseId, new Date(secondExpiry).toISOString()), targetDigest))
          .rejects.toMatchObject({ code: "RECOVERY_WRITER_LEASE_ALREADY_REPLACED" });
        expect(await store.listEvents(scope)).toEqual(events);
        expect((await review()).json()).toEqual({ review: null });

        const reconciliationUrl = `/v1/engineering-execution-jobs/${f.jobId}/recovery-readback?workspaceId=${scope.workspaceId}&sessionId=${f.sessionId}&executionRunId=${f.runId}&mode=dispatched-reconciliation`;
        const originalJob = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: f.jobId } });
        const beforeAudit = await prisma.auditEvent.count({ where: { organizationId: scope.organizationId } });
        const pending = await app.inject({ method: "GET", url: reconciliationUrl, headers });
        expect(pending.statusCode, pending.body).toBe(200);
        expect(pending.json()).toMatchObject({
          jobId: f.jobId, executionRunId: f.runId, leaseId: second.writerLease.leaseId,
          approvedRelativePath: second.writerLease.allowedRelativePaths[0], expectedHead: f.expectedHead,
          custody: { status: "FENCE_REQUIRED", recoveryId: null },
          executionAuthority: false,
        });
        expect(await store.listEvents(scope)).toEqual(events);
        expect(await prisma.auditEvent.count({ where: { organizationId: scope.organizationId } })).toBe(beforeAudit);

        const locked = await recoverOrphanedWriter(store, {
          ...scope, actorUserId: f.identity.userId,
          leaseId: second.writerLease.leaseId,
          expectedEpoch: second.writerLease.epoch,
          expectedFencingToken: second.writerLease.fencingToken,
          expectedLeaseDigest: computeWriterLeaseDigest(second.writerLease),
          canonicalHead: f.expectedHead,
          canonicalStatusDigest: f.statusDigest,
          fencedWorktreeDigests: [f.pathDigest],
          overlappingPaths: [],
          idempotencyKey: `test-dispatched-reconciliation-${f.runId}`,
          now: secondExpiry,
        });
        const afterFence = await store.listEvents(scope);
        expect(afterFence.slice(0, -1)).toEqual(events);
        expect(afterFence.at(-1)).toMatchObject({ action: "WRITER_LEASE_FENCED", lease: { leaseId: second.writerLease.leaseId } });
        const fenced = await app.inject({ method: "GET", url: reconciliationUrl, headers });
        expect(fenced.statusCode, fenced.body).toBe(200);
        expect(fenced.json()).toMatchObject({
          jobId: f.jobId, executionRunId: f.runId, leaseId: second.writerLease.leaseId,
          custody: { status: "FENCED", recoveryId: locked.recovery.recoveryId,
            currentEpoch: locked.currentEpoch, currentFencingToken: locked.currentFencingToken },
          executionAuthority: false,
        });
        expect(fenced.json()).not.toHaveProperty("admission");
        expect(await store.listEvents(scope)).toEqual(afterFence);
        expect(await prisma.auditEvent.count({ where: { organizationId: scope.organizationId } })).toBe(beforeAudit + 1);
        expect(await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: f.jobId } })).toEqual(originalJob);
        await expect(readMaterialAuthorization(prisma, scope.organizationId, approvedGrant.approvalRef))
          .resolves.toMatchObject({ status: "CONSUMED", consumptionRef: secondRequest.facts.requestId });
      } finally {
        clock.mockRestore();
      }
    },
  );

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
