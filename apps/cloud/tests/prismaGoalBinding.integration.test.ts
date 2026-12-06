import { afterAll, describe, expect, it } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { bindGoalRepository, createGoalVersion, getWorkspaceAdminStaleBindingDiagnostics, transitionGoalVersion } from "../src/goalBindingService.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup() {
  if (!prisma) prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  const fixture = await createPrismaFixture(prisma);
  const deviceId = randomUUID();
  const repositoryId = randomUUID();
  const assignmentId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: "v4-r2-device", publicKeyHash: digest(deviceId), membershipId: fixture.membershipId, status: "ACTIVE" } });
  await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: "v4-r2-repository", displayName: "V4 R2", normalizedRemoteIdentity: "https://example.com/v4-r2", defaultBranch: "main", status: "ACTIVE" } });
  await prisma.membershipRepositoryAssignment.create({ data: { id: assignmentId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  await prisma.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, authorityRevision: 1, status: "ACTIVE" } });
  await prisma.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: `v4-r2-${goalId}`, createdByUserId: fixture.userId } });
  const version = await createGoalVersion(prisma, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: { objective: "r2", acceptanceCriteria: [{ criterionId: "r2", description: "r2", required: true, verification: { verifierId: "v", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} } });
  await transitionGoalVersion(prisma, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "r2", diffDigest: digest("r2"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  return { fixture, deviceId, repositoryId, sessionId, goalId, goalVersionId: version.id };
}

async function bindCase(state: Awaited<ReturnType<typeof setup>>) {
  return bindGoalRepository(prisma!, state.fixture.userId, { workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, goalId: state.goalId, goalVersionId: state.goalVersionId, expectedAuthorityRevision: 1, repositoryId: state.repositoryId, canonicalRemoteIdentity: "https://example.com/v4-r2", branch: "main", inheritedHead: digest("head"), inheritedStatusDigest: digest("status") });
}

async function recordMovedDeviceLocation(state: Awaited<ReturnType<typeof setup>>, samePath = false) {
  const firstObservedAt = new Date("2026-11-25T00:00:00.000Z");
  const location = await prisma!.deviceRepositoryLocation.create({ data: {
    id: randomUUID(), organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId,
    membershipId: state.fixture.membershipId, deviceId: state.deviceId, repositoryId: state.repositoryId,
    canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, observedAt: firstObservedAt,
  } });
  const nextPathHash = samePath ? "a".repeat(64) : "b".repeat(64);
  const secondObservedAt = new Date("2026-11-26T00:00:00.000Z");
  await prisma!.deviceRepositoryLocation.update({ where: { deviceId_repositoryId: { deviceId: state.deviceId, repositoryId: state.repositoryId } }, data: {
    canonicalRepoPathHash: nextPathHash, locationRevision: 2, observedAt: secondObservedAt,
  } });
  return location;
}

describe.skipIf(!databaseUrl)("V4 Goal binding authority revalidation", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("repairs only the same current Goal/Version/Repo after a recorded device path move", async () => {
    const state = await setup();
    try {
      const predecessor = await bindCase(state);
      await recordMovedDeviceLocation(state);
      await prisma!.controlSession.update({ where: { id: state.sessionId }, data: { authorityRevision: 3 } });

      const successor = await bindGoalRepository(prisma!, state.fixture.userId, {
        workspaceId: state.fixture.workspaceId,
        sessionId: state.sessionId,
        goalId: state.goalId,
        goalVersionId: state.goalVersionId,
        expectedAuthorityRevision: 3,
        repositoryId: state.repositoryId,
        canonicalRemoteIdentity: "https://example.com/v4-r2",
        branch: "main",
        inheritedHead: predecessor.inheritedHead,
        inheritedStatusDigest: predecessor.inheritedStatusDigest,
      }, predecessor.bindingId);

      expect(successor.bindingId).not.toBe(predecessor.bindingId);
      expect(successor).toMatchObject({
        sessionId: state.sessionId,
        goalId: state.goalId,
        goalVersionId: state.goalVersionId,
        repositoryId: state.repositoryId,
        inheritedHead: predecessor.inheritedHead,
        inheritedStatusDigest: predecessor.inheritedStatusDigest,
        authorityRevision: 4,
      });
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({
        currentGoalRepoBindingId: successor.bindingId,
        currentGoalRepoBindingOrganizationId: state.fixture.organizationId,
        currentGoalRepoBindingWorkspaceId: state.fixture.workspaceId,
        authorityRevision: 4,
      });
      await expect(prisma!.auditEvent.findFirst({ where: { resourceId: successor.bindingId, action: "GOAL_REPO_BINDING_SUCCESSOR_CREATED" } }))
        .resolves.toMatchObject({ action: "GOAL_REPO_BINDING_SUCCESSOR_CREATED" });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("rejects an unlinked rebind when the Session already has a current Binding", async () => {
    const state = await setup();
    try {
      const predecessor = await bindCase(state);
      await expect(bindGoalRepository(prisma!, state.fixture.userId, {
        workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, goalId: state.goalId,
        goalVersionId: state.goalVersionId, expectedAuthorityRevision: 2, repositoryId: state.repositoryId,
        canonicalRemoteIdentity: "https://example.com/v4-r2", branch: "main",
        inheritedHead: predecessor.inheritedHead, inheritedStatusDigest: predecessor.inheritedStatusDigest,
      })).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_PREDECESSOR_REQUIRED" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(1);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({
        currentGoalRepoBindingId: predecessor.bindingId, authorityRevision: 2,
      });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("rejects a successor when the recorded location did not actually change", async () => {
    const state = await setup();
    try {
      const predecessor = await bindCase(state);
      await recordMovedDeviceLocation(state, true);
      await prisma!.controlSession.update({ where: { id: state.sessionId }, data: { authorityRevision: 3 } });

      await expect(bindGoalRepository(prisma!, state.fixture.userId, {
        workspaceId: state.fixture.workspaceId,
        sessionId: state.sessionId,
        goalId: state.goalId,
        goalVersionId: state.goalVersionId,
        expectedAuthorityRevision: 3,
        repositoryId: state.repositoryId,
        canonicalRemoteIdentity: "https://example.com/v4-r2",
        branch: "main",
        inheritedHead: predecessor.inheritedHead,
        inheritedStatusDigest: predecessor.inheritedStatusDigest,
      }, predecessor.bindingId)).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_LOCATION_CHANGE_REQUIRED" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(1);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({
        currentGoalRepoBindingId: predecessor.bindingId,
        authorityRevision: 3,
      });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("rejects a stale predecessor identity without changing the current binding", async () => {
    const state = await setup();
    try {
      const predecessor = await bindCase(state);
      await recordMovedDeviceLocation(state);
      await prisma!.controlSession.update({ where: { id: state.sessionId }, data: { authorityRevision: 3 } });

      await expect(bindGoalRepository(prisma!, state.fixture.userId, {
        workspaceId: state.fixture.workspaceId,
        sessionId: state.sessionId,
        goalId: state.goalId,
        goalVersionId: state.goalVersionId,
        expectedAuthorityRevision: 3,
        repositoryId: state.repositoryId,
        canonicalRemoteIdentity: "https://example.com/v4-r2",
        branch: "main",
        inheritedHead: "wrong-head",
        inheritedStatusDigest: predecessor.inheritedStatusDigest,
      }, predecessor.bindingId)).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_PREDECESSOR_STALE" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(1);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({
        currentGoalRepoBindingId: predecessor.bindingId,
        authorityRevision: 3,
      });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("rejects suspended membership without mutation", async () => {
    const state = await setup();
    try {
      await prisma!.membership.update({ where: { id_workspaceId: { id: state.fixture.membershipId, workspaceId: state.fixture.workspaceId } }, data: { status: "SUSPENDED" } });
      await expect(bindCase(state)).rejects.toMatchObject({ code: "MEMBERSHIP_AUTHORITY_INVALID" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(0);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({ authorityRevision: 1, currentGoalRepoBindingId: null, activeGoalRef: null });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("rejects revoked device and removed assignment without mutation", async () => {
    const state = await setup();
    try {
      await prisma!.device.update({ where: { id: state.deviceId }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: state.fixture.userId } });
      await expect(bindCase(state)).rejects.toMatchObject({ code: "DEVICE_AUTHORITY_INVALID" });
      await prisma!.device.update({ where: { id: state.deviceId }, data: { status: "ACTIVE", revokedAt: null, revokedByUserId: null } });
      await prisma!.membershipRepositoryAssignment.delete({ where: { membershipId_repositoryId: { membershipId: state.fixture.membershipId, repositoryId: state.repositoryId } } });
      await expect(bindCase(state)).rejects.toMatchObject({ code: "REPOSITORY_ASSIGNMENT_REQUIRED" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(0);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({ authorityRevision: 1, currentGoalRepoBindingId: null, activeGoalRef: null });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

  it("reads stale Binding diagnostics from PostgreSQL without granting Writer authority or mutating custody", async () => {
    const state = await setup();
    try {
      const binding = await bindCase(state);
      await recordMovedDeviceLocation(state);
      const currentSession = await prisma!.controlSession.findUniqueOrThrow({ where: { id: state.sessionId } });
      const staleRevision = currentSession.authorityRevision + 1;
      await prisma!.controlSession.update({ where: { id: state.sessionId }, data: { authorityRevision: staleRevision } });
      const bindingCountBefore = await prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } });
      const eventCountBefore = await prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId } });
      const writerEventCountBefore = await prisma!.auditEvent.count({
        where: { organizationId: state.fixture.organizationId, resourceType: "WRITER_LEASE", resourceId: binding.bindingId },
      });

      const diagnostics = await getWorkspaceAdminStaleBindingDiagnostics(
        prisma!, state.sessionId, state.fixture.organizationId, state.fixture.workspaceId,
        state.fixture.userId, staleRevision, binding.bindingId,
      );
      if ("reason" in diagnostics) throw new Error("Expected a complete scoped diagnostic snapshot");

      expect(diagnostics).toMatchObject({
        authority: "NOT_PROVEN",
        executionAuthority: false,
        scope: "STALE_BINDING_DIAGNOSTICS",
        session: { id: state.sessionId, authorityRevision: staleRevision },
        currentBinding: { id: binding.bindingId },
        locationCurrentMatchesHistory: true,
        adjacentLocationChange: "DIFFERENT_PATH",
        coverage: { writerScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY", causeAndRepairEligibility: "NOT_EVALUATED" },
      });
      expect(diagnostics.currentBinding.authorityRevision).toBeLessThan(diagnostics.session.authorityRevision);
      expect(diagnostics.writerCustody).toHaveLength(1);
      expect(diagnostics.writerCustody[0]).toMatchObject({ repositoryBindingId: binding.bindingId, writerAuthority: "UNPROVEN" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(bindingCountBefore);
      await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId } })).resolves.toBe(eventCountBefore);
      await expect(prisma!.auditEvent.count({
        where: { organizationId: state.fixture.organizationId, resourceType: "WRITER_LEASE", resourceId: binding.bindingId },
      })).resolves.toBe(writerEventCountBefore);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({
        currentGoalRepoBindingId: binding.bindingId,
        authorityRevision: staleRevision,
      });
    } finally { await cleanupPrismaFixture(prisma!, state.fixture); }
  });

});
