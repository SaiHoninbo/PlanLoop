import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readAssignedRepositoryRegistry, upsertRepositoryRegistry } from "../src/repositoryRegistryPersistence.js";
import { cleanupPrismaFixture, createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!databaseUrl)("V4 device-declaration-scoped registry readback", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("ignores legacy assignment removal, requires a current lease, and rejects malformed projections", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    const deviceId = randomUUID();
    const repositoryId = randomUUID();
    try {
      await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: "v4-r2-registry-device", publicKeyHash: digest(deviceId), membershipId: fixture.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000) } });
      await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: "v4-r2-registry", displayName: "V4 Registry", normalizedRemoteIdentity: "https://example.com/v4-registry", defaultBranch: "main", status: "ACTIVE" } });
      await prisma.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
      await upsertRepositoryRegistry(prisma, { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalAlias: "v4-registry", synonyms: ["v4r"], canonicalRepoPathHash: digest("/v4-registry"), canonicalRemoteIdentity: "https://example.com/v4-registry", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: fixture.userId });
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
});
