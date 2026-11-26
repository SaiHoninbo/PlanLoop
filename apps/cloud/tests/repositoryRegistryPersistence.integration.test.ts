import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readAssignedRepositoryRegistry, upsertRepositoryRegistry } from "../src/repositoryRegistryPersistence.js";
import { declareRepositoryForDevice, listDeclaredRepositories } from "../src/repoLocalAuthorityService.js";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { cleanupPrismaFixture, createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function createFormalBindingScenario(prisma: PrismaClient, fixture: Awaited<ReturnType<typeof createPrismaFixture>>) {
  const deviceId = randomUUID();
  const repositoryId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const providerGoalId = randomUUID();
  const scope = { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId };
  const memberScope = { ...scope, membershipId: fixture.membershipId };
  const remote = "https://example.com/formal-location-revision";
  const initialPathHash = digest("/first/verified/checkout");
  const initialHead = digest("formal-head").slice(0, 40);
  const initialStatusDigest = digest("formal-status");

  await prisma.device.create({ data: {
    ...memberScope, id: deviceId, publicKeyPem: "formal-binding-location-device",
    publicKeyHash: digest(deviceId), status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000),
  } });
  await prisma.logicalRepository.create({ data: {
    ...scope, id: repositoryId, logicalKey: "formal-location-revision", displayName: "Formal Location Revision",
    normalizedRemoteIdentity: remote, defaultBranch: "main", status: "ACTIVE",
  } });
  await prisma.membershipRepositoryAssignment.create({ data: { ...memberScope, repositoryId } });
  await prisma.repositoryAlias.create({ data: {
    ...scope, repositoryId, kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop",
  } });
  await prisma.controlSession.create({ data: {
    ...memberScope, id: sessionId, deviceId, repositoryId: null, activeGoalRef: null,
    authorityRevision: 1, status: "ACTIVE",
  } });
  await prisma.goal.create({ data: {
    ...scope, id: goalId, codexGoalId: providerGoalId, createdByUserId: fixture.userId,
  } });
  const version = await createGoalVersion(prisma, {
    goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1,
    contractSchemaVersion: 1,
    contractPayload: {
      objective: "verify atomic location successor repair",
      acceptanceCriteria: [{ criterionId: "location", description: "preserve formal binding", required: true,
        verification: { verifierId: "v", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }],
      constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
    },
  });
  await transitionGoalVersion(prisma, {
    goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId,
    toStatus: "ACTIVE", changeReason: "activate formal binding fixture", diffDigest: digest("active"),
    evidenceValidityImpact: "test fixture only", planInvalidationAssessment: "none",
  });
  const initialLocation = await declareRepositoryForDevice(prisma, {
    ...memberScope, deviceId, actorUserId: fixture.userId, repositoryId,
    logicalKey: "formal-location-revision", displayName: "Formal Location Revision", canonicalAlias: "planloop",
    normalizedRemoteIdentity: remote, defaultBranch: "main", canonicalRepoPathHash: initialPathHash,
    expectedRegistryRevision: 1, initialLocationOnly: true,
  });
  const binding = await bindGoalRepository(prisma, fixture.userId, {
    workspaceId: fixture.workspaceId, sessionId, goalId, goalVersionId: version.id,
    expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: remote, branch: "main",
    inheritedHead: initialHead, inheritedStatusDigest: initialStatusDigest,
  });
  const capability = await prisma.readonlyCapability.create({ data: {
    sessionId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId,
    repositoryId, activeGoalRef: providerGoalId, authorityRevision: binding.authorityRevision,
    tokenHash: digest(`old-readonly-capability-${sessionId}`), scope: ["readonly_filesystem"],
    expiresAt: new Date(Date.now() + 60_000),
  } });
  return {
    deviceId, repositoryId, sessionId, goalId, goalVersionId: version.id, providerGoalId,
    initialPathHash, initialHead, initialStatusDigest, initialLocation, binding, capability,
  };
}

describe.skipIf(!databaseUrl)("V4 device-declaration-scoped registry readback", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("serializes first-location registration and refreshes its digest without replacing the location or aliases", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    const deviceId = randomUUID();
    const repositoryId = randomUUID();
    const scope = { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId };
    const memberScope = { ...scope, membershipId: fixture.membershipId };
    const remote = "https://example.com/initial-repository-registry";
    try {
      await prisma.device.create({ data: {
        ...memberScope, id: deviceId, publicKeyPem: "initial-location-device",
        publicKeyHash: digest(deviceId), status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000),
      } });
      await prisma.logicalRepository.create({ data: {
        ...scope, id: repositoryId, logicalKey: "initial-repository", displayName: "Initial Repository",
        normalizedRemoteIdentity: remote, defaultBranch: null, status: "ACTIVE",
      } });
      await prisma.membershipRepositoryAssignment.create({ data: { ...memberScope, repositoryId } });
      await prisma.repositoryAlias.createMany({ data: [
        { ...scope, repositoryId, kind: "CANONICAL", alias: "initial-repository", normalizedAlias: "initial-repository" },
        { ...scope, repositoryId, kind: "SYNONYM", alias: "project", normalizedAlias: "project" },
      ] });
      const input = {
        ...memberScope, deviceId, repositoryId, actorUserId: fixture.userId, logicalKey: "initial-repository",
        displayName: "Initial Repository", canonicalAlias: "initial-repository", canonicalRepoPathHash: digest("/verified-checkout"),
        normalizedRemoteIdentity: remote, defaultBranch: "main", expectedRegistryRevision: 1, initialLocationOnly: true as const,
      };
      const results = await Promise.allSettled([declareRepositoryForDevice(prisma, input), declareRepositoryForDevice(prisma, input)]);
      expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "REGISTRY_REVISION_MISMATCH" } });
      await expect(listDeclaredRepositories(prisma, { ...memberScope, deviceId })).resolves.toMatchObject({
        registryRevision: 2, repositories: [{ logicalRepositoryId: repositoryId, canonicalAlias: input.canonicalAlias,
          synonyms: ["project"], defaultBranch: "main", canonicalRepoPathHash: input.canonicalRepoPathHash, locationRevision: 1 }],
      });
      const initial = results.find(result => result.status === "fulfilled")!.value;
      const refresh = {
        ...input, expectedRegistryRevision: 2, expectedLocationRevision: 1,
        expectedCanonicalRepoPathHash: input.canonicalRepoPathHash,
        canonicalRepoPathHash: digest("/private/verified-checkout"),
      };
      await expect(declareRepositoryForDevice(prisma, { ...refresh, expectedCanonicalRepoPathHash: digest("/another-checkout") }))
        .rejects.toMatchObject({ code: "STALE_REPOSITORY_LOCATION_HASH" });
      await expect(declareRepositoryForDevice(prisma, { ...refresh, expectedLocationRevision: 0 }))
        .rejects.toMatchObject({ code: "STALE_LOCATION_REVISION" });
      const session = await prisma.controlSession.create({ data: { ...memberScope, deviceId, repositoryId } });
      await expect(declareRepositoryForDevice(prisma, refresh))
        .rejects.toMatchObject({ code: "REPOSITORY_LOCATION_IN_USE" });
      await prisma.controlSession.update({ where: { id: session.id }, data: { status: "CLOSED", closedAt: new Date() } });
      await expect(declareRepositoryForDevice(prisma, refresh)).resolves.toMatchObject({
        logicalRepositoryId: repositoryId, deviceRepositoryLocationId: initial.deviceRepositoryLocationId,
        synonyms: ["project"], canonicalRepoPathHash: refresh.canonicalRepoPathHash, locationRevision: 2, registryRevision: 3,
      });
      const refreshed = await listDeclaredRepositories(prisma, { ...memberScope, deviceId });
      expect(refreshed.registryRevision).toBe(3);
      expect(refreshed.repositories).toEqual([expect.objectContaining({
        logicalRepositoryId: repositoryId, deviceRepositoryLocationId: initial.deviceRepositoryLocationId,
        canonicalAlias: input.canonicalAlias, synonyms: ["project"], defaultBranch: "main",
        canonicalRepoPathHash: refresh.canonicalRepoPathHash, locationRevision: 2,
      })]);
      const locationHistory = await prisma.deviceRepositoryLocationRevision.findMany({
        where: { deviceRepositoryLocationId: initial.deviceRepositoryLocationId },
        orderBy: { locationRevision: "asc" },
      });
      expect(locationHistory.map(row => row.locationRevision)).toEqual([1, 2]);
    } finally { await cleanupPrismaFixture(prisma, fixture); }
  });

  it("ignores legacy assignment removal, requires a current lease, and rejects malformed projections", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    const deviceId = randomUUID();
    const repositoryId = randomUUID();
    try {
      await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: "v4-r2-registry-device", publicKeyHash: digest(deviceId), membershipId: fixture.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000) } });
      await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: "v4-r2-registry", displayName: "V4 Registry", normalizedRemoteIdentity: "https://example.com/v4-registry", defaultBranch: "main", status: "ACTIVE" } });
      await prisma.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
      const initial = await upsertRepositoryRegistry(prisma, { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalAlias: "v4-registry", synonyms: ["v4r"], canonicalRepoPathHash: digest("/v4-registry"), canonicalRemoteIdentity: "https://example.com/v4-registry", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: fixture.userId });
      const rebound = await upsertRepositoryRegistry(prisma, { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalAlias: "v4-registry", synonyms: ["v4r"], canonicalRepoPathHash: digest("/v4-registry-rebound"), canonicalRemoteIdentity: "https://example.com/v4-registry", defaultBranch: "main", expectedRegistryRevision: 2, expectedLocationRevision: initial.locationRevision, actorUserId: fixture.userId });
      expect(rebound.locationRevision).toBe(initial.locationRevision + 1);
      const currentLocation = await prisma.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId, repositoryId } } });
      const registryHistory = await prisma.deviceRepositoryLocationRevision.findMany({ where: { deviceRepositoryLocationId: currentLocation!.id }, orderBy: { locationRevision: "asc" } });
      expect(registryHistory.map(row => row.locationRevision)).toEqual([initial.locationRevision, rebound.locationRevision]);
      await expect(readAssignedRepositoryRegistry(prisma, { workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId })).resolves.toHaveLength(1);
      await prisma.membershipRepositoryAssignment.delete({ where: { membershipId_repositoryId: { membershipId: fixture.membershipId, repositoryId } } });
      await expect(readAssignedRepositoryRegistry(prisma, { workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId })).resolves.toHaveLength(1);
      await prisma.device.update({ where: { id: deviceId }, data: { desktopLeaseExpiresAt: new Date(Date.now() - 1) } });
      await expect(readAssignedRepositoryRegistry(prisma, { workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId })).rejects.toMatchObject({ code: "MEMBERSHIP_DEVICE_BINDING_INVALID" });
      await prisma.device.update({ where: { id: deviceId }, data: { desktopLeaseExpiresAt: new Date(Date.now() + 60_000) } });
      await prisma.logicalRepository.update({ where: { id: repositoryId }, data: { defaultBranch: null } });
      await expect(readAssignedRepositoryRegistry(prisma, { workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId })).rejects.toMatchObject({ code: "REGISTRY_PROJECTION_INVALID_OR_EQUIVALENT" });
    } finally { await cleanupPrismaFixture(prisma, fixture); }
  });

  it("creates an audited GoalRepoBinding successor and revokes stale readonly capability in the location transaction", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    try {
      const state = await createFormalBindingScenario(prisma, fixture);
      const updated = await declareRepositoryForDevice(prisma, {
        organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId,
        deviceId: state.deviceId, actorUserId: fixture.userId, repositoryId: state.repositoryId,
        logicalKey: "formal-location-revision", displayName: "Formal Location Revision", canonicalAlias: "planloop",
        normalizedRemoteIdentity: "https://example.com/formal-location-revision", defaultBranch: "main",
        canonicalRepoPathHash: digest("/second/verified/checkout"), expectedRegistryRevision: 2, expectedLocationRevision: 1,
      });

      expect(updated.locationRevision).toBe(2);
      expect(updated.registryRevision).toBe(3);
      const session = await prisma.controlSession.findUniqueOrThrow({ where: { id: state.sessionId } });
      expect(session.authorityRevision).toBe(state.binding.authorityRevision + 1);
      expect(session.repositoryId).toBe(state.repositoryId);
      expect(session.activeGoalRef).toBe(state.providerGoalId);
      expect(session.currentGoalRepoBindingId).not.toBe(state.binding.bindingId);
      const successor = await prisma.goalRepoBinding.findUniqueOrThrow({ where: { id: session.currentGoalRepoBindingId! } });
      expect(successor).toMatchObject({
        organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, sessionId: state.sessionId,
        goalId: state.goalId, goalVersionId: state.goalVersionId, goalVersion: 1,
        legacyActiveGoalRef: state.providerGoalId, repositoryId: state.repositoryId,
        canonicalRemoteIdentity: "https://example.com/formal-location-revision", branch: "main",
        inheritedHead: state.initialHead, inheritedStatusDigest: state.initialStatusDigest,
        authorityRevision: session.authorityRevision,
      });
      expect(await prisma.goalRepoBinding.findUnique({ where: { id: state.binding.bindingId } })).toMatchObject({
        authorityRevision: state.binding.authorityRevision,
      });
      expect(await prisma.readonlyCapability.findUnique({ where: { id: state.capability.id } })).toMatchObject({
        revokedAt: expect.any(Date),
      });
      expect(await prisma.auditEvent.findFirst({ where: { resourceId: successor.id, action: "GOAL_REPO_BINDING_LOCATION_REVISION_ADVANCED" } }))
        .toMatchObject({ action: "GOAL_REPO_BINDING_LOCATION_REVISION_ADVANCED" });
      expect(await prisma.goal.findUnique({ where: { id: state.goalId } })).toMatchObject({ semanticRevision: 4 });
      expect(await prisma.deviceRepositoryLocationRevision.findMany({
        where: { deviceRepositoryLocationId: state.initialLocation.deviceRepositoryLocationId }, orderBy: { locationRevision: "asc" },
      })).toHaveLength(2);
    } finally { await cleanupPrismaFixture(prisma, fixture); }
  });

  it("rolls back a location change and capability revocation when the formal binding revision is already stale", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    try {
      const state = await createFormalBindingScenario(prisma, fixture);
      await prisma.controlSession.update({ where: { id: state.sessionId }, data: { authorityRevision: state.binding.authorityRevision + 1 } });
      await expect(declareRepositoryForDevice(prisma, {
        organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId,
        deviceId: state.deviceId, actorUserId: fixture.userId, repositoryId: state.repositoryId,
        logicalKey: "formal-location-revision", displayName: "Formal Location Revision", canonicalAlias: "planloop",
        normalizedRemoteIdentity: "https://example.com/formal-location-revision", defaultBranch: "main",
        canonicalRepoPathHash: digest("/second/verified/checkout"), expectedRegistryRevision: 2, expectedLocationRevision: 1,
      })).rejects.toMatchObject({ code: "ATTESTATION_STALE" });

      const location = await prisma.deviceRepositoryLocation.findUniqueOrThrow({ where: {
        deviceId_repositoryId: { deviceId: state.deviceId, repositoryId: state.repositoryId },
      } });
      expect(location).toMatchObject({ canonicalRepoPathHash: state.initialPathHash, locationRevision: 1 });
      expect(await prisma.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).toBe(1);
      expect(await prisma.readonlyCapability.findUnique({ where: { id: state.capability.id } })).toMatchObject({ revokedAt: null });
      expect(await prisma.goal.findUnique({ where: { id: state.goalId } })).toMatchObject({ semanticRevision: 3 });
    } finally { await cleanupPrismaFixture(prisma, fixture); }
  });
});
