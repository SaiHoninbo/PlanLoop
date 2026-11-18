import { createHash, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore, type ValidatedCloudIdentity } from "../src/providerBinding.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { PrismaWriterLeaseCustodyStore, issueWriterLeaseWithinLockedTransaction } from "../src/writerLeaseRecoveryService.js";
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
});
